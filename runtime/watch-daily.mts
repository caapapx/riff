import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export const DEFAULT_DAILY_CACHE_DIR = join(homedir(), '.cache', 'rsi-watch')
export const DAILY_METRICS_FILENAME = 'daily-metrics.jsonl'

export type DailySessionContribution = {
  repoRoot?: string
  tokens: number
  inputUncached: number
  inputCacheRead: number
  inputCacheCreation: number
  outputTokens: number
  totalCost: number
  calls: number
  events: number
  cacheHitRatio: number
  passCount: number
  failCount: number
  unverifiableCount: number
  aiFastCalls: number
  aiDeepCalls: number
  updatedAtMs: number
}

export type DailyMetricsBucket = {
  day: string
  bundle_sha256: string
  tokens: number
  inputUncached: number
  inputCacheRead: number
  inputCacheCreation: number
  outputTokens: number
  totalCost: number
  calls: number
  events: number
  cacheHitRatio: number
  passCount: number
  failCount: number
  unverifiableCount: number
  aiFastCalls: number
  aiDeepCalls: number
  repoCount: number
  repos: string[]
  sessionCount: number
  updatedAtIso: string
  sessions?: Record<string, DailySessionContribution>
}

export type DailyRollingTotals = {
  days: number
  fromDay: string | null
  toDay: string | null
  tokens: number
  totalCost: number
  calls: number
  events: number
  cacheHitRatio: number
  passCount: number
  failCount: number
  unverifiableCount: number
  aiFastCalls: number
  aiDeepCalls: number
  repoCount: number
  sessionCount: number
}

export type BundleCohortSummary = {
  bundle_sha256: string
  days: number
  firstDay: string
  lastDay: string
  tokens: number
  totalCost: number
  calls: number
  events: number
  cacheHitRatio: number
  passCount: number
  failCount: number
  unverifiableCount: number
  passRate: number
  aiFastCalls: number
  aiDeepCalls: number
  repoCount: number
  sessionCount: number
}

export type BundleComparisonDelta = {
  baselineBundle: string
  candidateBundle: string
  tokensDelta: number
  costDelta: number
  callsDelta: number
  eventsDelta: number
  cacheHitRatioDelta: number
  passCountDelta: number
  failCountDelta: number
  unverifiableCountDelta: number
  passRateDelta: number
  aiFastCallsDelta: number
  aiDeepCallsDelta: number
  repoCountDelta: number
}

export type DailyTrendSummary = {
  days: number
  fromDay: string | null
  toDay: string | null
  bucketCount: number
  rolling7d: DailyRollingTotals
  cohorts: BundleCohortSummary[]
  comparisons: BundleComparisonDelta[]
}

export type DailySnapshotInput = {
  sessionId?: string
  repoRoot?: string
  day?: string
  ts?: number
  updatedAt?: number
  bundle_sha256?: string
  bundleSha256?: string
  totalTokensUsed?: number
  tokens?: number
  tokenBreakdown?: {
    inputUncached?: number
    inputCacheRead?: number
    inputCacheCreation?: number
    outputTokens?: number
    totalTokens?: number
    cacheHitPct?: number
  }
  totalCost?: number
  costUsd?: number
  costMicros?: number
  calls?: number
  toolCallsTotal?: number
  events?: number
  turnsTotal?: number
  cacheHitRatio?: number
  passCount?: number
  failCount?: number
  unverifiableCount?: number
  auditorChecks?: Array<{ status?: string }>
  agentState?: string
  aiFastCalls?: number
  aiDeepCalls?: number
  ai?: { reason?: string; error?: string } | null
}

let anonymousSampleSeq = 0

export function resolveDailyMetricsPath(cacheDir?: string): string {
  const dir = cacheDir && cacheDir.trim() ? cacheDir.trim() : DEFAULT_DAILY_CACHE_DIR
  if (dir.endsWith('.jsonl')) return dir
  return join(dir, DAILY_METRICS_FILENAME)
}

