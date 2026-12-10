import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import type { TypedInboxMessage } from './orchestrator.mts'

export type InboxCardKind = 'plan' | 'diff' | 'ratchet_candidate' | 'escalation' | 'l4_evidence'
export type InboxCardStatus = 'pending' | 'approved' | 'rejected' | 'rework'
export type InboxDecision = 'approved' | 'rejected' | 'rework'

export type InboxCardInput = {
  id?: string
  kind?: InboxCardKind
  title: string
  summary?: string
  repo?: string
  candidateSha?: string
  diffExcerpt?: string
  metricsJson?: string | Record<string, unknown> | null
  evidencePaths?: string[]
  taskId?: string
  dispatchId?: string
  worktreePath?: string
  branchName?: string
  adapter?: string
  model?: string
  sessionId?: string
  parentCardId?: string
  status?: InboxCardStatus
  annotation?: string
  createdAt?: string
  decidedAt?: string | null
  wakeupMessage?: TypedInboxMessage | null
  consumedAt?: string | null
  consumedReceiptJson?: string | Record<string, unknown> | null
}

export type InboxCard = {
  id: string
  kind: InboxCardKind
  title: string
  summary: string
  repo: string
  candidateSha: string
  diffExcerpt: string
  metricsJson: string
  evidencePaths: string[]
  taskId: string
  dispatchId: string
  worktreePath: string
  branchName: string
  adapter: string
  model: string
  sessionId: string
  parentCardId: string
  status: InboxCardStatus
  annotation: string
  createdAt: string
  decidedAt: string | null
  wakeupMessage: TypedInboxMessage | null
  consumedAt: string | null
  consumedReceiptJson: string
}

export type InboxListFilter = {
  status?: InboxCardStatus
  kind?: InboxCardKind
  repo?: string
  limit?: number
}

export type InboxDecideInput = {
  decision: InboxDecision
  annotation?: string
  decidedAt?: string
}

export type InboxCandidateMetadataPatch = {
  candidateSha?: string
  diffExcerpt?: string
  evidencePaths?: string[]
  worktreePath?: string
  branchName?: string
  adapter?: string
  model?: string
  metricsJson?: string | Record<string, unknown>
}

export type InboxCounts = {
  total: number
  pending: number
  approved: number
  rejected: number
  rework: number
}

const VALID_KINDS = new Set<InboxCardKind>(['plan', 'diff', 'ratchet_candidate', 'escalation', 'l4_evidence'])
const VALID_STATUSES = new Set<InboxCardStatus>(['pending', 'approved', 'rejected', 'rework'])
const VALID_DECISIONS = new Set<InboxDecision>(['approved', 'rejected', 'rework'])

export function isInboxCardKind(raw: string): raw is InboxCardKind {
  return VALID_KINDS.has(raw as InboxCardKind)
}

export function isInboxCardStatus(raw: string): raw is InboxCardStatus {
  return VALID_STATUSES.has(raw as InboxCardStatus)
}

export function isInboxDecision(raw: string): raw is InboxDecision {
  return VALID_DECISIONS.has(raw as InboxDecision)
}

function normalizeStringList(items: readonly string[] | undefined): string[] {
  if (!Array.isArray(items)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const raw of items) {
    const trimmed = String(raw ?? '').trim()
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    out.push(trimmed)
  }
  return out
}

function normalizeMetricsJson(raw: string | Record<string, unknown> | null | undefined): string {
  if (raw === undefined || raw === null) return ''
  if (typeof raw === 'string') return raw.trim()
  return JSON.stringify(raw)
}

function parseJsonStringArray(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.map(x => String(x).trim()).filter(Boolean) : []
  } catch {
    return []
  }
}

function parseWakeupMessage(raw: string | null): TypedInboxMessage | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as TypedInboxMessage
    if (parsed && typeof parsed === 'object' && parsed.type === 'wakeup') return parsed
    return null
  } catch {
    return null
  }
}

