import { execFile, execFileSync } from 'node:child_process'
import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { promisify } from 'node:util'
import type { HostKind, HostSessionSummary, MultiHostScanResult } from './watch-hosts.mts'

const execFileAsync = promisify(execFile)

export type MagpieModelBreakdown = {
  model: string
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  costUsd: number
  priced: boolean
}

export type MagpieSessionRecord = {
  agent: string
  host: HostKind | null
  id: string
  cwd: string
  title: string
  startMs: number
  lastMs: number
  path: string
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  costUsd: number
  models: MagpieModelBreakdown[]
}

export type MagpieQuotaWindow = {
  provider: string
  name: string
  plan: string
  windowName: string
  usedPct: number
  remainingPct: number
  resetsAt: string
  routedCalls: number
  routedTokens: number
  routedCacheRead: number
  routedCostUsd: number
}

export type MagpieUsageTelemetry = {
  windowLabel: string
  requestCount: number
  totalCostUsd: number
  avgTtftMs: number
  p95TtftMs: number
  avgDurationMs: number
  swappedCount: number
  retryCount: number
  errorCount: number
  reasoningTokens: number
  sessionId?: string
  sessionRequests: number
  sessionCostUsd: number
  sessionAvgTtftMs: number
  sessionSwapped: number
}

export type MagpieTelemetrySnapshot = {
  available: boolean
  checkedAtIso: string
  sessionsCount: number
  quotas: MagpieQuotaWindow[]
  usage24h: MagpieUsageTelemetry | null
  error?: string
}

const SECRET_RE = /\b(sk-[A-Za-z0-9_-]{4})[A-Za-z0-9_-]+/g

function redactSecrets(text: string): string {
  return text.replace(SECRET_RE, '$1****')
}

function mapMagpieAgentToHost(agent: string): HostKind | null {
  const low = agent.trim().toLowerCase()
  if (low === 'claude' || low === 'claude-code' || low === 'cc') return 'claude'
  if (low === 'codex') return 'codex'
  if (low === 'antigravity' || low === 'agy') return 'antigravity'
  if (low === 'kimi' || low === 'kimi-code') return 'kimi'
  return null
}

function expandTilde(rawPath: string): string {
  if (!rawPath) return ''
  if (rawPath.startsWith('~/')) return resolve(homedir(), rawPath.slice(2))
  return rawPath
}

function parseIsoMs(raw: unknown): number {
  if (typeof raw !== 'string' || !raw.trim()) return 0
  const parsed = Date.parse(raw)
  return Number.isFinite(parsed) ? parsed : 0
}

function toFiniteNumber(raw: unknown): number {
  const n = typeof raw === 'number' ? raw : Number(raw)
  return Number.isFinite(n) ? n : 0
}

export function parseMagpieSessionsJson(raw: string): MagpieSessionRecord[] {
  const trimmed = raw.trim()
  if (!trimmed || trimmed[0] !== '[') return []
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    return []
  }
  if (!Array.isArray(parsed)) return []

  const out: MagpieSessionRecord[] = []
  for (const item of parsed) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const id = typeof rec.id === 'string' ? rec.id.trim() : ''
    const agent = typeof rec.agent === 'string' ? rec.agent.trim() : ''
    if (!id || !agent) continue

    const modelsRaw = Array.isArray(rec.models) ? rec.models : []
    const models: MagpieModelBreakdown[] = []
    for (const m of modelsRaw) {
      if (!m || typeof m !== 'object') continue
      const mr = m as Record<string, unknown>
      if (typeof mr.model !== 'string' || !mr.model.trim()) continue
      models.push({
        model: mr.model.trim(),
        input: toFiniteNumber(mr.input),
        output: toFiniteNumber(mr.output),
        cacheRead: toFiniteNumber(mr.cache_read),
        cacheWrite: toFiniteNumber(mr.cache_write),
        costUsd: toFiniteNumber(mr.cost),
        priced: Boolean(mr.priced),
      })
    }

    out.push({
      agent,
      host: mapMagpieAgentToHost(agent),
      id,
      cwd: typeof rec.cwd === 'string' ? rec.cwd.trim() : '',
      title: typeof rec.title === 'string' ? redactSecrets(rec.title.trim()) : '',
      startMs: parseIsoMs(rec.start),
      lastMs: parseIsoMs(rec.last),
      path: typeof rec.path === 'string' ? expandTilde(rec.path.trim()) : '',
      input: toFiniteNumber(rec.input),
      output: toFiniteNumber(rec.output),
      cacheRead: toFiniteNumber(rec.cache_read),
      cacheWrite: toFiniteNumber(rec.cache_write),
      costUsd: toFiniteNumber(rec.cost),
      models,
    })
  }
  return out
}