function nonNegNum(val: unknown): number {
  if (typeof val !== 'number' || !Number.isFinite(val) || val < 0) return 0
  return val
}

function round4(n: number): number {
  if (!Number.isFinite(n)) return 0
  return Math.round(n * 10_000) / 10_000
}

function round6(n: number): number {
  if (!Number.isFinite(n)) return 0
  return Math.round(n * 1_000_000) / 1_000_000
}

function toUtcDay(ms: number): string {
  const safe = Number.isFinite(ms) && ms > 0 ? ms : Date.now()
  return new Date(safe).toISOString().slice(0, 10)
}

function shiftUtcDay(day: string, deltaDays: number): string {
  const parsed = Date.parse(`${day}T00:00:00.000Z`)
  if (!Number.isFinite(parsed)) return day
  return new Date(parsed + deltaDays * 86_400_000).toISOString().slice(0, 10)
}

function estimateCostUsd(
  inputUncached: number,
  inputCacheRead: number,
  inputCacheCreation: number,
  outputTokens: number,
  totalTokens: number,
): number {
  const hasBreakdown = inputUncached + inputCacheRead + inputCacheCreation + outputTokens > 0
  if (hasBreakdown) {
    const usd =
      (inputUncached * 3.0 + inputCacheRead * 0.3 + inputCacheCreation * 3.75 + outputTokens * 15.0) / 1_000_000
    return round6(usd)
  }
  return round6((totalTokens * 3.0) / 1_000_000)
}

function computeCacheHitRatio(
  inputUncached: number,
  inputCacheRead: number,
  inputCacheCreation: number,
  fallbackRatio = 0,
): number {
  const inputSum = inputUncached + inputCacheRead + inputCacheCreation
  if (inputSum > 0) return round4(Math.min(1, Math.max(0, inputCacheRead / inputSum)))
  if (Number.isFinite(fallbackRatio) && fallbackRatio > 0) {
    return round4(fallbackRatio > 1 ? Math.min(1, fallbackRatio / 100) : fallbackRatio)
  }
  return 0
}

