import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, realpathSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

export type BlackboardEntryKind = 'evidence' | 'assignment' | 'verdict' | 'note' | 'artifact'

export type BlackboardEntry = {
  id: string
  topic: string
  kind: BlackboardEntryKind
  author: string
  candidateSha: string
  payload: Record<string, unknown>
  createdAtIso: string
}

export type HarnessIssueCategory = 'missing_file' | 'tool_failure' | 'credential' | 'stale_rule' | 'budget' | 'other'
export type HarnessIssueStatus = 'open' | 'resolved'

export type HarnessIssue = {
  id: string
  category: HarnessIssueCategory
  reporter: string
  summary: string
  detail: string
  evidenceRef: string
  status: HarnessIssueStatus
  createdAtIso: string
  resolvedAtIso: string | null
}

export type BlackboardSummary = {
  dbPath: string
  entryCount: number
  entriesByKind: Record<string, number>
  openIssueCount: number
  resolvedIssueCount: number
  recentTopics: string[]
}

export function resolveBlackboardPath(repoRoot: string, explicitDb?: string): string {
  if (explicitDb && explicitDb.trim()) {
    const raw = explicitDb.trim()
    return isAbsolute(raw) ? raw : resolve(repoRoot, raw)
  }
  const safeRoot = existsSync(repoRoot) ? repoRoot : process.cwd()
  try {
    const rawCommon = execFileSync('git', ['rev-parse', '--git-common-dir'], {
      cwd: safeRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
    if (rawCommon) {
      const commonDir = isAbsolute(rawCommon) ? rawCommon : resolve(safeRoot, rawCommon)
      return join(commonDir, 'rsi-blackboard.sqlite3')
    }
  } catch {
    // Fall back to <repoRoot>/.git when not inside a git worktree
  }
  return join(repoRoot, '.git', 'rsi-blackboard.sqlite3')
}

export class SharedBlackboard {
  readonly dbPath: string
  #db: DatabaseSync

  constructor(dbPath: string) {
    this.dbPath = dbPath
    mkdirSync(dirname(dbPath), { recursive: true })
    this.#db = new DatabaseSync(dbPath)
    this.#db.exec('PRAGMA journal_mode = WAL;')
    this.#db.exec('PRAGMA busy_timeout = 5000;')
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS entries (
        id TEXT PRIMARY KEY,
        topic TEXT NOT NULL,
        kind TEXT NOT NULL,
        author TEXT NOT NULL,
        candidate_sha TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at_iso TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_entries_topic_time ON entries(topic, created_at_iso DESC);

      CREATE TABLE IF NOT EXISTS harness_issues (
        id TEXT PRIMARY KEY,
        category TEXT NOT NULL,
        reporter TEXT NOT NULL,
        summary TEXT NOT NULL,
        detail TEXT NOT NULL,
        evidence_ref TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at_iso TEXT NOT NULL,
        resolved_at_iso TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_issues_status_time ON harness_issues(status, created_at_iso DESC);
    `)
  }

  postEntry(input: {
    id?: string
    topic: string
    kind: BlackboardEntryKind
    author: string
    candidateSha?: string
    payload?: Record<string, unknown>
    createdAtIso?: string
  }): BlackboardEntry {
    const entry: BlackboardEntry = {
      id: input.id?.trim() || `bb-${randomUUID().slice(0, 12)}`,
      topic: input.topic.trim() || 'general',
      kind: input.kind,
      author: input.author.trim() || 'unknown',
      candidateSha: input.candidateSha?.trim() ?? '',
      payload: input.payload ?? {},
      createdAtIso: input.createdAtIso ?? new Date().toISOString(),
    }
    this.#db
      .prepare(
        `INSERT INTO entries (id, topic, kind, author, candidate_sha, payload_json, created_at_iso)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           topic = excluded.topic,
           kind = excluded.kind,
           author = excluded.author,
           candidate_sha = excluded.candidate_sha,
           payload_json = excluded.payload_json,
           created_at_iso = excluded.created_at_iso`,
      )
      .run(
        entry.id,
        entry.topic,
        entry.kind,
        entry.author,
        entry.candidateSha,
        JSON.stringify(entry.payload),
        entry.createdAtIso,
      )
    return entry
  }

  queryEntries(filter: { topic?: string; kind?: BlackboardEntryKind; author?: string; candidateSha?: string; limit?: number } = {}): BlackboardEntry[] {
    const clauses: string[] = []
    const params: Array<string | number> = []
    if (filter.topic) {
      clauses.push('topic = ?')
      params.push(filter.topic)
    }
    if (filter.kind) {
      clauses.push('kind = ?')
      params.push(filter.kind)
    }
    if (filter.author) {
      clauses.push('author = ?')
      params.push(filter.author)
    }
    if (filter.candidateSha) {
      clauses.push('candidate_sha = ?')
      params.push(filter.candidateSha)
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
    const limit = Math.max(1, Math.min(500, Math.floor(filter.limit ?? 50)))
    params.push(limit)
    const rows = this.#db
      .prepare(
        `SELECT id, topic, kind, author, candidate_sha, payload_json, created_at_iso
         FROM entries ${where}
         ORDER BY created_at_iso DESC, rowid DESC
         LIMIT ?`,
      )
      .all(...params) as Array<{
      id: string
      topic: string
      kind: string
      author: string
      candidate_sha: string
      payload_json: string
      created_at_iso: string
    }>

    return rows.map(row => {
      let payload: Record<string, unknown> = {}
      try {
        const parsed = JSON.parse(row.payload_json)
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          payload = parsed as Record<string, unknown>
        }
      } catch {
        payload = { raw: row.payload_json }
      }
      return {
        id: row.id,
        topic: row.topic,
        kind: row.kind as BlackboardEntryKind,
        author: row.author,
        candidateSha: row.candidate_sha,
        payload,
        createdAtIso: row.created_at_iso,
      }
    })
  }

  reportIssue(input: {
    id?: string
    category: HarnessIssueCategory
    reporter: string
    summary: string
    detail?: string
    evidenceRef?: string
    createdAtIso?: string
  }): HarnessIssue {
    const issue: HarnessIssue = {
      id: input.id?.trim() || `hi-${randomUUID().slice(0, 12)}`,
      category: input.category,
      reporter: input.reporter.trim() || 'agent',
      summary: input.summary.trim(),
      detail: input.detail?.trim() ?? '',
      evidenceRef: input.evidenceRef?.trim() ?? '',
      status: 'open',
      createdAtIso: input.createdAtIso ?? new Date().toISOString(),
      resolvedAtIso: null,
    }
    this.#db
      .prepare(
        `INSERT INTO harness_issues (id, category, reporter, summary, detail, evidence_ref, status, created_at_iso, resolved_at_iso)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)
         ON CONFLICT(id) DO UPDATE SET
           category = excluded.category,
           reporter = excluded.reporter,
           summary = excluded.summary,
           detail = excluded.detail,
           evidence_ref = excluded.evidence_ref,
           status = excluded.status`,
      )
      .run(issue.id, issue.category, issue.reporter, issue.summary, issue.detail, issue.evidenceRef, issue.status, issue.createdAtIso)
    return issue
  }

  listIssues(filter: { status?: HarnessIssueStatus; category?: HarnessIssueCategory; limit?: number } = {}): HarnessIssue[] {
    const clauses: string[] = []
    const params: Array<string | number> = []
    if (filter.status) {
      clauses.push('status = ?')
      params.push(filter.status)
    }
    if (filter.category) {
      clauses.push('category = ?')
      params.push(filter.category)
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
    const limit = Math.max(1, Math.min(200, Math.floor(filter.limit ?? 50)))
    params.push(limit)
    const rows = this.#db
      .prepare(
        `SELECT id, category, reporter, summary, detail, evidence_ref, status, created_at_iso, resolved_at_iso
         FROM harness_issues ${where}
         ORDER BY created_at_iso DESC, rowid DESC
         LIMIT ?`,
      )
      .all(...params) as Array<{
      id: string
      category: string
      reporter: string
      summary: string
      detail: string
      evidence_ref: string
      status: string
      created_at_iso: string
      resolved_at_iso: string | null
    }>

    return rows.map(row => ({
      id: row.id,
      category: row.category as HarnessIssueCategory,
      reporter: row.reporter,
      summary: row.summary,
      detail: row.detail,
      evidenceRef: row.evidence_ref,
      status: row.status as HarnessIssueStatus,
      createdAtIso: row.created_at_iso,
      resolvedAtIso: row.resolved_at_iso,
    }))
  }

  resolveIssue(id: string): boolean {
    const res = this.#db
      .prepare(`UPDATE harness_issues SET status = 'resolved', resolved_at_iso = ? WHERE id = ? AND status = 'open'`)
      .run(new Date().toISOString(), id)
    return Number(res.changes) > 0
  }

  summary(): BlackboardSummary {
    const kindRows = this.#db
      .prepare(`SELECT kind, COUNT(*) AS cnt FROM entries GROUP BY kind`)
      .all() as Array<{ kind: string; cnt: number }>
    const entriesByKind: Record<string, number> = {}
    let entryCount = 0
    for (const r of kindRows) {
      entriesByKind[r.kind] = Number(r.cnt)
      entryCount += Number(r.cnt)
    }

    const issueRows = this.#db
      .prepare(`SELECT status, COUNT(*) AS cnt FROM harness_issues GROUP BY status`)
      .all() as Array<{ status: string; cnt: number }>
    let openIssueCount = 0
    let resolvedIssueCount = 0
    for (const r of issueRows) {
      if (r.status === 'open') openIssueCount = Number(r.cnt)
      else if (r.status === 'resolved') resolvedIssueCount = Number(r.cnt)
    }

    const topicRows = this.#db
      .prepare(`SELECT topic FROM entries GROUP BY topic ORDER BY MAX(created_at_iso) DESC LIMIT 8`)
      .all() as Array<{ topic: string }>

    return {
      dbPath: this.dbPath,
      entryCount,
      entriesByKind,
      openIssueCount,
      resolvedIssueCount,
      recentTopics: topicRows.map(r => r.topic),
    }
  }

  close(): void {
    this.#db.close()
  }
}

function isDirectCliRun(): boolean {
  if (!process.argv[1]) return false
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1])
  } catch {
    return false
  }
}

function runCli(): void {
  const { positionals, values } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: {
      root: { type: 'string' },
      repo: { type: 'string' },
      db: { type: 'string' },
      topic: { type: 'string' },
      kind: { type: 'string' },
      author: { type: 'string' },
      sha: { type: 'string' },
      payload: { type: 'string' },
      category: { type: 'string' },
      reporter: { type: 'string' },
      summary: { type: 'string' },
      detail: { type: 'string' },
      ref: { type: 'string' },
      id: { type: 'string' },
      status: { type: 'string' },
      limit: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  })

  if (values.help) {
    process.stdout.write(
      [
        'Usage: rsi blackboard <summary|post|query|report-issue|issues|resolve-issue> [options]',
        '  --root, --repo <dir>   Target repo root (default: .)',
        '  --db <path>            Explicit sqlite db path',
        '  --topic <name>         Entry topic',
        '  --kind <kind>          evidence | assignment | verdict | note | artifact',
        '  --author <id>          Agent / worker id',
        '  --sha <sha>            Candidate commit SHA',
        '  --payload <json>       JSON payload object',
        '  --category <cat>       missing_file | tool_failure | credential | stale_rule | budget | other',
        '  --reporter <id>        Reporter id',
        '  --summary <text>       Issue summary',
        '  --detail <text>        Issue detail',
        '  --ref <ref>            Evidence reference',
        '  --id <id>              Issue id for resolve-issue',
        '  --status <st>          open | resolved',
        '  --limit <n>            Max rows',
      ].join('\n') + '\n',
    )
    return
  }

  const root = values.root ?? values.repo ?? '.'
  const dbPath = resolveBlackboardPath(root, values.db)
  const cmd = positionals[0] ?? 'summary'
  const limit = values.limit ? Number(values.limit) : 50
  const bb = new SharedBlackboard(dbPath)
  try {
    if (cmd === 'summary') {
      process.stdout.write(`${JSON.stringify({ ok: true, ...bb.summary() })}\n`)
      return
    }
    if (cmd === 'post') {
      let payload: Record<string, unknown> = {}
      if (values.payload) payload = JSON.parse(values.payload) as Record<string, unknown>
      const entry = bb.postEntry({
        topic: values.topic ?? 'general',
        kind: (values.kind as BlackboardEntryKind) ?? 'note',
        author: values.author ?? 'coordinator',
        candidateSha: values.sha,
        payload,
      })
      process.stdout.write(`${JSON.stringify({ ok: true, entry })}\n`)
      return
    }
    if (cmd === 'query') {
      const entries = bb.queryEntries({
        topic: values.topic,
        kind: values.kind as BlackboardEntryKind | undefined,
        author: values.author,
        candidateSha: values.sha,
        limit,
      })
      process.stdout.write(`${JSON.stringify({ ok: true, dbPath, count: entries.length, entries })}\n`)
      return
    }
    if (cmd === 'report-issue') {
      if (!values.summary) throw new Error('report-issue requires --summary')
      const issue = bb.reportIssue({
        category: (values.category as HarnessIssueCategory) ?? 'other',
        reporter: values.reporter ?? 'agent',
        summary: values.summary,
        detail: values.detail,
        evidenceRef: values.ref,
      })
      process.stdout.write(`${JSON.stringify({ ok: true, issue })}\n`)
      return
    }
    if (cmd === 'issues') {
      const issues = bb.listIssues({
        status: values.status as HarnessIssueStatus | undefined,
        category: values.category as HarnessIssueCategory | undefined,
        limit,
      })
      process.stdout.write(`${JSON.stringify({ ok: true, dbPath, count: issues.length, issues })}\n`)
      return
    }
    if (cmd === 'resolve-issue') {
      if (!values.id) throw new Error('resolve-issue requires --id')
      const resolved = bb.resolveIssue(values.id)
      process.stdout.write(`${JSON.stringify({ ok: resolved, id: values.id })}\n`)
      return
    }
    throw new Error(`unknown blackboard subcommand: ${cmd}`)
  } finally {
    bb.close()
  }
}

if (isDirectCliRun()) {
  runCli()
}