export function parseMagpieQuotaJson(raw: string): MagpieQuotaWindow[] {
  const trimmed = raw.trim()
  if (!trimmed || trimmed[0] !== '[') return []
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    return []
  }
  if (!Array.isArray(parsed)) return []

  const out: MagpieQuotaWindow[] = []
  for (const item of parsed) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const provider = typeof rec.provider === 'string' ? rec.provider.trim() : ''
    const name = typeof rec.name === 'string' ? rec.name.trim() : provider
    const plan = typeof rec.plan === 'string' ? rec.plan.trim() : ''
    const windows = Array.isArray(rec.windows) ? rec.windows : []
    for (const w of windows) {
      if (!w || typeof w !== 'object') continue
      const wr = w as Record<string, unknown>
      const holds = wr.holds && typeof wr.holds === 'object' ? (wr.holds as Record<string, unknown>) : null
      const routed = holds?.routed && typeof holds.routed === 'object' ? (holds.routed as Record<string, unknown>) : null
      const usedPct = Math.max(0, Math.min(100, Math.round(toFiniteNumber(wr.used))))
      const remainingPct =
        wr.remaining !== undefined ? Math.max(0, Math.min(100, Math.round(toFiniteNumber(wr.remaining)))) : Math.max(0, 100 - usedPct)
      out.push({
        provider: provider || 'unknown',
        name: name || provider || 'unknown',
        plan,
        windowName: typeof wr.name === 'string' ? wr.name.trim() : 'window',
        usedPct,
        remainingPct,
        resetsAt: typeof wr.resetsAt === 'string' ? wr.resetsAt.trim() : '',
        routedCalls: Math.round(toFiniteNumber(routed?.calls)),
        routedTokens: Math.round(toFiniteNumber(routed?.tokens ?? holds?.tokens)),
        routedCacheRead: Math.round(toFiniteNumber(routed?.cacheRead)),
        routedCostUsd: toFiniteNumber(routed?.cost ?? holds?.cost),
      })
    }
  }
  return out
}

function parseCsvLine(line: string): string[] {
  const fields: string[] = []
  let cur = ''
  let inQuotes = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"'
        i += 1
      } else if (ch === '"') {
        inQuotes = false
      } else {
        cur += ch
      }
    } else if (ch === '"') {
      inQuotes = true
    } else if (ch === ',') {
      fields.push(cur)
      cur = ''
    } else {
      cur += ch
    }
  }
  fields.push(cur)
  return fields
}

export function parseMagpieUsageCsv(raw: string, sessionId?: string, windowLabel = '24h'): MagpieUsageTelemetry | null {
  const lines = raw
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean)
  if (lines.length < 2) return null

  const headers = parseCsvLine(lines[0])
  const idx = (name: string): number => headers.indexOf(name)
  const iCost = idx('cost_usd')
  const iDur = idx('duration_ms')
  const iTtft = idx('ttft_ms')
  const iSwap = idx('swapped')
  const iTries = idx('tries')
  const iHanded = idx('handed_on')
  const iErr = idx('error')
  const iReason = idx('reasoning_tokens')
  const iSession = idx('session')
  if (iCost < 0 && iTtft < 0 && iDur < 0) return null

  let requestCount = 0
  let totalCostUsd = 0
  let durSum = 0
  let durCount = 0
  const ttftVals: number[] = []
  let swappedCount = 0
  let retryCount = 0
  let errorCount = 0
  let reasoningTokens = 0

  let sessionRequests = 0
  let sessionCostUsd = 0
  let sessionTtftSum = 0
  let sessionTtftCount = 0
  let sessionSwapped = 0

  for (let r = 1; r < lines.length; r++) {
    const cols = parseCsvLine(lines[r])
    requestCount += 1
    const cost = iCost >= 0 ? toFiniteNumber(cols[iCost]) : 0
    const dur = iDur >= 0 ? toFiniteNumber(cols[iDur]) : 0
    const ttft = iTtft >= 0 ? toFiniteNumber(cols[iTtft]) : 0
    const swapped = iSwap >= 0 && cols[iSwap] === 'true'
    const tries = iTries >= 0 ? toFiniteNumber(cols[iTries]) : 0
    const handedOn = iHanded >= 0 && cols[iHanded] === 'true'
    const isErr = iErr >= 0 && cols[iErr] === 'true'
    const reason = iReason >= 0 ? toFiniteNumber(cols[iReason]) : 0
    const sess = iSession >= 0 ? cols[iSession] : ''

    totalCostUsd += cost
    if (dur > 0) {
      durSum += dur
      durCount += 1
    }
    if (ttft > 0) ttftVals.push(ttft)
    if (swapped) swappedCount += 1
    if (tries > 1 || handedOn) retryCount += 1
    if (isErr) errorCount += 1
    reasoningTokens += reason

    if (sessionId && sess && sess === sessionId) {
      sessionRequests += 1
      sessionCostUsd += cost
      if (ttft > 0) {
        sessionTtftSum += ttft
        sessionTtftCount += 1
      }
      if (swapped) sessionSwapped += 1
    }
  }

  ttftVals.sort((a, b) => a - b)
  const avgTtftMs = ttftVals.length > 0 ? Math.round(ttftVals.reduce((a, b) => a + b, 0) / ttftVals.length) : 0
  const p95Idx = ttftVals.length > 0 ? Math.min(ttftVals.length - 1, Math.floor(ttftVals.length * 0.95)) : 0
  const p95TtftMs = ttftVals.length > 0 ? Math.round(ttftVals[p95Idx]) : 0

  return {
    windowLabel,
    requestCount,
    totalCostUsd,
    avgTtftMs,
    p95TtftMs,
    avgDurationMs: durCount > 0 ? Math.round(durSum / durCount) : 0,
    swappedCount,
    retryCount,
    errorCount,
    reasoningTokens: Math.round(reasoningTokens),
    sessionId,
    sessionRequests,
    sessionCostUsd,
    sessionAvgTtftMs: sessionTtftCount > 0 ? Math.round(sessionTtftSum / sessionTtftCount) : 0,
    sessionSwapped,
  }
}