function extractContribution(snapshotLike: DailySnapshotInput): {
  day: string
  bundleSha256: string
  sessionKey: string
  contrib: DailySessionContribution
} {
  const ts = nonNegNum(snapshotLike.updatedAt) || nonNegNum(snapshotLike.ts) || Date.now()
  const day =
    typeof snapshotLike.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(snapshotLike.day)
      ? snapshotLike.day
      : toUtcDay(ts)

  const rawBundle =
    (typeof snapshotLike.bundle_sha256 === 'string' && snapshotLike.bundle_sha256.trim()) ||
    (typeof snapshotLike.bundleSha256 === 'string' && snapshotLike.bundleSha256.trim()) ||
    'unknown'

  const tb = snapshotLike.tokenBreakdown
  const inputUncached = nonNegNum(tb?.inputUncached)
  const inputCacheRead = nonNegNum(tb?.inputCacheRead)
  const inputCacheCreation = nonNegNum(tb?.inputCacheCreation)
  const outputTokens = nonNegNum(tb?.outputTokens)
  const tokens =
    nonNegNum(snapshotLike.tokens) ||
    nonNegNum(snapshotLike.totalTokensUsed) ||
    nonNegNum(tb?.totalTokens) ||
    inputUncached + inputCacheRead + inputCacheCreation + outputTokens

  const explicitCost =
    snapshotLike.totalCost !== undefined
      ? nonNegNum(snapshotLike.totalCost)
      : snapshotLike.costUsd !== undefined
        ? nonNegNum(snapshotLike.costUsd)
        : snapshotLike.costMicros !== undefined
          ? round6(nonNegNum(snapshotLike.costMicros) / 1_000_000)
          : null

  const totalCost =
    explicitCost !== null
      ? round6(explicitCost)
      : estimateCostUsd(inputUncached, inputCacheRead, inputCacheCreation, outputTokens, tokens)

  const calls = nonNegNum(snapshotLike.calls ?? snapshotLike.toolCallsTotal)
  const events =
    snapshotLike.events !== undefined
      ? nonNegNum(snapshotLike.events)
      : nonNegNum(snapshotLike.turnsTotal) + calls

  const fallbackRatio =
    snapshotLike.cacheHitRatio !== undefined
      ? nonNegNum(snapshotLike.cacheHitRatio)
      : tb?.cacheHitPct !== undefined
        ? nonNegNum(tb.cacheHitPct) / 100
        : 0
  const cacheHitRatio = computeCacheHitRatio(inputUncached, inputCacheRead, inputCacheCreation, fallbackRatio)

  const checks = Array.isArray(snapshotLike.auditorChecks) ? snapshotLike.auditorChecks : []
  const passCount =
    snapshotLike.passCount !== undefined
      ? nonNegNum(snapshotLike.passCount)
      : checks.filter(c => c?.status === 'pass').length
  const failCount =
    snapshotLike.failCount !== undefined
      ? nonNegNum(snapshotLike.failCount)
      : checks.filter(c => c?.status === 'fail').length
  const unverifiableCount =
    snapshotLike.unverifiableCount !== undefined
      ? nonNegNum(snapshotLike.unverifiableCount)
      : checks.length > 0
        ? checks.filter(c => c?.status === 'unverifiable').length
        : snapshotLike.agentState === 'unverifiable'
          ? 1
          : 0

  let aiFastCalls = snapshotLike.aiFastCalls !== undefined ? nonNegNum(snapshotLike.aiFastCalls) : 0
  let aiDeepCalls = snapshotLike.aiDeepCalls !== undefined ? nonNegNum(snapshotLike.aiDeepCalls) : 0
  if (snapshotLike.aiFastCalls === undefined && snapshotLike.aiDeepCalls === undefined && snapshotLike.ai) {
    if (snapshotLike.ai.reason === 'retro_deep') {
      aiDeepCalls = 1
    } else if (!snapshotLike.ai.error) {
      aiFastCalls = 1
    }
  }

  anonymousSampleSeq += 1
  const sessionKey =
    typeof snapshotLike.sessionId === 'string' && snapshotLike.sessionId.trim()
      ? snapshotLike.sessionId.trim()
      : `anon-${Math.round(ts)}-${anonymousSampleSeq}`

  const repoRoot =
    typeof snapshotLike.repoRoot === 'string' && snapshotLike.repoRoot.trim() ? snapshotLike.repoRoot.trim() : undefined

  return {
    day,
    bundleSha256: rawBundle,
    sessionKey,
    contrib: {
      repoRoot,
      tokens,
      inputUncached,
      inputCacheRead,
      inputCacheCreation,
      outputTokens,
      totalCost,
      calls,
      events,
      cacheHitRatio,
      passCount,
      failCount,
      unverifiableCount,
      aiFastCalls,
      aiDeepCalls,
      updatedAtMs: Math.round(ts),
    },
  }
}