export function resolveInboxPath(repoRoot: string, explicitDb?: string): string {
  if (explicitDb && explicitDb.trim()) {
    const raw = explicitDb.trim()
    if (raw === ':memory:') return ':memory:'
    return isAbsolute(raw) ? raw : resolve(repoRoot, raw)
  }
  if (existsSync(repoRoot)) {
    try {
      const rawCommon = execFileSync('git', ['rev-parse', '--git-common-dir'], {
        cwd: repoRoot,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim()
      if (rawCommon) {
        const commonDir = isAbsolute(rawCommon) ? rawCommon : resolve(repoRoot, rawCommon)
        return join(commonDir, 'rsi-inbox.sqlite3')
      }
    } catch {
      // Fall back to <repoRoot>/.git when not inside a git worktree
    }
  }
  return join(repoRoot, '.git', 'rsi-inbox.sqlite3')
}

type InboxRow = {
  id: string
  kind: string
  title: string
  summary: string
  repo: string
  candidate_sha: string
  diff_excerpt: string
  metrics_json: string
  evidence_paths_json: string
  task_id: string
  dispatch_id: string
  worktree_path: string
  branch_name: string
  adapter: string
  model: string
  session_id: string
  parent_card_id: string
  status: string
  annotation: string
  created_at: string
  decided_at: string | null
  wakeup_message_json: string | null
  consumed_at: string | null
  consumed_receipt_json: string
}

const INBOX_SELECT_COLUMNS = `id, kind, title, summary, repo, candidate_sha, diff_excerpt,
  metrics_json, evidence_paths_json, task_id, dispatch_id,
  worktree_path, branch_name, adapter, model, session_id, parent_card_id,
  status, annotation, created_at, decided_at, wakeup_message_json,
  consumed_at, consumed_receipt_json`

function rowToCard(row: InboxRow): InboxCard {
  const kind: InboxCardKind = isInboxCardKind(row.kind) ? row.kind : 'diff'
  const status: InboxCardStatus = isInboxCardStatus(row.status) ? row.status : 'pending'
  return {
    id: row.id,
    kind,
    title: row.title,
    summary: row.summary,
    repo: row.repo,
    candidateSha: row.candidate_sha,
    diffExcerpt: row.diff_excerpt,
    metricsJson: row.metrics_json,
    evidencePaths: parseJsonStringArray(row.evidence_paths_json),
    taskId: row.task_id,
    dispatchId: row.dispatch_id,
    worktreePath: row.worktree_path ?? '',
    branchName: row.branch_name ?? '',
    adapter: row.adapter ?? '',
    model: row.model ?? '',
    sessionId: row.session_id ?? '',
    parentCardId: row.parent_card_id ?? '',
    status,
    annotation: row.annotation,
    createdAt: row.created_at,
    decidedAt: row.decided_at ?? null,
    wakeupMessage: parseWakeupMessage(row.wakeup_message_json),
    consumedAt: row.consumed_at ?? null,
    consumedReceiptJson: row.consumed_receipt_json ?? '',
  }
}

export class ApprovalInbox {
  readonly dbPath: string
  #db: DatabaseSync

  constructor(dbPath?: string) {
    const raw = dbPath?.trim()
    this.dbPath = raw ? (raw === ':memory:' ? ':memory:' : resolve(raw)) : resolveInboxPath(process.cwd())
    if (this.dbPath !== ':memory:') {
      mkdirSync(dirname(this.dbPath), { recursive: true })
    }
    this.#db = new DatabaseSync(this.dbPath)
    if (this.dbPath !== ':memory:') {
      this.#db.exec('PRAGMA journal_mode = WAL;')
    }
    this.#db.exec('PRAGMA busy_timeout = 5000;')
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS inbox_cards (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        title TEXT NOT NULL,
        summary TEXT NOT NULL DEFAULT '',
        repo TEXT NOT NULL DEFAULT '',
        candidate_sha TEXT NOT NULL DEFAULT '',
        diff_excerpt TEXT NOT NULL DEFAULT '',
        metrics_json TEXT NOT NULL DEFAULT '',
        evidence_paths_json TEXT NOT NULL DEFAULT '[]',
        task_id TEXT NOT NULL DEFAULT '',
        dispatch_id TEXT NOT NULL DEFAULT '',
        worktree_path TEXT NOT NULL DEFAULT '',
        branch_name TEXT NOT NULL DEFAULT '',
        adapter TEXT NOT NULL DEFAULT '',
        model TEXT NOT NULL DEFAULT '',
        session_id TEXT NOT NULL DEFAULT '',
        parent_card_id TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'pending',
        annotation TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        decided_at TEXT,
        wakeup_message_json TEXT,
        consumed_at TEXT,
        consumed_receipt_json TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS idx_inbox_status_time ON inbox_cards(status, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_inbox_kind_time ON inbox_cards(kind, created_at DESC);
    `)
    this.#migrateSchema()
  }

  #migrateSchema(): void {
    const existingCols = new Set(
      (this.#db.prepare('PRAGMA table_info(inbox_cards)').all() as Array<{ name: string }>).map(c => c.name),
    )
    const migrations: Array<[string, string]> = [
      ['worktree_path', "TEXT NOT NULL DEFAULT ''"],
      ['branch_name', "TEXT NOT NULL DEFAULT ''"],
      ['adapter', "TEXT NOT NULL DEFAULT ''"],
      ['model', "TEXT NOT NULL DEFAULT ''"],
      ['session_id', "TEXT NOT NULL DEFAULT ''"],
      ['parent_card_id', "TEXT NOT NULL DEFAULT ''"],
      ['consumed_at', 'TEXT'],
      ['consumed_receipt_json', "TEXT NOT NULL DEFAULT ''"],
    ]
    for (const [col, def] of migrations) {
      if (!existingCols.has(col)) {
        this.#db.exec(`ALTER TABLE inbox_cards ADD COLUMN ${col} ${def};`)
      }
    }
    this.#db.exec('CREATE INDEX IF NOT EXISTS idx_inbox_unconsumed ON inbox_cards(status, consumed_at, decided_at ASC);')
  }

  add(input: InboxCardInput): InboxCard {
    const title = String(input.title ?? '').trim()
    if (!title) {
      throw new Error('inbox card requires a non-empty title')
    }
    const kindRaw = String(input.kind ?? 'diff').trim()
    if (!isInboxCardKind(kindRaw)) {
      throw new Error(`invalid inbox card kind: ${kindRaw}`)
    }
    const statusRaw = String(input.status ?? 'pending').trim()
    if (!isInboxCardStatus(statusRaw)) {
      throw new Error(`invalid inbox card status: ${statusRaw}`)
    }

    const id = input.id?.trim() || `inbox-${randomUUID().slice(0, 12)}`
    const createdAt = input.createdAt?.trim() || new Date().toISOString()
    const card: InboxCard = {
      id,
      kind: kindRaw,
      title,
      summary: String(input.summary ?? '').trim(),
      repo: String(input.repo ?? '').trim(),
      candidateSha: String(input.candidateSha ?? '').trim(),
      diffExcerpt: String(input.diffExcerpt ?? ''),
      metricsJson: normalizeMetricsJson(input.metricsJson),
      evidencePaths: normalizeStringList(input.evidencePaths),
      taskId: String(input.taskId ?? '').trim() || id,
      dispatchId: String(input.dispatchId ?? '').trim() || `inbox:${id}`,
      worktreePath: String(input.worktreePath ?? '').trim(),
      branchName: String(input.branchName ?? '').trim(),
      adapter: String(input.adapter ?? '').trim(),
      model: String(input.model ?? '').trim(),
      sessionId: String(input.sessionId ?? '').trim(),
      parentCardId: String(input.parentCardId ?? '').trim(),
      status: statusRaw,
      annotation: String(input.annotation ?? '').trim(),
      createdAt,
      decidedAt: input.decidedAt ?? null,
      wakeupMessage: input.wakeupMessage ?? null,
      consumedAt: input.consumedAt ?? null,
      consumedReceiptJson: normalizeMetricsJson(input.consumedReceiptJson),
    }

    this.#db
      .prepare(
        `INSERT INTO inbox_cards (
          id, kind, title, summary, repo, candidate_sha, diff_excerpt,
          metrics_json, evidence_paths_json, task_id, dispatch_id,
          worktree_path, branch_name, adapter, model, session_id, parent_card_id,
          status, annotation, created_at, decided_at, wakeup_message_json,
          consumed_at, consumed_receipt_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          kind = excluded.kind,
          title = excluded.title,
          summary = excluded.summary,
          repo = excluded.repo,
          candidate_sha = excluded.candidate_sha,
          diff_excerpt = excluded.diff_excerpt,
          metrics_json = excluded.metrics_json,
          evidence_paths_json = excluded.evidence_paths_json,
          task_id = excluded.task_id,
          dispatch_id = excluded.dispatch_id,
          worktree_path = excluded.worktree_path,
          branch_name = excluded.branch_name,
          adapter = excluded.adapter,
          model = excluded.model,
          session_id = excluded.session_id,
          parent_card_id = excluded.parent_card_id,
          status = excluded.status,
          annotation = excluded.annotation,
          created_at = excluded.created_at,
          decided_at = excluded.decided_at,
          wakeup_message_json = excluded.wakeup_message_json,
          consumed_at = excluded.consumed_at,
          consumed_receipt_json = excluded.consumed_receipt_json`,
      )
      .run(
        card.id,
        card.kind,
        card.title,
        card.summary,
        card.repo,
        card.candidateSha,
        card.diffExcerpt,
        card.metricsJson,
        JSON.stringify(card.evidencePaths),
        card.taskId,
        card.dispatchId,
        card.worktreePath,
        card.branchName,
        card.adapter,
        card.model,
        card.sessionId,
        card.parentCardId,
        card.status,
        card.annotation,
        card.createdAt,
        card.decidedAt,
        card.wakeupMessage ? JSON.stringify(card.wakeupMessage) : null,
        card.consumedAt,
        card.consumedReceiptJson,
      )

    return card
  }

  get(id: string): InboxCard | null {
    const trimmed = String(id ?? '').trim()
    if (!trimmed) return null
    const row = this.#db
      .prepare(
        `SELECT ${INBOX_SELECT_COLUMNS}
         FROM inbox_cards
         WHERE id = ?`,
      )
      .get(trimmed) as InboxRow | undefined
    return row ? rowToCard(row) : null
  }

  list(filter: InboxListFilter = {}): InboxCard[] {
    const clauses: string[] = []
    const params: Array<string | number> = []
    if (filter.status) {
      if (!isInboxCardStatus(filter.status)) {
        throw new Error(`invalid inbox status filter: ${filter.status}`)
      }
      clauses.push('status = ?')
      params.push(filter.status)
    }
    if (filter.kind) {
      if (!isInboxCardKind(filter.kind)) {
        throw new Error(`invalid inbox kind filter: ${filter.kind}`)
      }
      clauses.push('kind = ?')
      params.push(filter.kind)
    }
    if (filter.repo) {
      clauses.push('repo = ?')
      params.push(filter.repo.trim())
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
    const limit = Math.max(1, Math.min(1000, Math.floor(filter.limit ?? 200)))
    params.push(limit)

    const rows = this.#db
      .prepare(
        `SELECT ${INBOX_SELECT_COLUMNS}
         FROM inbox_cards
         ${where}
         ORDER BY CASE WHEN status = 'pending' THEN 0 ELSE 1 END ASC, created_at DESC, rowid DESC
         LIMIT ?`,
      )
      .all(...params) as InboxRow[]

    return rows.map(rowToCard)
  }

  listUnconsumedDecisions(limit = 200): InboxCard[] {
    const capped = Math.max(1, Math.min(1000, Math.floor(limit)))
    const rows = this.#db
      .prepare(
        `SELECT ${INBOX_SELECT_COLUMNS}
         FROM inbox_cards
         WHERE status IN ('approved', 'rejected', 'rework')
           AND (consumed_at IS NULL OR consumed_at = '')
         ORDER BY decided_at ASC, rowid ASC
         LIMIT ?`,
      )
      .all(capped) as InboxRow[]
    return rows.map(rowToCard)
  }

  markConsumed(
    id: string,
    receiptJson?: string | Record<string, unknown> | null,
    consumedAt?: string,
  ): InboxCard {
    const trimmedId = String(id ?? '').trim()
    if (!trimmedId) {
      throw new Error('markConsumed requires a non-empty card id')
    }
    const existing = this.get(trimmedId)
    if (!existing) {
      throw new Error(`inbox card not found: ${trimmedId}`)
    }
    if (existing.consumedAt) {
      return existing
    }
    const ts = consumedAt?.trim() || new Date().toISOString()
    const receipt = normalizeMetricsJson(receiptJson)
    this.#db
      .prepare(
        `UPDATE inbox_cards
         SET consumed_at = ?, consumed_receipt_json = ?
         WHERE id = ? AND (consumed_at IS NULL OR consumed_at = '')`,
      )
      .run(ts, receipt, existing.id)
    return this.get(existing.id)!
  }

  counts(): InboxCounts {
    const out: InboxCounts = { total: 0, pending: 0, approved: 0, rejected: 0, rework: 0 }
    const rows = this.#db
      .prepare('SELECT status, COUNT(*) AS cnt FROM inbox_cards GROUP BY status')
      .all() as Array<{ status: string; cnt: number }>
    for (const row of rows) {
      const cnt = Number(row.cnt) || 0
      out.total += cnt
      if (row.status === 'pending') out.pending += cnt
      else if (row.status === 'approved') out.approved += cnt
      else if (row.status === 'rejected') out.rejected += cnt
      else if (row.status === 'rework') out.rework += cnt
    }
    return out
  }

  decide(id: string, input: InboxDecideInput): InboxCard {
    const trimmedId = String(id ?? '').trim()
    if (!trimmedId) {
      throw new Error('decide requires a non-empty card id')
    }
    const decision = String(input.decision ?? '').trim()
    if (!isInboxDecision(decision)) {
      throw new Error(`invalid decision: ${decision} (expected approved | rejected | rework)`)
    }
    const existing = this.get(trimmedId)
    if (!existing) {
      throw new Error(`inbox card not found: ${trimmedId}`)
    }

    const decidedAt = input.decidedAt?.trim() || new Date().toISOString()
    const annotation = String(input.annotation ?? '').trim()
    const wakeupMessage: TypedInboxMessage = {
      type: 'wakeup',
      dispatchId: existing.dispatchId || `inbox:${existing.id}`,
      taskId: existing.taskId || existing.id,
      candidateSha: existing.candidateSha,
      seatId: 'human-inbox',
      payload: {
        inboxId: existing.id,
        decision,
        annotation,
        kind: existing.kind,
        title: existing.title,
        repo: existing.repo,
        decidedAt,
      },
      sentAtIso: decidedAt,
    }

    this.#db
      .prepare(
        `UPDATE inbox_cards
         SET status = ?, annotation = ?, decided_at = ?, wakeup_message_json = ?,
             consumed_at = NULL, consumed_receipt_json = ''
         WHERE id = ?`,
      )
      .run(decision, annotation, decidedAt, JSON.stringify(wakeupMessage), existing.id)

    return {
      ...existing,
      status: decision,
      annotation,
      decidedAt,
      wakeupMessage,
      consumedAt: null,
      consumedReceiptJson: '',
    }
  }

  updateCardCandidateMetadata(id: string, patch: InboxCandidateMetadataPatch): InboxCard {
    const trimmedId = String(id ?? '').trim()
    if (!trimmedId) {
      throw new Error('updateCardCandidateMetadata requires a non-empty card id')
    }
    const existing = this.get(trimmedId)
    if (!existing) {
      throw new Error(`inbox card not found: ${trimmedId}`)
    }

    const candidateSha =
      patch.candidateSha !== undefined ? String(patch.candidateSha ?? '').trim() : existing.candidateSha
    const diffExcerpt =
      patch.diffExcerpt !== undefined ? String(patch.diffExcerpt ?? '') : existing.diffExcerpt
    const evidencePaths =
      patch.evidencePaths !== undefined ? normalizeStringList(patch.evidencePaths) : existing.evidencePaths
    const worktreePath =
      patch.worktreePath !== undefined ? String(patch.worktreePath ?? '').trim() : existing.worktreePath
    const branchName =
      patch.branchName !== undefined ? String(patch.branchName ?? '').trim() : existing.branchName
    const adapter = patch.adapter !== undefined ? String(patch.adapter ?? '').trim() : existing.adapter
    const model = patch.model !== undefined ? String(patch.model ?? '').trim() : existing.model
    const metricsJson =
      patch.metricsJson !== undefined ? normalizeMetricsJson(patch.metricsJson) : existing.metricsJson

    this.#db
      .prepare(
        `UPDATE inbox_cards
         SET candidate_sha = ?, diff_excerpt = ?, evidence_paths_json = ?,
             worktree_path = ?, branch_name = ?, adapter = ?, model = ?, metrics_json = ?
         WHERE id = ?`,
      )
      .run(
        candidateSha,
        diffExcerpt,
        JSON.stringify(evidencePaths),
        worktreePath,
        branchName,
        adapter,
        model,
        metricsJson,
        existing.id,
      )

    return this.get(existing.id)!
  }

  close(): void {
    this.#db.close()
  }
}

function isDirectCliRun(): boolean {
  const entry = process.argv[1]
  if (!entry) return false
  try {
    return resolve(entry) === fileURLToPath(import.meta.url)
  } catch {
    return false
  }
}

function splitCsv(raw: string | undefined): string[] {
  if (!raw) return []
  return raw
    .split(',')
    .map(s => s.trim())
    .filter(Boolean)
}

function runCli(): void {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      db: { type: 'string' },
      root: { type: 'string' },
      repo: { type: 'string' },
      id: { type: 'string' },
      kind: { type: 'string' },
      title: { type: 'string' },
      summary: { type: 'string' },
      sha: { type: 'string' },
      'candidate-sha': { type: 'string' },
      diff: { type: 'string' },
      'diff-excerpt': { type: 'string' },
      metrics: { type: 'string' },
      'metrics-json': { type: 'string' },
      evidence: { type: 'string' },
      'task-id': { type: 'string' },
      'dispatch-id': { type: 'string' },
      'worktree-path': { type: 'string' },
      'branch-name': { type: 'string' },
      adapter: { type: 'string' },
      model: { type: 'string' },
      'session-id': { type: 'string' },
      'parent-card-id': { type: 'string' },
      status: { type: 'string' },
      decision: { type: 'string' },
      annotation: { type: 'string' },
      limit: { type: 'string' },
      json: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  })

  if (values.help) {
    process.stdout.write(
      [
        'RSI Approval Inbox (SQLite WAL)',
        '',
        'Usage:',
        '  node runtime/inbox.mts <subcommand> [options]',
        '',
        'Subcommands:',
        '  add      Enqueue an async human decision card',
        '  list     List inbox cards (optional --status, --kind, --repo, --limit)',
        '  get      Fetch a single card by --id',
        '  decide   Decide a card (--id, --decision approved|rejected|rework, --annotation)',
        '',
        'Options:',
        '  --db <path>            Override SQLite path (default: <git-common-dir>/rsi-inbox.sqlite3)',
        '  --root <path>          Repo root for resolving <git-common-dir> (default: .)',
        '  --repo <path>          Repo identifier stored on the card',
        '  --id <id>              Card id',
        '  --kind <kind>          plan | diff | ratchet_candidate | escalation | l4_evidence',
        '  --title <text>         Card title',
        '  --summary <text>       Card summary',
        '  --candidate-sha <sha>  Candidate git SHA (alias: --sha)',
        '  --diff-excerpt <text>  Diff excerpt (alias: --diff)',
        '  --metrics-json <json>  Metrics JSON payload (alias: --metrics)',
        '  --evidence <csv>       Comma-separated evidence file paths',
        '  --decision <d>         approved | rejected | rework',
        '  --annotation <text>    Human review annotation / rework notes',
        '  --json <json>          Full JSON input for add',
      ].join('\n') + '\n',
    )
    return
  }

  const root = values.root ?? values.repo ?? '.'
  const dbPath = resolveInboxPath(root, values.db)
  const cmd = positionals[0] ?? 'list'
  const inbox = new ApprovalInbox(dbPath)
  try {
    if (cmd === 'add') {
      const fromJson = values.json ? (JSON.parse(values.json) as Partial<InboxCardInput>) : {}
      const title = values.title ?? fromJson.title
      if (!title) throw new Error('add requires --title or --json.title')
      const card = inbox.add({
        ...fromJson,
        id: values.id ?? fromJson.id,
        kind: (values.kind as InboxCardKind | undefined) ?? fromJson.kind ?? 'diff',
        title,
        summary: values.summary ?? fromJson.summary ?? '',
        repo: values.repo ?? fromJson.repo ?? (values.root ? resolve(values.root) : ''),
        candidateSha: values['candidate-sha'] ?? values.sha ?? fromJson.candidateSha ?? '',
        diffExcerpt: values['diff-excerpt'] ?? values.diff ?? fromJson.diffExcerpt ?? '',
        metricsJson: values['metrics-json'] ?? values.metrics ?? fromJson.metricsJson ?? '',
        evidencePaths: values.evidence ? splitCsv(values.evidence) : fromJson.evidencePaths,
        taskId: values['task-id'] ?? fromJson.taskId,
        dispatchId: values['dispatch-id'] ?? fromJson.dispatchId,
        worktreePath: values['worktree-path'] ?? fromJson.worktreePath,
        branchName: values['branch-name'] ?? fromJson.branchName,
        adapter: values.adapter ?? fromJson.adapter,
        model: values.model ?? fromJson.model,
        sessionId: values['session-id'] ?? fromJson.sessionId,
        parentCardId: values['parent-card-id'] ?? fromJson.parentCardId,
      })
      process.stdout.write(`${JSON.stringify({ ok: true, dbPath, card })}\n`)
      return
    }

    if (cmd === 'list') {
      const cards = inbox.list({
        status: values.status as InboxCardStatus | undefined,
        kind: values.kind as InboxCardKind | undefined,
        repo: values.repo,
        limit: values.limit ? Number(values.limit) : undefined,
      })
      process.stdout.write(`${JSON.stringify({ ok: true, dbPath, count: cards.length, counts: inbox.counts(), cards })}\n`)
      return
    }

    if (cmd === 'get') {
      const id = values.id ?? positionals[1]
      if (!id) throw new Error('get requires --id')
      const card = inbox.get(id)
      if (!card) {
        process.stdout.write(`${JSON.stringify({ ok: false, dbPath, error: `inbox card not found: ${id}` })}\n`)
        process.exitCode = 1
        return
      }
      process.stdout.write(`${JSON.stringify({ ok: true, dbPath, card })}\n`)
      return
    }

    if (cmd === 'decide') {
      const id = values.id ?? positionals[1]
      if (!id) throw new Error('decide requires --id')
      const decision = values.decision
      if (!decision || !isInboxDecision(decision)) {
        throw new Error('decide requires --decision approved|rejected|rework')
      }
      const card = inbox.decide(id, { decision, annotation: values.annotation ?? '' })
      process.stdout.write(`${JSON.stringify({ ok: true, dbPath, card, wakeupMessage: card.wakeupMessage })}\n`)
      return
    }

    throw new Error(`unknown inbox subcommand: ${cmd}`)
  } finally {
    inbox.close()
  }
}

if (isDirectCliRun()) {
  try {
    runCli()
  } catch (err) {
    process.stdout.write(`${JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) })}\n`)
    process.exitCode = 1
  }
}