export function mergeMagpieSessionsIntoHostScan(
  scan: MultiHostScanResult,
  magpieSessions: readonly MagpieSessionRecord[],
  nowMs = Date.now(),
): MultiHostScanResult {
  if (magpieSessions.length === 0) return scan
  const byId = new Map<string, MagpieSessionRecord>()
  for (const ms of magpieSessions) {
    byId.set(ms.id, ms)
  }

  const enrich = (s: HostSessionSummary): HostSessionSummary => {
    const m = byId.get(s.sessionId)
    if (!m) return s
    const primaryModel = m.models.length > 0 ? m.models[m.models.length - 1].model : s.model
    const stableModel = s.model && s.model !== 'unknown' ? s.model : primaryModel || s.model
    return {
      ...s,
      title: s.title && s.title !== s.sessionId ? s.title : m.title || s.title,
      model: stableModel,
      costUsd: m.costUsd > 0 ? m.costUsd : s.costUsd,
      inputTokens: m.input > 0 ? m.input : s.inputTokens,
      cacheReadTokens: m.cacheRead > 0 ? m.cacheRead : s.cacheReadTokens,
      source: 'magpie',
    }
  }

  const enrichedSessions = scan.sessions.map(enrich)
  const seen = new Set(enrichedSessions.map(s => `${s.host}:${s.sessionId}`))

  const enrichedByHost: Record<HostKind, HostSessionSummary[]> = {
    kimi: scan.byHost.kimi.map(enrich),
    claude: scan.byHost.claude.map(enrich),
    antigravity: scan.byHost.antigravity.map(enrich),
    codex: scan.byHost.codex.map(enrich),
  }

  for (const m of magpieSessions) {
    if (!m.host) continue
    const key = `${m.host}:${m.id}`
    if (seen.has(key)) continue
    seen.add(key)
    const active = m.lastMs > 0 && nowMs - m.lastMs <= 5 * 60 * 1000
    const primaryModel = m.models.length > 0 ? m.models[m.models.length - 1].model : undefined
    const added: HostSessionSummary = {
      host: m.host,
      sessionId: m.id,
      updatedAtIso: m.lastMs > 0 ? new Date(m.lastMs).toISOString() : new Date(nowMs).toISOString(),
      updatedAtMs: m.lastMs || nowMs,
      status: active ? 'active' : 'idle',
      title: m.title || m.id.slice(0, 12),
      model: primaryModel,
      workspaceMatch: 'exact',
      workspacePath: m.cwd || scan.repoRoot,
      rawPath: m.path || m.id,
      active,
      costUsd: m.costUsd > 0 ? m.costUsd : undefined,
      inputTokens: m.input > 0 ? m.input : undefined,
      cacheReadTokens: m.cacheRead > 0 ? m.cacheRead : undefined,
      source: 'magpie',
    }
    enrichedSessions.push(added)
    enrichedByHost[m.host].push(added)
  }

  enrichedSessions.sort((a, b) => b.updatedAtMs - a.updatedAtMs)
  const selectedSession = scan.selectedSession ? enrich(scan.selectedSession) : enrichedSessions[0] ?? null

  return {
    ...scan,
    selectedSession,
    sessions: enrichedSessions,
    byHost: enrichedByHost,
  }
}