function recomputeBucketFromSessions(day: string, bundleSha256: string, sessions: Record<string, DailySessionContribution>): DailyMetricsBucket {
  const entries = Object.values(sessions)
  let tokens = 0
  let inputUncached = 0
  let inputCacheRead = 0
  let inputCacheCreation = 0
  let outputTokens = 0
  let totalCost = 0
  let calls = 0
  let events = 0
  let passCount = 0
  let failCount = 0
  let unverifiableCount = 0
  let aiFastCalls = 0
  let aiDeepCalls = 0
  let latestMs = 0
  let weightedRatioSum = 0
  let weightedRatioWeight = 0
  const repoSet = new Set<string>()

  for (const s of entries) {
    tokens += s.tokens
    inputUncached += s.inputUncached
    inputCacheRead += s.inputCacheRead
    inputCacheCreation += s.inputCacheCreation
    outputTokens += s.outputTokens
    totalCost += s.totalCost
    calls += s.calls
    events += s.events
    passCount += s.passCount
    failCount += s.failCount
    unverifiableCount += s.unverifiableCount
    aiFastCalls += s.aiFastCalls
    aiDeepCalls += s.aiDeepCalls
    if (s.updatedAtMs > latestMs) latestMs = s.updatedAtMs
    if (s.repoRoot) repoSet.add(s.repoRoot)
    const w = s.tokens > 0 ? s.tokens : 1
    weightedRatioSum += s.cacheHitRatio * w
    weightedRatioWeight += w
  }

  const fallbackRatio = weightedRatioWeight > 0 ? weightedRatioSum / weightedRatioWeight : 0
  const cacheHitRatio = computeCacheHitRatio(inputUncached, inputCacheRead, inputCacheCreation, fallbackRatio)
  const repos = [...repoSet].sort()

  return {
    day,
    bundle_sha256: bundleSha256,
    tokens,
    inputUncached,
    inputCacheRead,
    inputCacheCreation,
    outputTokens,
    totalCost: round6(totalCost),
    calls,
    events,
    cacheHitRatio,
    passCount,
    failCount,
    unverifiableCount,
    aiFastCalls,
    aiDeepCalls,
    repoCount: repos.length,
    repos,
    sessionCount: entries.length,
    updatedAtIso: new Date(latestMs || Date.now()).toISOString(),
    sessions,
  }
}

function parseBucketRecord(raw: unknown): DailyMetricsBucket | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const obj = raw as Record<string, unknown>
  const day = typeof obj.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(obj.day) ? obj.day : ''
  if (!day) return null
  const bundleSha256 =
    typeof obj.bundle_sha256 === 'string' && obj.bundle_sha256.trim()
      ? obj.bundle_sha256.trim()
      : typeof obj.bundleSha256 === 'string' && obj.bundleSha256.trim()
        ? obj.bundleSha256.trim()
        : 'unknown'

  const sessions: Record<string, DailySessionContribution> = {}
  if (obj.sessions && typeof obj.sessions === 'object' && !Array.isArray(obj.sessions)) {
    for (const [k, v] of Object.entries(obj.sessions as Record<string, unknown>)) {
      if (!v || typeof v !== 'object' || Array.isArray(v)) continue
      const sv = v as Record<string, unknown>
      sessions[k] = {
        repoRoot: typeof sv.repoRoot === 'string' ? sv.repoRoot : undefined,
        tokens: nonNegNum(sv.tokens),
        inputUncached: nonNegNum(sv.inputUncached),
        inputCacheRead: nonNegNum(sv.inputCacheRead),
        inputCacheCreation: nonNegNum(sv.inputCacheCreation),
        outputTokens: nonNegNum(sv.outputTokens),
        totalCost: round6(nonNegNum(sv.totalCost)),
        calls: nonNegNum(sv.calls),
        events: nonNegNum(sv.events),
        cacheHitRatio: computeCacheHitRatio(
          nonNegNum(sv.inputUncached),
          nonNegNum(sv.inputCacheRead),
          nonNegNum(sv.inputCacheCreation),
          nonNegNum(sv.cacheHitRatio),
        ),
        passCount: nonNegNum(sv.passCount),
        failCount: nonNegNum(sv.failCount),
        unverifiableCount: nonNegNum(sv.unverifiableCount),
        aiFastCalls: nonNegNum(sv.aiFastCalls),
        aiDeepCalls: nonNegNum(sv.aiDeepCalls),
        updatedAtMs: nonNegNum(sv.updatedAtMs) || Date.parse(typeof obj.updatedAtIso === 'string' ? obj.updatedAtIso : '') || Date.now(),
      }
    }
    return recomputeBucketFromSessions(day, bundleSha256, sessions)
  }

  // Fallback for hand-crafted or legacy bucket/sample lines without `sessions`
  const repos = Array.isArray(obj.repos) ? obj.repos.filter((r): r is string => typeof r === 'string' && r.trim().length > 0) : []
  const tokens = nonNegNum(obj.tokens)
  const inputUncached = nonNegNum(obj.inputUncached)
  const inputCacheRead = nonNegNum(obj.inputCacheRead)
  const inputCacheCreation = nonNegNum(obj.inputCacheCreation)
  const outputTokens = nonNegNum(obj.outputTokens)
  const cacheHitRatio = computeCacheHitRatio(inputUncached, inputCacheRead, inputCacheCreation, nonNegNum(obj.cacheHitRatio))
  const updatedAtIso =
    typeof obj.updatedAtIso === 'string' && !Number.isNaN(Date.parse(obj.updatedAtIso))
      ? obj.updatedAtIso
      : `${day}T00:00:00.000Z`

  return {
    day,
    bundle_sha256: bundleSha256,
    tokens,
    inputUncached,
    inputCacheRead,
    inputCacheCreation,
    outputTokens,
    totalCost: round6(nonNegNum(obj.totalCost)),
    calls: nonNegNum(obj.calls),
    events: nonNegNum(obj.events),
    cacheHitRatio,
    passCount: nonNegNum(obj.passCount),
    failCount: nonNegNum(obj.failCount),
    unverifiableCount: nonNegNum(obj.unverifiableCount),
    aiFastCalls: nonNegNum(obj.aiFastCalls),
    aiDeepCalls: nonNegNum(obj.aiDeepCalls),
    repoCount: Math.max(repos.length, nonNegNum(obj.repoCount)),
    repos,
    sessionCount: Math.max(1, nonNegNum(obj.sessionCount)),
    updatedAtIso,
  }
}

