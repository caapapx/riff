import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, realpathSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

export type BlackboardEntryKind = 'evidence' | 'assignment' | 'verdict' | 'note' | 'artifact' | 'invariant'

export type AuthGrantStatus = 'active' | 'revoked'

export type AuthGrant = {
  id: string
  scope: string
  allowedActions: string[]
  forbiddenTargets: string[]
  stopConditions: string[]
  grantedBy: string
  grantedAtIso: string
  expiresAtIso: string
  status: AuthGrantStatus
}

export type GrantCheckResult = {
  authorized: boolean
  matchedGrant?: AuthGrant
  reason: string
}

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
  activeGrantCount: number
  invariantCount: number
  recentTopics: string[]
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

function normalizePathLike(raw: string): string {
  return raw
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/\/+$/, '')
    .toLowerCase()
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function targetMatchesForbidden(target: string, forbidden: string): boolean {
  const normTarget = normalizePathLike(target)
  const normForbid = normalizePathLike(forbidden)
  if (!normTarget || !normForbid) return false
  if (normTarget === normForbid) return true
  if (normTarget.startsWith(`${normForbid}/`) || normTarget.endsWith(`/${normForbid}`)) return true
  const boundaryRe = new RegExp(`(?:^|[^a-z0-9_])${escapeRegExp(normForbid)}(?:$|[^a-z0-9_])`, 'i')
  return boundaryRe.test(normTarget)
}

function scopeMatchesGrant(grantScope: string, requestedScope?: string): boolean {
  const gs = normalizePathLike(grantScope)
  if (!gs || gs === '*') return true
  if (!requestedScope || !requestedScope.trim()) return true
  const rs = normalizePathLike(requestedScope)
  return rs === gs || rs.startsWith(`${gs}/`)
}