type CacheEntry<T> = { atMs: number; value: T }
let sessionsCache: CacheEntry<{ repoRoot: string; records: MagpieSessionRecord[] }> | null = null
let telemetryCache: CacheEntry<MagpieTelemetrySnapshot> | null = null

function runMagpieCli(args: string[], timeoutMs = 2500): string | null {
  try {
    return execFileSync('magpie', args, {
      encoding: 'utf8',
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
  } catch {
    return null
  }
}

async function runMagpieCliAsync(args: string[], timeoutMs = 2500): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync('magpie', args, {
      encoding: 'utf8',
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
    })
    return stdout
  } catch {
    return null
  }
}

export async function probeMagpieSessionsAsync(repoRoot: string, force = false): Promise<MagpieSessionRecord[]> {
  const now = Date.now()
  if (!force && sessionsCache && sessionsCache.value.repoRoot === repoRoot && now - sessionsCache.atMs < 6000) {
    return sessionsCache.value.records
  }
  const raw = await runMagpieCliAsync(['sessions', '--folder', repoRoot, '--json'], 2500)
  const records = raw ? parseMagpieSessionsJson(raw) : []
  sessionsCache = { atMs: Date.now(), value: { repoRoot, records } }
  return records
}

export async function probeMagpieTelemetryAsync(opts: {
  repoRoot: string
  sessionId?: string
  force?: boolean
}): Promise<MagpieTelemetrySnapshot> {
  const now = Date.now()
  if (
    !opts.force &&
    telemetryCache &&
    now - telemetryCache.atMs < 15_000 &&
    telemetryCache.value.usage24h?.sessionId === opts.sessionId
  ) {
    return telemetryCache.value
  }

  const [sessions, quotaRaw, usageRaw] = await Promise.all([
    probeMagpieSessionsAsync(opts.repoRoot, Boolean(opts.force)),
    runMagpieCliAsync(['quota', '--json'], 2500),
    runMagpieCliAsync(['usage', '--csv', '--last', '24h'], 2500),
  ])

  const available = quotaRaw !== null || usageRaw !== null || sessions.length > 0
  const snap: MagpieTelemetrySnapshot = {
    available,
    checkedAtIso: new Date().toISOString(),
    sessionsCount: sessions.length,
    quotas: quotaRaw ? parseMagpieQuotaJson(quotaRaw) : [],
    usage24h: usageRaw ? parseMagpieUsageCsv(usageRaw, opts.sessionId, '24h') : null,
  }
  telemetryCache = { atMs: Date.now(), value: snap }
  return snap
}

export function probeMagpieSessions(repoRoot: string, force = false): MagpieSessionRecord[] {
  const now = Date.now()
  if (!force && sessionsCache && sessionsCache.value.repoRoot === repoRoot && now - sessionsCache.atMs < 6000) {
    return sessionsCache.value.records
  }
  const raw = runMagpieCli(['sessions', '--folder', repoRoot, '--json'], 2500)
  const records = raw ? parseMagpieSessionsJson(raw) : []
  sessionsCache = { atMs: now, value: { repoRoot, records } }
  return records
}

export function probeMagpieTelemetry(opts: { repoRoot: string; sessionId?: string; force?: boolean }): MagpieTelemetrySnapshot {
  const now = Date.now()
  if (
    !opts.force &&
    telemetryCache &&
    now - telemetryCache.atMs < 15_000 &&
    telemetryCache.value.usage24h?.sessionId === opts.sessionId
  ) {
    return telemetryCache.value
  }

  const sessions = probeMagpieSessions(opts.repoRoot, Boolean(opts.force))
  const quotaRaw = runMagpieCli(['quota', '--json'], 2500)
  const usageRaw = runMagpieCli(['usage', '--csv', '--last', '24h'], 2500)

  const available = quotaRaw !== null || usageRaw !== null || sessions.length > 0
  const snap: MagpieTelemetrySnapshot = {
    available,
    checkedAtIso: new Date(now).toISOString(),
    sessionsCount: sessions.length,
    quotas: quotaRaw ? parseMagpieQuotaJson(quotaRaw) : [],
    usage24h: usageRaw ? parseMagpieUsageCsv(usageRaw, opts.sessionId, '24h') : null,
  }
  telemetryCache = { atMs: now, value: snap }
  return snap
}