function mergeTwoBuckets(existing: DailyMetricsBucket, incoming: DailyMetricsBucket): DailyMetricsBucket {
  if (existing.sessions || incoming.sessions) {
    const mergedSessions: Record<string, DailySessionContribution> = {
      ...(existing.sessions ?? {}),
      ...(incoming.sessions ?? {}),
    }
    if (!existing.sessions) {
      mergedSessions['__legacy_existing__'] = {
        repoRoot: existing.repos[0],
        tokens: existing.tokens,
        inputUncached: existing.inputUncached,
        inputCacheRead: existing.inputCacheRead,
        inputCacheCreation: existing.inputCacheCreation,
        outputTokens: existing.outputTokens,
        totalCost: existing.totalCost,
        calls: existing.calls,
        events: existing.events,
        cacheHitRatio: existing.cacheHitRatio,
        passCount: existing.passCount,
        failCount: existing.failCount,
        unverifiableCount: existing.unverifiableCount,
        aiFastCalls: existing.aiFastCalls,
        aiDeepCalls: existing.aiDeepCalls,
        updatedAtMs: Date.parse(existing.updatedAtIso) || Date.now(),
      }
    }
    if (!incoming.sessions) {
      mergedSessions['__legacy_incoming__'] = {
        repoRoot: incoming.repos[0],
        tokens: incoming.tokens,
        inputUncached: incoming.inputUncached,
        inputCacheRead: incoming.inputCacheRead,
        inputCacheCreation: incoming.inputCacheCreation,
        outputTokens: incoming.outputTokens,
        totalCost: incoming.totalCost,
        calls: incoming.calls,
        events: incoming.events,
        cacheHitRatio: incoming.cacheHitRatio,
        passCount: incoming.passCount,
        failCount: incoming.failCount,
        unverifiableCount: incoming.unverifiableCount,
        aiFastCalls: incoming.aiFastCalls,
        aiDeepCalls: incoming.aiDeepCalls,
        updatedAtMs: Date.parse(incoming.updatedAtIso) || Date.now(),
      }
    }
    return recomputeBucketFromSessions(existing.day, existing.bundle_sha256, mergedSessions)
  }

  const repoSet = new Set<string>([...existing.repos, ...incoming.repos])
  const repos = [...repoSet].sort()
  const inputUncached = existing.inputUncached + incoming.inputUncached
  const inputCacheRead = existing.inputCacheRead + incoming.inputCacheRead
  const inputCacheCreation = existing.inputCacheCreation + incoming.inputCacheCreation
  const totalTokens = existing.tokens + incoming.tokens
  const weightedFallback =
    totalTokens > 0
      ? (existing.cacheHitRatio * existing.tokens + incoming.cacheHitRatio * incoming.tokens) / totalTokens
      : (existing.cacheHitRatio + incoming.cacheHitRatio) / 2

  return {
    day: existing.day,
    bundle_sha256: existing.bundle_sha256,
    tokens: totalTokens,
    inputUncached,
    inputCacheRead,
    inputCacheCreation,
    outputTokens: existing.outputTokens + incoming.outputTokens,
    totalCost: round6(existing.totalCost + incoming.totalCost),
    calls: existing.calls + incoming.calls,
    events: existing.events + incoming.events,
    cacheHitRatio: computeCacheHitRatio(inputUncached, inputCacheRead, inputCacheCreation, weightedFallback),
    passCount: existing.passCount + incoming.passCount,
    failCount: existing.failCount + incoming.failCount,
    unverifiableCount: existing.unverifiableCount + incoming.unverifiableCount,
    aiFastCalls: existing.aiFastCalls + incoming.aiFastCalls,
    aiDeepCalls: existing.aiDeepCalls + incoming.aiDeepCalls,
    repoCount: Math.max(repos.length, existing.repoCount, incoming.repoCount),
    repos,
    sessionCount: existing.sessionCount + incoming.sessionCount,
    updatedAtIso: existing.updatedAtIso >= incoming.updatedAtIso ? existing.updatedAtIso : incoming.updatedAtIso,
  }
}