function parseJsonStringArray(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.map(x => String(x)).filter(Boolean) : []
  } catch {
    return []
  }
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

      CREATE TABLE IF NOT EXISTS auth_grants (
        id TEXT PRIMARY KEY,
        scope TEXT NOT NULL,
        allowed_actions_json TEXT NOT NULL,
        forbidden_targets_json TEXT NOT NULL,
        stop_conditions_json TEXT NOT NULL,
        granted_by TEXT NOT NULL,
        granted_at_iso TEXT NOT NULL,
        expires_at_iso TEXT NOT NULL,
        status TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_grants_status_exp ON auth_grants(status, expires_at_iso DESC);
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

  issueGrant(input: {
    id?: string
    scope: string
    allowedActions: string[]
    forbiddenTargets?: string[]
    stopConditions?: string[]
    grantedBy?: string
    ttlMinutes?: number
    grantedAtIso?: string
    expiresAtIso?: string
  }): AuthGrant {
    const nowMs = input.grantedAtIso ? Date.parse(input.grantedAtIso) : Date.now()
    const safeNowMs = Number.isFinite(nowMs) ? nowMs : Date.now()
    const ttlMin = typeof input.ttlMinutes === 'number' && Number.isFinite(input.ttlMinutes) && input.ttlMinutes > 0 ? input.ttlMinutes : 480
    const grantedAtIso = input.grantedAtIso ?? new Date(safeNowMs).toISOString()
    const expiresAtIso = input.expiresAtIso ?? new Date(safeNowMs + ttlMin * 60_000).toISOString()

    const grant: AuthGrant = {
      id: input.id?.trim() || `gr-${randomUUID().slice(0, 12)}`,
      scope: input.scope.trim() || '*',
      allowedActions: normalizeStringList(input.allowedActions),
      forbiddenTargets: normalizeStringList(input.forbiddenTargets),
      stopConditions: normalizeStringList(input.stopConditions),
      grantedBy: input.grantedBy?.trim() || 'owner',
      grantedAtIso,
      expiresAtIso,
      status: 'active',
    }

    this.#db
      .prepare(
        `INSERT INTO auth_grants (
           id, scope, allowed_actions_json, forbidden_targets_json, stop_conditions_json,
           granted_by, granted_at_iso, expires_at_iso, status
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active')
         ON CONFLICT(id) DO UPDATE SET
           scope = excluded.scope,
           allowed_actions_json = excluded.allowed_actions_json,
           forbidden_targets_json = excluded.forbidden_targets_json,
           stop_conditions_json = excluded.stop_conditions_json,
           granted_by = excluded.granted_by,
           granted_at_iso = excluded.granted_at_iso,
           expires_at_iso = excluded.expires_at_iso,
           status = 'active'`,
      )
      .run(
        grant.id,
        grant.scope,
        JSON.stringify(grant.allowedActions),
        JSON.stringify(grant.forbiddenTargets),
        JSON.stringify(grant.stopConditions),
        grant.grantedBy,
        grant.grantedAtIso,
        grant.expiresAtIso,
      )
    return grant
  }

  listGrants(filter: { status?: 'active' | 'revoked' | 'expired'; nowMs?: number; limit?: number } = {}): AuthGrant[] {
    const nowMs = typeof filter.nowMs === 'number' && Number.isFinite(filter.nowMs) ? filter.nowMs : Date.now()
    const limit = Math.max(1, Math.min(200, Math.floor(filter.limit ?? 50)))
    const rows = this.#db
      .prepare(
        `SELECT id, scope, allowed_actions_json, forbidden_targets_json, stop_conditions_json,
                granted_by, granted_at_iso, expires_at_iso, status
         FROM auth_grants
         ORDER BY granted_at_iso DESC, rowid DESC
         LIMIT 500`,
      )
      .all() as Array<{
      id: string
      scope: string
      allowed_actions_json: string
      forbidden_targets_json: string
      stop_conditions_json: string
      granted_by: string
      granted_at_iso: string
      expires_at_iso: string
      status: string
    }>

    const grants: AuthGrant[] = []
    for (const row of rows) {
      const expMs = Date.parse(row.expires_at_iso)
      const isExpired = Number.isFinite(expMs) && expMs <= nowMs
      if (filter.status === 'revoked' && row.status !== 'revoked') continue
      if (filter.status === 'active' && (row.status !== 'active' || isExpired)) continue
      if (filter.status === 'expired' && (row.status !== 'active' || !isExpired)) continue
      grants.push({
        id: row.id,
        scope: row.scope,
        allowedActions: parseJsonStringArray(row.allowed_actions_json),
        forbiddenTargets: parseJsonStringArray(row.forbidden_targets_json),
        stopConditions: parseJsonStringArray(row.stop_conditions_json),
        grantedBy: row.granted_by,
        grantedAtIso: row.granted_at_iso,
        expiresAtIso: row.expires_at_iso,
        status: (row.status === 'revoked' ? 'revoked' : 'active') as AuthGrantStatus,
      })
      if (grants.length >= limit) break
    }
    return grants
  }

  checkGrant(input: { action: string; target?: string; scope?: string; nowMs?: number }): GrantCheckResult {
    const action = input.action.trim()
    if (!action) return { authorized: false, reason: 'missing_action' }
    const activeGrants = this.listGrants({ status: 'active', nowMs: input.nowMs, limit: 200 })
    const target = input.target?.trim() ?? ''

    if (target) {
      for (const grant of activeGrants) {
        for (const forbidden of grant.forbiddenTargets) {
          if (targetMatchesForbidden(target, forbidden)) {
            return {
              authorized: false,
              matchedGrant: grant,
              reason: `forbidden_target:${forbidden}`,
            }
          }
        }
      }
    }

    for (const grant of activeGrants) {
      if (!scopeMatchesGrant(grant.scope, input.scope)) continue
      if (grant.allowedActions.includes(action) || grant.allowedActions.includes('*')) {
        return {
          authorized: true,
          matchedGrant: grant,
          reason: 'matched_active_grant',
        }
      }
    }

    return { authorized: false, reason: 'no_matching_active_grant' }
  }

  revokeGrant(id: string): boolean {
    const res = this.#db.prepare(`UPDATE auth_grants SET status = 'revoked' WHERE id = ? AND status = 'active'`).run(id)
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

    const activeGrantCount = this.listGrants({ status: 'active', limit: 200 }).length
    const invariantCount = entriesByKind.invariant ?? 0

    const topicRows = this.#db
      .prepare(`SELECT topic FROM entries GROUP BY topic ORDER BY MAX(created_at_iso) DESC LIMIT 8`)
      .all() as Array<{ topic: string }>

    return {
      dbPath: this.dbPath,
      entryCount,
      entriesByKind,
      openIssueCount,
      resolvedIssueCount,
      activeGrantCount,
      invariantCount,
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
      scope: { type: 'string' },
      allow: { type: 'string' },
      forbid: { type: 'string' },
      stop: { type: 'string' },
      by: { type: 'string' },
      'ttl-min': { type: 'string' },
      action: { type: 'string' },
      target: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  })

  if (values.help) {
    process.stdout.write(
      [
        'Usage: rsi blackboard <summary|post|query|report-issue|issues|resolve-issue|grant|grants|check-grant|revoke-grant> [options]',
        '  --root, --repo <dir>   Target repo root (default: .)',
        '  --db <path>            Explicit sqlite db path',
        '  --topic <name>         Entry topic',
        '  --kind <kind>          evidence | assignment | verdict | note | artifact | invariant',
        '  --author <id>          Agent / worker id',
        '  --sha <sha>            Candidate commit SHA',
        '  --payload <json>       JSON payload object',
        '  --category <cat>       missing_file | tool_failure | credential | stale_rule | budget | other',
        '  --reporter <id>        Reporter id',
        '  --summary <text>       Issue summary',
        '  --detail <text>        Issue detail',
        '  --ref <ref>            Evidence reference',
        '  --id <id>              Issue/grant id for resolve-issue / revoke-grant',
        '  --status <st>          open | resolved (issues) or active | revoked | expired (grants)',
        '  --scope <scope>        Grant scope path or * (default: *)',
        '  --allow <csv>          Comma-separated allowed actions (e.g. commit,push,deploy:staging)',
        '  --forbid <csv>         Comma-separated forbidden targets (e.g. deploy:prod,.env)',
        '  --stop <csv>           Comma-separated stop conditions',
        '  --by <id>              Grant issuer id (default: owner)',
        '  --ttl-min <n>          Grant TTL in minutes (default: 480)',
        '  --action <name>        Action name for check-grant',
        '  --target <target>      Optional target path/host for check-grant',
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
    if (cmd === 'grant') {
      const splitCsv = (raw?: string) => (raw ? raw.split(',').map(s => s.trim()).filter(Boolean) : [])
      const grant = bb.issueGrant({
        scope: values.scope ?? '*',
        allowedActions: splitCsv(values.allow),
        forbiddenTargets: splitCsv(values.forbid),
        stopConditions: splitCsv(values.stop),
        grantedBy: values.by,
        ttlMinutes: values['ttl-min'] ? Number(values['ttl-min']) : undefined,
      })
      process.stdout.write(`${JSON.stringify({ ok: true, grant })}\n`)
      return
    }
    if (cmd === 'grants') {
      const st = values.status
      const grantStatus = st === 'active' || st === 'revoked' || st === 'expired' ? st : undefined
      const grants = bb.listGrants({ status: grantStatus, limit })
      process.stdout.write(`${JSON.stringify({ ok: true, dbPath, count: grants.length, grants })}\n`)
      return
    }
    if (cmd === 'check-grant') {
      if (!values.action) throw new Error('check-grant requires --action')
      const check = bb.checkGrant({
        action: values.action,
        target: values.target,
        scope: values.scope,
      })
      process.stdout.write(`${JSON.stringify({ ok: true, ...check })}\n`)
      return
    }
    if (cmd === 'revoke-grant') {
      if (!values.id) throw new Error('revoke-grant requires --id')
      const revoked = bb.revokeGrant(values.id)
      process.stdout.write(`${JSON.stringify({ ok: revoked, id: values.id })}\n`)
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