function readAllBuckets(filePath: string): Map<string, DailyMetricsBucket> {
  const map = new Map<string, DailyMetricsBucket>()
  if (!existsSync(filePath)) return map
  let content = ''
  try {
    content = readFileSync(filePath, 'utf8')
  } catch {
    return map
  }
  for (const line of content.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      const parsed: unknown = JSON.parse(trimmed)
      const bucket = parseBucketRecord(parsed)
      if (!bucket) continue
      const key = `${bucket.day}\0${bucket.bundle_sha256}`
      const prev = map.get(key)
      map.set(key, prev ? mergeTwoBuckets(prev, bucket) : bucket)
    } catch {
      // ignore malformed JSONL line without crashing
    }
  }
  return map
}

function writeBucketsAtomically(filePath: string, buckets: DailyMetricsBucket[]): void {
  const dir = dirname(filePath)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const sorted = [...buckets].sort((a, b) => a.day.localeCompare(b.day) || a.bundle_sha256.localeCompare(b.bundle_sha256))
  const content = sorted.map(b => JSON.stringify(b)).join('\n') + (sorted.length > 0 ? '\n' : '')
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(tmpPath, content, { encoding: 'utf8', mode: 0o600 })
  try {
    chmodSync(tmpPath, 0o600)
  } catch {
    // ignore if filesystem does not support chmod
  }
  renameSync(tmpPath, filePath)
}

export function appendDailyMetricsSample(cacheDir: string, snapshotLike: DailySnapshotInput): DailyMetricsBucket {
  const filePath = resolveDailyMetricsPath(cacheDir)
  const { day, bundleSha256, sessionKey, contrib } = extractContribution(snapshotLike)
  const bucketsMap = readAllBuckets(filePath)
  const key = `${day}\0${bundleSha256}`
  const existing = bucketsMap.get(key)

  let nextBucket: DailyMetricsBucket
  if (existing) {
    const sessions: Record<string, DailySessionContribution> = {
      ...(existing.sessions ?? {}),
      [sessionKey]: contrib,
    }
    if (!existing.sessions) {
      sessions['__legacy__'] = {
        repoRoot: existing.repos[0],
        tokens: existing.tokens,
        inputUncached: existing.inputUncached,
        inputCacheRead: existing.inputCacheRead,
        inputCacheCreation: existing.inputCacheCreation,
        outputTokens: existing.outputTokens,
        totalCost: existing.totalCost,
        calls: existing.calls,
        events: existing.events,
        cacheHitRatio: existing.cacheHitRatio,
        passCount: existing.passCount,
        failCount: existing.failCount,
        unverifiableCount: existing.unverifiableCount,
        aiFastCalls: existing.aiFastCalls,
        aiDeepCalls: existing.aiDeepCalls,
        updatedAtMs: Date.parse(existing.updatedAtIso) || Date.now(),
      }
    }
    nextBucket = recomputeBucketFromSessions(day, bundleSha256, sessions)
  } else {
    nextBucket = recomputeBucketFromSessions(day, bundleSha256, { [sessionKey]: contrib })
  }

  bucketsMap.set(key, nextBucket)
  writeBucketsAtomically(filePath, [...bucketsMap.values()])
  return nextBucket
}

export function loadDailyMetrics(cacheDir: string, days = 7): DailyMetricsBucket[] {
  const filePath = resolveDailyMetricsPath(cacheDir)
  const all = [...readAllBuckets(filePath).values()].sort(
    (a, b) => a.day.localeCompare(b.day) || a.bundle_sha256.localeCompare(b.bundle_sha256),
  )
  if (!Number.isFinite(days) || days <= 0) return all
  const windowDays = Math.max(1, Math.floor(days))
  const today = toUtcDay(Date.now())
  const cutoff = shiftUtcDay(today, -(windowDays - 1))
  return all.filter(b => b.day >= cutoff)
}

function aggregateBucketSubset(subset: DailyMetricsBucket[]): {
  days: number
  fromDay: string | null
  toDay: string | null
  tokens: number
  totalCost: number
  calls: number
  events: number
  cacheHitRatio: number
  passCount: number
  failCount: number
  unverifiableCount: number
  aiFastCalls: number
  aiDeepCalls: number
  repoCount: number
  sessionCount: number
} {
  if (subset.length === 0) {
    return {
      days: 0,
      fromDay: null,
      toDay: null,
      tokens: 0,
      totalCost: 0,
      calls: 0,
      events: 0,
      cacheHitRatio: 0,
      passCount: 0,
      failCount: 0,
      unverifiableCount: 0,
      aiFastCalls: 0,
      aiDeepCalls: 0,
      repoCount: 0,
      sessionCount: 0,
    }
  }

  const daySet = new Set<string>()
  const repoSet = new Set<string>()
  let tokens = 0
  let inputUncached = 0
  let inputCacheRead = 0
  let inputCacheCreation = 0
  let totalCost = 0
  let calls = 0
  let events = 0
  let passCount = 0
  let failCount = 0
  let unverifiableCount = 0
  let aiFastCalls = 0
  let aiDeepCalls = 0
  let sessionCount = 0
  let maxRepoCountFallback = 0
  let weightedRatioSum = 0
  let weightedRatioWeight = 0

  for (const b of subset) {
    daySet.add(b.day)
    for (const r of b.repos) repoSet.add(r)
    maxRepoCountFallback = Math.max(maxRepoCountFallback, b.repoCount)
    tokens += b.tokens
    inputUncached += b.inputUncached
    inputCacheRead += b.inputCacheRead
    inputCacheCreation += b.inputCacheCreation
    totalCost += b.totalCost
    calls += b.calls
    events += b.events
    passCount += b.passCount
    failCount += b.failCount
    unverifiableCount += b.unverifiableCount
    aiFastCalls += b.aiFastCalls
    aiDeepCalls += b.aiDeepCalls
    sessionCount += b.sessionCount
    const w = b.tokens > 0 ? b.tokens : 1
    weightedRatioSum += b.cacheHitRatio * w
    weightedRatioWeight += w
  }

  const sortedDays = [...daySet].sort()
  const fallbackRatio = weightedRatioWeight > 0 ? weightedRatioSum / weightedRatioWeight : 0

  return {
    days: sortedDays.length,
    fromDay: sortedDays[0] ?? null,
    toDay: sortedDays[sortedDays.length - 1] ?? null,
    tokens,
    totalCost: round6(totalCost),
    calls,
    events,
    cacheHitRatio: computeCacheHitRatio(inputUncached, inputCacheRead, inputCacheCreation, fallbackRatio),
    passCount,
    failCount,
    unverifiableCount,
    aiFastCalls,
    aiDeepCalls,
    repoCount: repoSet.size > 0 ? repoSet.size : maxRepoCountFallback,
    sessionCount,
  }
}

export function summarizeDailyMetrics(buckets: DailyMetricsBucket[]): DailyTrendSummary {
  const valid = buckets.filter(b => Boolean(b && typeof b.day === 'string' && b.day.length > 0))
  const overall = aggregateBucketSubset(valid)

  const latestDay = overall.toDay
  const rollingCutoff = latestDay ? shiftUtcDay(latestDay, -6) : ''
  const rollingBuckets = latestDay ? valid.filter(b => b.day >= rollingCutoff && b.day <= latestDay) : []
  const rolling7d = aggregateBucketSubset(rollingBuckets)

  const byBundle = new Map<string, DailyMetricsBucket[]>()
  for (const b of valid) {
    const key = b.bundle_sha256 || 'unknown'
    const list = byBundle.get(key) ?? []
    list.push(b)
    byBundle.set(key, list)
  }

  const cohorts: BundleCohortSummary[] = []
  for (const [bundleSha, list] of byBundle.entries()) {
    const agg = aggregateBucketSubset(list)
    const gateTotal = agg.passCount + agg.failCount + agg.unverifiableCount
    cohorts.push({
      bundle_sha256: bundleSha,
      days: agg.days,
      firstDay: agg.fromDay ?? '',
      lastDay: agg.toDay ?? '',
      tokens: agg.tokens,
      totalCost: agg.totalCost,
      calls: agg.calls,
      events: agg.events,
      cacheHitRatio: agg.cacheHitRatio,
      passCount: agg.passCount,
      failCount: agg.failCount,
      unverifiableCount: agg.unverifiableCount,
      passRate: gateTotal > 0 ? round4(agg.passCount / gateTotal) : 0,
      aiFastCalls: agg.aiFastCalls,
      aiDeepCalls: agg.aiDeepCalls,
      repoCount: agg.repoCount,
      sessionCount: agg.sessionCount,
    })
  }

  // Chronological order (oldest cohort first) for baseline -> candidate comparisons
  const chronological = [...cohorts].sort(
    (a, b) => a.firstDay.localeCompare(b.firstDay) || a.lastDay.localeCompare(b.lastDay) || a.bundle_sha256.localeCompare(b.bundle_sha256),
  )
  const comparisons: BundleComparisonDelta[] = []
  if (chronological.length >= 2) {
    for (let i = 1; i < chronological.length; i++) {
      const base = chronological[i - 1]
      const cand = chronological[i]
      comparisons.push({
        baselineBundle: base.bundle_sha256,
        candidateBundle: cand.bundle_sha256,
        tokensDelta: cand.tokens - base.tokens,
        costDelta: round6(cand.totalCost - base.totalCost),
        callsDelta: cand.calls - base.calls,
        eventsDelta: cand.events - base.events,
        cacheHitRatioDelta: round4(cand.cacheHitRatio - base.cacheHitRatio),
        passCountDelta: cand.passCount - base.passCount,
        failCountDelta: cand.failCount - base.failCount,
        unverifiableCountDelta: cand.unverifiableCount - base.unverifiableCount,
        passRateDelta: round4(cand.passRate - base.passRate),
        aiFastCallsDelta: cand.aiFastCalls - base.aiFastCalls,
        aiDeepCallsDelta: cand.aiDeepCalls - base.aiDeepCalls,
        repoCountDelta: cand.repoCount - base.repoCount,
      })
    }
  }

  // Return cohorts newest-first for UI/digest consumption
  cohorts.sort((a, b) => b.lastDay.localeCompare(a.lastDay) || b.tokens - a.tokens || a.bundle_sha256.localeCompare(b.bundle_sha256))

  return {
    days: overall.days,
    fromDay: overall.fromDay,
    toDay: overall.toDay,
    bucketCount: valid.length,
    rolling7d,
    cohorts,
    comparisons,
  }
}
