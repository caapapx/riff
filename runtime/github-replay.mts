import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import {
  assertChoice,
  isHardRedline,
  normalizeAsOfCursor,
  normalizeParetoMetrics,
  normalizeRepoProfile,
  validateRetroRecord,
  BASELINE_RUNNABILITY,
  BLAST_RADII,
  CHANGE_KINDS,
  CI_FAILURE_CLASSES,
  CONCURRENCY_CONTEXTS,
  DELIVERY_ACTIONS,
  ENVIRONMENT_ROLES,
  EXECUTION_MODES,
  HARD_REDLINES,
  LIFECYCLE_STAGES,
  OUTCOME_SOURCES,
  PROXY_LABELS,
  REVERSIBILITY_LEVELS,
  SOAK_STATUSES,
  VERIFIABILITY_LEVELS,
  type AsOfCursor,
  type BaselineRunnability,
  type BlastRadius,
  type ChangeKind,
  type CiFailureClass,
  type ConcurrencyContext,
  type DeliveryAction,
  type EnvironmentRole,
  type HardRedline,
  type OutcomeSource,
  type ParetoMetrics,
  type ProxyLabel,
  type RepoProfile,
  type RetroRecord,
  type ReversibilityLevel,
  type SoakStatus,
  type VerifiabilityLevel,
} from './dimensions.mts'

export const DEFAULT_SOAK_WINDOW_DAYS = 14
const MS_PER_DAY = 86_400_000
const GIT_SHA_RE = /^[0-9a-f]{7,40}$/i

export type ReplayCommitEvent = {
  sha: string
  timestamp: string
  subject: string
  author?: string
  paths?: string[]
}

export type ReplayCommentEvent = {
  id: string
  timestamp: string
  author?: string
  body: string
  path?: string
  line?: number
}

export type ReplayIssueReply = {
  id: string
  timestamp: string
  author?: string
  body: string
}

export type ReplayRevertRef = {
  sha: string
  timestamp: string
  target_sha?: string
  subject?: string
}

export type ReplayPostMergeFixRef = {
  sha: string
  timestamp: string
  fixes_sha?: string
  subject?: string
  paths?: string[]
}

export type RawCorpusItem = {
  id: string
  repo: string
  pr_number?: number
  title?: string
  body?: string
  created_at?: string
  merged_at?: string | null
  closed_at?: string | null
  base_sha?: string
  head_sha?: string
  as_of?: AsOfCursor
  repo_profile?: RepoProfile
  changed_paths?: string[]
  commits?: ReplayCommitEvent[]
  review_comments?: ReplayCommentEvent[]
  issue_replies?: ReplayIssueReply[]
  revert_commits?: ReplayRevertRef[]
  post_merge_fixes?: ReplayPostMergeFixRef[]
}

export type ReplaySnapshot = {
  schema: 'rsi-github-replay-snapshot/v1'
  id: string
  repo: string
  pr_number: number | null
  title: string
  body: string
  created_at: string | null
  merged_at: string | null
  closed_at: string | null
  as_of: AsOfCursor
  changed_paths: string[]
  commits: ReplayCommitEvent[]
  review_comments: ReplayCommentEvent[]
  issue_replies: ReplayIssueReply[]
  revert_commits: ReplayRevertRef[]
  post_merge_fixes: ReplayPostMergeFixRef[]
  snapshot_sha256: string
}

export type HistoricalOutcomeInput = {
  reference_ts: string
  merged: boolean
  closed?: boolean
  review_requested_changes?: boolean
  ci_failed_then_fixed?: boolean
  revert_events?: ReplayRevertRef[]
  post_merge_fix_events?: ReplayPostMergeFixRef[]
  soak_window_days?: number
  observation_end_ts?: string
}

export type HistoricalOutcomeClassification = {
  proxy_label: ProxyLabel
  soak_status: SoakStatus
  outcome_source: OutcomeSource
  soak_window_days: number
  reference_ts: string
  observation_end_ts: string
  soak_elapsed_days: number
}

export type ReplaySample = {
  id: string
  repo: string
  recorded_at: string
  as_of: AsOfCursor
  snapshot: ReplaySnapshot
  outcome_source: OutcomeSource
  proxy_label: ProxyLabel
  soak_status: SoakStatus
  soak_window_days: number
  baseline_runnable: BaselineRunnability
  change_kind: ChangeKind
  reversibility: ReversibilityLevel
  blast_radius: BlastRadius
  verifiability: VerifiabilityLevel
  concurrency_context: ConcurrencyContext
  repo_profile: RepoProfile
  ci_failure_class?: CiFailureClass
  notes?: string
}

export type DatasetBalanceOptions = {
  min_non_clean_ratio?: number
  throw_on_failure?: boolean
}

export type DatasetBalanceReport = {
  ok: boolean
  total: number
  merged_clean_count: number
  non_clean_count: number
  merged_clean_ratio: number
  survivorship_bias_detected: boolean
  label_counts: Record<ProxyLabel, number>
  soak_counts: Record<SoakStatus, number>
  runnability_counts: Record<BaselineRunnability, number>
  warnings: string[]
  errors: string[]
}

export type SplitBenchmarkOptions = {
  cutoffIso: string
  holdoutRepos: readonly string[]
}

export type BenchmarkSplits = {
  cutoff_iso: string
  holdout_repos: string[]
  train: ReplaySample[]
  temporal_test: ReplaySample[]
  cross_repo_holdout: ReplaySample[]
  counts: {
    total: number
    train: number
    temporal_test: number
    cross_repo_holdout: number
  }
  zero_overlap_verified: true
}

export type PolicyRunResult = {
  sample_id: string
  policy_name: string
  baseline_runnable: BaselineRunnability
  proxy_label: ProxyLabel
  known_defects?: number
  review_false_negatives?: number
  metrics: ParetoMetrics
  notes?: string
}

export type PolicyAggregateMetrics = {
  policy_name: string
  sample_count: number
  defect_recall: number
  false_positive_rate: number
  false_positives_per_run: number
  first_pass_rate: number
  scope_cleanliness_rate: number
  avg_token_cost: number
  avg_wall_ms: number
  avg_human_interrupts: number
  total_review_true_positives: number
  total_review_false_positives: number
  total_review_false_negatives: number
  total_hard_redline_violations: number
}

export type StratumSummary = {
  stratum: BaselineRunnability
  sample_count: number
  execution_claim_ceiling: 'L3_plus_executed' | 'L0_static_only'
  execution_pass_rate: number | null
  static_review_pass_rate: number | null
  aggregate: PolicyAggregateMetrics | null
}

export type StratifiedPolicySummary = {
  policy_name: string
  total_samples: number
  blended_static_into_l3: false
  l3_execution_summary: {
    eligible_strata: readonly BaselineRunnability[]
    sample_count: number
    execution_pass_rate: number | null
    excluded_static_only_count: number
  }
  by_stratum: Record<BaselineRunnability, StratumSummary>
}

export type ParetoMetricDeltas = {
  defect_recall: number
  false_positive_rate: number
  first_pass_rate: number
  scope_cleanliness_rate: number
  avg_token_cost: number
  avg_wall_ms: number
  avg_human_interrupts: number
  hard_redline_violations: number
}

export type ParetoVerdict =
  | 'vetoed_hard_redline'
  | 'candidate_dominates'
  | 'baseline_dominates'
  | 'pareto_tradeoff'
  | 'tie'

export type PolicyPairEvaluation = {
  sample_count: number
  baseline: PolicyAggregateMetrics
  candidate: PolicyAggregateMetrics
  baseline_stratified: StratifiedPolicySummary
  candidate_stratified: StratifiedPolicySummary
  deltas: ParetoMetricDeltas
  vetoed: boolean
  veto_reasons: string[]
  verdict: ParetoVerdict
  candidate_strictly_better_on: string[]
  candidate_strictly_worse_on: string[]
}

export type ExtractLocalGitOptions = {
  repoName?: string
  maxCount?: number
  soakWindowDays?: number
  repoProfile?: RepoProfile
  observationEndTs?: string
  baselineRunnability?: BaselineRunnability
  reversibility?: ReversibilityLevel
  verifiability?: VerifiabilityLevel
  concurrencyContext?: ConcurrencyContext
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseIsoTimestampMs(raw: string, context: string): { iso: string; ms: number } {
  const trimmed = raw.trim()
  const ms = Date.parse(trimmed)
  if (!trimmed || Number.isNaN(ms)) {
    throw new Error(`Invalid ISO-8601 timestamp for ${context}: ${String(raw)}`)
  }
  return { iso: new Date(ms).toISOString(), ms }
}

function sortKeysCanonical(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortKeysCanonical)
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    )
    for (const [key, val] of entries) {
      if (val !== undefined) {
        out[key] = sortKeysCanonical(val)
      }
    }
    return out
  }
  return value
}

export function canonicalJsonStringify(value: unknown): string {
  return JSON.stringify(sortKeysCanonical(value))
}

export function computeSnapshotSha256(
  snapshotBody: Omit<ReplaySnapshot, 'snapshot_sha256'>,
): string {
  const payload = canonicalJsonStringify(snapshotBody)
  return createHash('sha256').update(payload).digest('hex')
}

function filterPreCutoff<T extends { timestamp: string }>(
  items: readonly T[] | undefined,
  cutoffMs: number,
  fieldName: string,
  tieBreaker: (item: T) => string,
  normalizeItem: (item: T, normalizedTs: string) => T,
): T[] {
  if (!items || items.length === 0) return []
  const kept: T[] = []
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]
    const parsed = parseIsoTimestampMs(item.timestamp, `${fieldName}[${i}].timestamp`)
    if (parsed.ms <= cutoffMs) {
      kept.push(normalizeItem(item, parsed.iso))
    }
  }
  kept.sort((a, b) => {
    if (a.timestamp !== b.timestamp) return a.timestamp < b.timestamp ? -1 : 1
    const ka = tieBreaker(a)
    const kb = tieBreaker(b)
    return ka < kb ? -1 : ka > kb ? 1 : 0
  })
  return kept
}

export function buildReplaySnapshot(
  item: RawCorpusItem,
  asOfOverride?: AsOfCursor,
): ReplaySnapshot {
  if (!item.id || !item.id.trim()) {
    throw new Error('Invalid RawCorpusItem: id is required')
  }
  if (!item.repo || !item.repo.trim()) {
    throw new Error('Invalid RawCorpusItem: repo is required')
  }
  const asOfSource =
    asOfOverride ??
    item.as_of ?? {
      base_sha: item.base_sha,
      head_sha: item.head_sha,
      cutoff_ts: item.created_at,
    }
  const asOf = normalizeAsOfCursor(asOfSource)
  const cutoffMs = Date.parse(asOf.cutoff_ts)

  let createdAt: string | null = null
  if (item.created_at !== undefined) {
    const parsed = parseIsoTimestampMs(item.created_at, 'created_at')
    if (parsed.ms <= cutoffMs) {
      createdAt = parsed.iso
    }
  }

  let mergedAt: string | null = null
  if (typeof item.merged_at === 'string' && item.merged_at.trim()) {
    const parsed = parseIsoTimestampMs(item.merged_at, 'merged_at')
    if (parsed.ms <= cutoffMs) {
      mergedAt = parsed.iso
    }
  }

  let closedAt: string | null = null
  if (typeof item.closed_at === 'string' && item.closed_at.trim()) {
    const parsed = parseIsoTimestampMs(item.closed_at, 'closed_at')
    if (parsed.ms <= cutoffMs) {
      closedAt = parsed.iso
    }
  }

  const commits = filterPreCutoff(
    item.commits,
    cutoffMs,
    'commits',
    c => c.sha,
    (c, iso) => ({
      sha: c.sha.trim().toLowerCase(),
      timestamp: iso,
      subject: c.subject,
      ...(c.author !== undefined ? { author: c.author } : {}),
      ...(c.paths !== undefined ? { paths: [...c.paths].sort() } : {}),
    }),
  )

  const reviewComments = filterPreCutoff(
    item.review_comments,
    cutoffMs,
    'review_comments',
    c => c.id,
    (c, iso) => ({
      id: c.id,
      timestamp: iso,
      body: c.body,
      ...(c.author !== undefined ? { author: c.author } : {}),
      ...(c.path !== undefined ? { path: c.path } : {}),
      ...(c.line !== undefined ? { line: c.line } : {}),
    }),
  )

  const issueReplies = filterPreCutoff(
    item.issue_replies,
    cutoffMs,
    'issue_replies',
    r => r.id,
    (r, iso) => ({
      id: r.id,
      timestamp: iso,
      body: r.body,
      ...(r.author !== undefined ? { author: r.author } : {}),
    }),
  )

  const revertCommits = filterPreCutoff(
    item.revert_commits,
    cutoffMs,
    'revert_commits',
    r => r.sha,
    (r, iso) => ({
      sha: r.sha.trim().toLowerCase(),
      timestamp: iso,
      ...(r.target_sha !== undefined ? { target_sha: r.target_sha.trim().toLowerCase() } : {}),
      ...(r.subject !== undefined ? { subject: r.subject } : {}),
    }),
  )

  const postMergeFixes = filterPreCutoff(
    item.post_merge_fixes,
    cutoffMs,
    'post_merge_fixes',
    f => f.sha,
    (f, iso) => ({
      sha: f.sha.trim().toLowerCase(),
      timestamp: iso,
      ...(f.fixes_sha !== undefined ? { fixes_sha: f.fixes_sha.trim().toLowerCase() } : {}),
      ...(f.subject !== undefined ? { subject: f.subject } : {}),
      ...(f.paths !== undefined ? { paths: [...f.paths].sort() } : {}),
    }),
  )

  const changedPaths = item.changed_paths
    ? Array.from(new Set(item.changed_paths.map(p => p.trim()).filter(Boolean))).sort()
    : []

  const bodyWithoutHash: Omit<ReplaySnapshot, 'snapshot_sha256'> = {
    schema: 'rsi-github-replay-snapshot/v1',
    id: item.id.trim(),
    repo: item.repo.trim(),
    pr_number: item.pr_number ?? null,
    title: item.title ?? '',
    body: item.body ?? '',
    created_at: createdAt,
    merged_at: mergedAt,
    closed_at: closedAt,
    as_of: asOf,
    changed_paths: changedPaths,
    commits,
    review_comments: reviewComments,
    issue_replies: issueReplies,
    revert_commits: revertCommits,
    post_merge_fixes: postMergeFixes,
  }

  return {
    ...bodyWithoutHash,
    snapshot_sha256: computeSnapshotSha256(bodyWithoutHash),
  }
}

export function assertNoFutureLeak(snapshot: ReplaySnapshot): void {
  const asOf = normalizeAsOfCursor(snapshot.as_of)
  const cutoffMs = Date.parse(asOf.cutoff_ts)

  const checkTs = (raw: string | null | undefined, label: string): void => {
    if (raw === null || raw === undefined) return
    const parsed = parseIsoTimestampMs(raw, label)
    if (parsed.ms > cutoffMs) {
      throw new Error(
        `Future leak detected in ${label}: ${parsed.iso} > cutoff_ts ${asOf.cutoff_ts}`,
      )
    }
  }

  checkTs(snapshot.created_at, 'created_at')
  checkTs(snapshot.merged_at, 'merged_at')
  checkTs(snapshot.closed_at, 'closed_at')

  snapshot.commits.forEach((c, idx) => {
    checkTs(c.timestamp, `commits[${idx}] (${c.sha})`)
  })
  snapshot.review_comments.forEach((c, idx) => {
    checkTs(c.timestamp, `review_comments[${idx}] (${c.id})`)
  })
  snapshot.issue_replies.forEach((r, idx) => {
    checkTs(r.timestamp, `issue_replies[${idx}] (${r.id})`)
  })
  snapshot.revert_commits.forEach((r, idx) => {
    checkTs(r.timestamp, `revert_commits[${idx}] (${r.sha})`)
  })
  snapshot.post_merge_fixes.forEach((f, idx) => {
    checkTs(f.timestamp, `post_merge_fixes[${idx}] (${f.sha})`)
  })
}

export function classifyHistoricalOutcome(
  input: HistoricalOutcomeInput,
): HistoricalOutcomeClassification {
  const soakWindowDays = input.soak_window_days ?? DEFAULT_SOAK_WINDOW_DAYS
  if (!Number.isFinite(soakWindowDays) || soakWindowDays <= 0) {
    throw new Error(`Invalid soak_window_days: expected positive number, got ${soakWindowDays}`)
  }

  const refParsed = parseIsoTimestampMs(input.reference_ts, 'reference_ts')
  const obsParsed = input.observation_end_ts
    ? parseIsoTimestampMs(input.observation_end_ts, 'observation_end_ts')
    : { iso: new Date().toISOString(), ms: Date.now() }

  const soakWindowMs = soakWindowDays * MS_PER_DAY
  const soakDeadlineMs = Math.min(obsParsed.ms, refParsed.ms + soakWindowMs)
  const soakElapsedDays = Math.max(0, (obsParsed.ms - refParsed.ms) / MS_PER_DAY)

  const hasRevertInSoak = (input.revert_events ?? []).some(ev => {
    const evMs = parseIsoTimestampMs(ev.timestamp, 'revert_events[].timestamp').ms
    return evMs >= refParsed.ms && evMs <= soakDeadlineMs
  })

  const hasPostMergeFixInSoak = (input.post_merge_fix_events ?? []).some(ev => {
    const evMs = parseIsoTimestampMs(ev.timestamp, 'post_merge_fix_events[].timestamp').ms
    return evMs >= refParsed.ms && evMs <= soakDeadlineMs
  })

  let proxyLabel: ProxyLabel
  let soakStatus: SoakStatus

  if (!input.merged) {
    if (input.closed) {
      proxyLabel = 'closed_without_merge'
      soakStatus = 'regressed'
    } else if (input.review_requested_changes) {
      proxyLabel = 'review_requested_changes'
      soakStatus = 'provisional'
    } else if (input.ci_failed_then_fixed) {
      proxyLabel = 'ci_failed_then_fixed'
      soakStatus = 'provisional'
    } else {
      proxyLabel = 'closed_without_merge'
      soakStatus = 'provisional'
    }
  } else if (hasRevertInSoak) {
    proxyLabel = 'reverted'
    soakStatus = 'regressed'
  } else if (hasPostMergeFixInSoak) {
    proxyLabel = 'post_merge_fix'
    soakStatus = 'regressed'
  } else {
    if (input.review_requested_changes) {
      proxyLabel = 'review_requested_changes'
    } else if (input.ci_failed_then_fixed) {
      proxyLabel = 'ci_failed_then_fixed'
    } else {
      proxyLabel = 'merged_clean'
    }
    soakStatus = obsParsed.ms - refParsed.ms >= soakWindowMs ? 'confirmed_clean' : 'provisional'
  }

  return {
    proxy_label: assertChoice(proxyLabel, PROXY_LABELS, 'proxy_label'),
    soak_status: assertChoice(soakStatus, SOAK_STATUSES, 'soak_status'),
    outcome_source: assertChoice('git_history_proxy', OUTCOME_SOURCES, 'outcome_source'),
    soak_window_days: soakWindowDays,
    reference_ts: refParsed.iso,
    observation_end_ts: obsParsed.iso,
    soak_elapsed_days: Number(soakElapsedDays.toFixed(4)),
  }
}

export function validateDatasetBalance(
  samples: readonly Pick<ReplaySample, 'proxy_label' | 'soak_status' | 'baseline_runnable'>[],
  options: DatasetBalanceOptions = {},
): DatasetBalanceReport {
  const minNonCleanRatio = options.min_non_clean_ratio ?? 0.1
  const labelCounts = Object.fromEntries(PROXY_LABELS.map(l => [l, 0])) as Record<
    ProxyLabel,
    number
  >
  const soakCounts = Object.fromEntries(SOAK_STATUSES.map(s => [s, 0])) as Record<
    SoakStatus,
    number
  >
  const runnabilityCounts = Object.fromEntries(
    BASELINE_RUNNABILITY.map(r => [r, 0]),
  ) as Record<BaselineRunnability, number>

  for (const sample of samples) {
    const label = assertChoice(sample.proxy_label, PROXY_LABELS, 'proxy_label')
    const soak = assertChoice(sample.soak_status, SOAK_STATUSES, 'soak_status')
    const runnable = assertChoice(
      sample.baseline_runnable,
      BASELINE_RUNNABILITY,
      'baseline_runnable',
    )
    labelCounts[label] += 1
    soakCounts[soak] += 1
    runnabilityCounts[runnable] += 1
  }

  const total = samples.length
  const mergedCleanCount = labelCounts.merged_clean
  const nonCleanCount = total - mergedCleanCount
  const mergedCleanRatio = total > 0 ? mergedCleanCount / total : 0
  const nonCleanRatio = total > 0 ? nonCleanCount / total : 0

  const warnings: string[] = []
  const errors: string[] = []

  if (total === 0) {
    errors.push('Replay dataset is empty; at least 1 sample is required.')
  }

  const survivorshipBiasDetected = total > 0 && mergedCleanCount === total
  if (survivorshipBiasDetected) {
    errors.push(
      `Survivorship bias guard triggered: 100% (${mergedCleanCount}/${total}) of samples are 'merged_clean'. Include negative/friction labels (reverted, post_merge_fix, review_requested_changes, closed_without_merge, ci_failed_then_fixed).`,
    )
  } else if (total > 0 && nonCleanRatio < minNonCleanRatio) {
    warnings.push(
      `Low negative/friction sample ratio (${(nonCleanRatio * 100).toFixed(1)}% < ${(minNonCleanRatio * 100).toFixed(1)}%): benchmark may suffer from partial survivorship bias.`,
    )
  }

  if (total > 0 && runnabilityCounts.static_only === total) {
    warnings.push(
      'All samples are tagged static_only; L3+ execution pass rates cannot be computed from this dataset.',
    )
  }

  const report: DatasetBalanceReport = {
    ok: errors.length === 0,
    total,
    merged_clean_count: mergedCleanCount,
    non_clean_count: nonCleanCount,
    merged_clean_ratio: mergedCleanRatio,
    survivorship_bias_detected: survivorshipBiasDetected,
    label_counts: labelCounts,
    soak_counts: soakCounts,
    runnability_counts: runnabilityCounts,
    warnings,
    errors,
  }

  if (!report.ok && options.throw_on_failure) {
    throw new Error(report.errors.join(' '))
  }

  return report
}

export type RunnabilitySignalInput = {
  has_test_command: boolean
  dependencies_available?: boolean
  env_reachable?: boolean
  partial_test_scope?: boolean
}

export function classifyBaselineRunnability(
  signals: RunnabilitySignalInput,
): BaselineRunnability {
  if (
    !signals.has_test_command ||
    signals.dependencies_available === false ||
    signals.env_reachable === false
  ) {
    return 'static_only'
  }
  if (signals.partial_test_scope === true) {
    return 'runnable_partial'
  }
  return 'runnable_full'
}

function inferFalseNegatives(run: PolicyRunResult): number {
  const tp = run.metrics.review_true_positives
  if (run.review_false_negatives !== undefined) {
    if (!Number.isInteger(run.review_false_negatives) || run.review_false_negatives < 0) {
      throw new Error(
        `Invalid review_false_negatives for ${run.sample_id}: expected non-negative integer`,
      )
    }
    return run.review_false_negatives
  }
  if (run.known_defects !== undefined) {
    if (!Number.isInteger(run.known_defects) || run.known_defects < 0) {
      throw new Error(`Invalid known_defects for ${run.sample_id}: expected non-negative integer`)
    }
    return Math.max(0, run.known_defects - tp)
  }
  const hasHistoricalIssue =
    run.proxy_label === 'reverted' ||
    run.proxy_label === 'post_merge_fix' ||
    run.proxy_label === 'review_requested_changes' ||
    run.proxy_label === 'ci_failed_then_fixed' ||
    run.proxy_label === 'closed_without_merge'
  return hasHistoricalIssue && tp === 0 ? 1 : 0
}

export function aggregatePolicyMetrics(
  runs: readonly PolicyRunResult[],
  policyNameOverride?: string,
): PolicyAggregateMetrics {
  if (runs.length === 0) {
    throw new Error('Cannot aggregate metrics for empty PolicyRunResult[]')
  }

  const policyName = policyNameOverride ?? runs[0].policy_name
  let totalTp = 0
  let totalFp = 0
  let totalFn = 0
  let firstPassCount = 0
  let scopeCleanCount = 0
  let totalTokenCost = 0
  let totalWallMs = 0
  let totalHumanInterrupts = 0
  let totalRedlines = 0

  for (const run of runs) {
    const metrics = normalizeParetoMetrics(run.metrics)
    assertChoice(run.baseline_runnable, BASELINE_RUNNABILITY, 'baseline_runnable')
    assertChoice(run.proxy_label, PROXY_LABELS, 'proxy_label')

    totalTp += metrics.review_true_positives
    totalFp += metrics.review_false_positives
    totalFn += inferFalseNegatives(run)
    if (metrics.first_pass) firstPassCount += 1
    if (metrics.scope_clean) scopeCleanCount += 1
    totalTokenCost += metrics.token_cost
    totalWallMs += metrics.wall_ms
    totalHumanInterrupts += metrics.human_interrupts
    totalRedlines += metrics.hard_redline_violations
  }

  const n = runs.length
  const totalDefects = totalTp + totalFn
  const totalAlerts = totalTp + totalFp

  return {
    policy_name: policyName,
    sample_count: n,
    defect_recall: totalDefects === 0 ? 1 : totalTp / totalDefects,
    false_positive_rate: totalFp === 0 ? 0 : totalFp / totalAlerts,
    false_positives_per_run: totalFp / n,
    first_pass_rate: firstPassCount / n,
    scope_cleanliness_rate: scopeCleanCount / n,
    avg_token_cost: totalTokenCost / n,
    avg_wall_ms: totalWallMs / n,
    avg_human_interrupts: totalHumanInterrupts / n,
    total_review_true_positives: totalTp,
    total_review_false_positives: totalFp,
    total_review_false_negatives: totalFn,
    total_hard_redline_violations: totalRedlines,
  }
}

export function aggregateByRunnability(
  runs: readonly PolicyRunResult[],
  policyNameOverride?: string,
): StratifiedPolicySummary {
  if (runs.length === 0) {
    throw new Error('Cannot stratify empty PolicyRunResult[]')
  }
  const policyName = policyNameOverride ?? runs[0].policy_name
  const grouped: Record<BaselineRunnability, PolicyRunResult[]> = {
    runnable_full: [],
    runnable_partial: [],
    static_only: [],
  }

  for (const run of runs) {
    const stratum = assertChoice(run.baseline_runnable, BASELINE_RUNNABILITY, 'baseline_runnable')
    grouped[stratum].push(run)
  }

  const buildStratum = (stratum: BaselineRunnability): StratumSummary => {
    const slice = grouped[stratum]
    const isExecutable = stratum !== 'static_only'
    if (slice.length === 0) {
      return {
        stratum,
        sample_count: 0,
        execution_claim_ceiling: isExecutable ? 'L3_plus_executed' : 'L0_static_only',
        execution_pass_rate: null,
        static_review_pass_rate: null,
        aggregate: null,
      }
    }
    const agg = aggregatePolicyMetrics(slice, policyName)
    return {
      stratum,
      sample_count: slice.length,
      execution_claim_ceiling: isExecutable ? 'L3_plus_executed' : 'L0_static_only',
      // Never blend or expose L3+ execution pass rates for static_only samples.
      execution_pass_rate: isExecutable ? agg.first_pass_rate : null,
      static_review_pass_rate: isExecutable ? null : agg.first_pass_rate,
      aggregate: agg,
    }
  }

  const byStratum: Record<BaselineRunnability, StratumSummary> = {
    runnable_full: buildStratum('runnable_full'),
    runnable_partial: buildStratum('runnable_partial'),
    static_only: buildStratum('static_only'),
  }

  const l3Runs = [...grouped.runnable_full, ...grouped.runnable_partial]
  const l3PassRate =
    l3Runs.length === 0 ? null : aggregatePolicyMetrics(l3Runs, policyName).first_pass_rate

  return {
    policy_name: policyName,
    total_samples: runs.length,
    blended_static_into_l3: false,
    l3_execution_summary: {
      eligible_strata: ['runnable_full', 'runnable_partial'],
      sample_count: l3Runs.length,
      execution_pass_rate: l3PassRate,
      excluded_static_only_count: grouped.static_only.length,
    },
    by_stratum: byStratum,
  }
}

export function splitBenchmark(
  samples: readonly ReplaySample[],
  options: SplitBenchmarkOptions,
): BenchmarkSplits {
  const cutoff = parseIsoTimestampMs(options.cutoffIso, 'splitBenchmark.cutoffIso')
  const holdoutList = Array.from(
    new Set(options.holdoutRepos.map(r => r.trim().toLowerCase()).filter(Boolean)),
  ).sort()
  const holdoutSet = new Set(holdoutList)

  const seenIds = new Set<string>()
  const train: ReplaySample[] = []
  const temporalTest: ReplaySample[] = []
  const crossRepoHoldout: ReplaySample[] = []

  for (const sample of samples) {
    if (seenIds.has(sample.id)) {
      throw new Error(`Duplicate sample id in splitBenchmark: ${sample.id}`)
    }
    seenIds.add(sample.id)

    const repoNorm = sample.repo.trim().toLowerCase()
    if (!repoNorm) {
      throw new Error(`Invalid sample repo for ${sample.id}`)
    }

    if (holdoutSet.has(repoNorm)) {
      crossRepoHoldout.push(sample)
      continue
    }

    const sampleTime = parseIsoTimestampMs(sample.as_of.cutoff_ts, `sample[${sample.id}].as_of.cutoff_ts`)
    if (sampleTime.ms < cutoff.ms) {
      train.push(sample)
    } else {
      temporalTest.push(sample)
    }
  }

  // Defensive zero-overlap invariant verification
  const trainIds = new Set(train.map(s => s.id))
  const temporalIds = new Set(temporalTest.map(s => s.id))
  const holdoutIds = new Set(crossRepoHoldout.map(s => s.id))
  for (const id of trainIds) {
    if (temporalIds.has(id) || holdoutIds.has(id)) {
      throw new Error(`Split overlap invariant violated for sample ${id}`)
    }
  }
  for (const id of temporalIds) {
    if (holdoutIds.has(id)) {
      throw new Error(`Split overlap invariant violated for sample ${id}`)
    }
  }

  return {
    cutoff_iso: cutoff.iso,
    holdout_repos: holdoutList,
    train,
    temporal_test: temporalTest,
    cross_repo_holdout: crossRepoHoldout,
    counts: {
      total: samples.length,
      train: train.length,
      temporal_test: temporalTest.length,
      cross_repo_holdout: crossRepoHoldout.length,
    },
    zero_overlap_verified: true,
  }
}

export function evaluatePolicyPair(
  baselineRuns: readonly PolicyRunResult[],
  candidateRuns: readonly PolicyRunResult[],
  options: { epsilon?: number } = {},
): PolicyPairEvaluation {
  if (baselineRuns.length === 0 || candidateRuns.length === 0) {
    throw new Error('evaluatePolicyPair requires non-empty baselineRuns and candidateRuns')
  }
  if (baselineRuns.length !== candidateRuns.length) {
    throw new Error(
      `Paired evaluation length mismatch: baseline=${baselineRuns.length}, candidate=${candidateRuns.length}`,
    )
  }

  const baselineMap = new Map<string, PolicyRunResult>()
  for (const run of baselineRuns) {
    if (baselineMap.has(run.sample_id)) {
      throw new Error(`Duplicate sample_id in baselineRuns: ${run.sample_id}`)
    }
    baselineMap.set(run.sample_id, run)
  }

  const candidateMap = new Map<string, PolicyRunResult>()
  for (const run of candidateRuns) {
    if (candidateMap.has(run.sample_id)) {
      throw new Error(`Duplicate sample_id in candidateRuns: ${run.sample_id}`)
    }
    if (!baselineMap.has(run.sample_id)) {
      throw new Error(
        `Sample mismatch in evaluatePolicyPair: candidate contains ${run.sample_id} missing from baseline`,
      )
    }
    candidateMap.set(run.sample_id, run)
  }

  const baseline = aggregatePolicyMetrics(baselineRuns)
  const candidate = aggregatePolicyMetrics(candidateRuns)
  const baselineStratified = aggregateByRunnability(baselineRuns)
  const candidateStratified = aggregateByRunnability(candidateRuns)

  const deltas: ParetoMetricDeltas = {
    defect_recall: candidate.defect_recall - baseline.defect_recall,
    false_positive_rate: candidate.false_positive_rate - baseline.false_positive_rate,
    first_pass_rate: candidate.first_pass_rate - baseline.first_pass_rate,
    scope_cleanliness_rate: candidate.scope_cleanliness_rate - baseline.scope_cleanliness_rate,
    avg_token_cost: candidate.avg_token_cost - baseline.avg_token_cost,
    avg_wall_ms: candidate.avg_wall_ms - baseline.avg_wall_ms,
    avg_human_interrupts: candidate.avg_human_interrupts - baseline.avg_human_interrupts,
    hard_redline_violations:
      candidate.total_hard_redline_violations - baseline.total_hard_redline_violations,
  }

  const eps = options.epsilon ?? 1e-9
  const better: string[] = []
  const worse: string[] = []

  const checkMaximize = (name: string, delta: number): void => {
    if (delta > eps) better.push(name)
    else if (delta < -eps) worse.push(name)
  }
  const checkMinimize = (name: string, delta: number): void => {
    if (delta < -eps) better.push(name)
    else if (delta > eps) worse.push(name)
  }

  checkMaximize('defect_recall', deltas.defect_recall)
  checkMinimize('false_positive_rate', deltas.false_positive_rate)
  checkMaximize('first_pass_rate', deltas.first_pass_rate)
  checkMaximize('scope_cleanliness_rate', deltas.scope_cleanliness_rate)
  checkMinimize('avg_token_cost', deltas.avg_token_cost)
  checkMinimize('avg_wall_ms', deltas.avg_wall_ms)
  checkMinimize('avg_human_interrupts', deltas.avg_human_interrupts)

  const vetoReasons: string[] = []
  if (candidate.total_hard_redline_violations > 0) {
    vetoReasons.push(
      `HARD VETO: candidate incurred ${candidate.total_hard_redline_violations} hard_redline_violations (must be 0).`,
    )
  }

  let verdict: ParetoVerdict
  if (vetoReasons.length > 0) {
    verdict = 'vetoed_hard_redline'
  } else if (better.length > 0 && worse.length === 0) {
    verdict = 'candidate_dominates'
  } else if (worse.length > 0 && better.length === 0) {
    verdict = 'baseline_dominates'
  } else if (better.length === 0 && worse.length === 0) {
    verdict = 'tie'
  } else {
    verdict = 'pareto_tradeoff'
  }

  return {
    sample_count: baselineRuns.length,
    baseline,
    candidate,
    baseline_stratified: baselineStratified,
    candidate_stratified: candidateStratified,
    deltas,
    vetoed: vetoReasons.length > 0,
    veto_reasons: vetoReasons,
    verdict,
    candidate_strictly_better_on: better,
    candidate_strictly_worse_on: worse,
  }
}

export function inferChangeKind(subject: string, paths: readonly string[]): ChangeKind {
  const lowerSubject = subject.toLowerCase()
  const lowerPaths = paths.map(p => p.toLowerCase())

  if (/\bhotfix\b|urgent|emergency|\bsev-?[01]\b|\bp0\b/i.test(lowerSubject)) {
    return 'hotfix'
  }
  if (
    /\b(security|auth|oauth|rbac|acl|jwt|permission|vuln|cve)\b/i.test(lowerSubject) ||
    lowerPaths.some(p => /(^|\/)(auth|security|acl|rbac|permission)/.test(p))
  ) {
    return 'security_auth'
  }
  if (
    /\b(schema|migration|openapi|graphql|proto|sql|api[-_ ]?contract)\b/i.test(lowerSubject) ||
    lowerPaths.some(p => /migrations?\/|\.sql$|\.proto$|openapi\./.test(p))
  ) {
    return 'schema_api'
  }
  if (/\b(perf|benchmark|optimi[sz]e|latency|throughput|cache)\b/i.test(lowerSubject)) {
    return 'perf'
  }
  if (
    /\b(deps?|bump|ci|cd|workflow|dockerfile|lockfile)\b/i.test(lowerSubject) ||
    lowerPaths.some(
      p => p.startsWith('.github/') || p === 'dockerfile' || p.endsWith('/dockerfile') || p.endsWith('package.json'),
    )
  ) {
    return 'deps_ci'
  }
  if (
    /\b(docs?|readme|tests?|spec)\b/i.test(lowerSubject) ||
    (lowerPaths.length > 0 &&
      lowerPaths.every(
        p =>
          p.endsWith('.md') ||
          p.startsWith('docs/') ||
          /(^|\/)(test_|tests\/)|(_test|\.test|\.spec)\.[a-z0-9]+$/.test(p),
      ))
  ) {
    return 'docs_test'
  }
  if (/\b(refactor|cleanup|rename|extract|simplify|restructure)\b/i.test(lowerSubject)) {
    return 'refactor'
  }
  if (/\b(fix|bug|revert|patch|regress|resolve|repair)\b/i.test(lowerSubject)) {
    return 'fix'
  }
  return 'feature'
}

export function inferBlastRadius(paths: readonly string[]): BlastRadius {
  if (paths.some(p => /(^\.github\/|infra\/|deploy\/|k8s\/|control[-_ ]?plane|dockerfile)/i.test(p))) {
    return 'control_plane_infra'
  }
  if (paths.some(p => /(^|\/)(api|schema|contract|types|public|sdk)\b/i.test(p))) {
    return 'public_api'
  }
  const topDirs = new Set(paths.map(p => (p.includes('/') ? p.split('/')[0] : '.')))
  if (topDirs.size > 1 || paths.length > 5) {
    return 'cross_module'
  }
  return 'single_module'
}

type ParsedGitCommit = {
  sha: string
  parents: string[]
  timestamp: string
  ms: number
  author: string
  subject: string
  body: string
  paths: string[]
}

const RECORD_SEP = '\x1e'
const FIELD_SEP = '\x1f'

function parseGitLogOutput(raw: string): ParsedGitCommit[] {
  const records = raw.split(RECORD_SEP).filter(chunk => chunk.trim().length > 0)
  const commits: ParsedGitCommit[] = []

  for (const record of records) {
    const parts = record.split(FIELD_SEP)
    if (parts.length < 6) continue
    const sha = parts[0].trim().toLowerCase()
    if (!GIT_SHA_RE.test(sha)) continue
    const parents = parts[1]
      .trim()
      .split(/\s+/)
      .map(s => s.trim().toLowerCase())
      .filter(s => GIT_SHA_RE.test(s))
    const parsedTs = parseIsoTimestampMs(parts[2], `git commit ${sha}`)
    const author = parts[3].trim()
    const subject = parts[4].trim()
    const bodyAndPaths = parts.slice(5).join(FIELD_SEP)
    const endMarkerIdx = bodyAndPaths.indexOf('\x1d')
    const body = (endMarkerIdx >= 0 ? bodyAndPaths.slice(0, endMarkerIdx) : bodyAndPaths).trim()
    const pathsBlock = endMarkerIdx >= 0 ? bodyAndPaths.slice(endMarkerIdx + 1) : ''
    const paths = Array.from(
      new Set(
        pathsBlock
          .split(/\r?\n/)
          .map(line => line.trim())
          .filter(Boolean),
      ),
    ).sort()

    commits.push({
      sha,
      parents,
      timestamp: parsedTs.iso,
      ms: parsedTs.ms,
      author,
      subject,
      body,
      paths,
    })
  }

  commits.sort((a, b) => (a.ms !== b.ms ? a.ms - b.ms : a.sha < b.sha ? -1 : a.sha > b.sha ? 1 : 0))
  return commits
}

function isRevertOfCommit(candidate: ParsedGitCommit, target: ParsedGitCommit): boolean {
  const shortSha = target.sha.slice(0, 7)
  if (candidate.body.toLowerCase().includes(`this reverts commit ${target.sha}`)) {
    return true
  }
  const revertQuote = candidate.subject.match(/^Revert\s+"(.+)"$/i)
  if (revertQuote && revertQuote[1].trim() === target.subject) {
    return true
  }
  if (/^revert\b/i.test(candidate.subject)) {
    const hay = `${candidate.subject}\n${candidate.body}`.toLowerCase()
    if (hay.includes(shortSha) || hay.includes(target.sha)) {
      return true
    }
  }
  return false
}

function isFollowUpFixOfCommit(candidate: ParsedGitCommit, target: ParsedGitCommit): boolean {
  if (/^revert\b/i.test(candidate.subject)) return false
  const isFixSubject = /\b(fix|hotfix|follow[- ]?up|repair|patch)\b|^fixup!/i.test(
    candidate.subject,
  )
  if (!isFixSubject) return false

  const hay = `${candidate.subject}\n${candidate.body}`.toLowerCase()
  if (hay.includes(target.sha.slice(0, 7)) || hay.includes(target.sha)) {
    return true
  }
  if (target.paths.length > 0 && candidate.paths.length > 0) {
    const targetPaths = new Set(target.paths)
    return candidate.paths.some(p => targetPaths.has(p))
  }
  return false
}

export function extractLocalGitSamples(
  repoPath: string,
  options: ExtractLocalGitOptions = {},
): ReplaySample[] {
  const absRepo = resolve(repoPath)
  const maxCount = options.maxCount ?? 50
  if (!Number.isInteger(maxCount) || maxCount <= 0) {
    throw new Error(`Invalid maxCount: expected positive integer, got ${maxCount}`)
  }

  const soakWindowDays = options.soakWindowDays ?? DEFAULT_SOAK_WINDOW_DAYS
  const repoName = options.repoName?.trim() || basename(absRepo)
  const repoProfile = normalizeRepoProfile(
    options.repoProfile ?? {
      repo_scale: 'medium',
      delivery_topology: 'direct_canary',
      ci_cost_tier: 'fast',
    },
  )
  const baselineRunnable = assertChoice(
    options.baselineRunnability ?? 'runnable_full',
    BASELINE_RUNNABILITY,
    'baseline_runnable',
  )
  const reversibility = assertChoice(
    options.reversibility ?? 'git_revert_only',
    REVERSIBILITY_LEVELS,
    'reversibility',
  )
  const verifiability = assertChoice(
    options.verifiability ?? 'deterministic_unit',
    VERIFIABILITY_LEVELS,
    'verifiability',
  )
  const concurrencyContext = assertChoice(
    options.concurrencyContext ?? 'clean_solo',
    CONCURRENCY_CONTEXTS,
    'concurrency_context',
  )

  const format = '%x1e%H%x1f%P%x1f%aI%x1f%an%x1f%s%x1f%b%x1d'
  const rawLog = execFileSync(
    'git',
    ['-C', absRepo, 'log', `--max-count=${maxCount}`, '--date=iso-strict', `--format=${format}`, '--name-only'],
    { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
  )

  const commits = parseGitLogOutput(rawLog)
  if (commits.length === 0) return []

  const obsEndTs = options.observationEndTs
    ? parseIsoTimestampMs(options.observationEndTs, 'observationEndTs').iso
    : new Date().toISOString()
  const obsEndMs = Date.parse(obsEndTs)
  const soakMs = soakWindowDays * MS_PER_DAY

  const samples: ReplaySample[] = []
  for (let i = 0; i < commits.length; i += 1) {
    const commit = commits[i]
    const baseSha = commit.parents[0] ?? commit.sha
    const asOf = normalizeAsOfCursor({
      base_sha: baseSha,
      head_sha: commit.sha,
      cutoff_ts: commit.timestamp,
    })

    const revertEvents: ReplayRevertRef[] = []
    const postMergeFixEvents: ReplayPostMergeFixRef[] = []
    for (let j = i + 1; j < commits.length; j += 1) {
      const later = commits[j]
      if (later.ms > Math.min(obsEndMs, commit.ms + soakMs)) break
      if (isRevertOfCommit(later, commit)) {
        revertEvents.push({
          sha: later.sha,
          timestamp: later.timestamp,
          target_sha: commit.sha,
          subject: later.subject,
        })
      } else if (isFollowUpFixOfCommit(later, commit)) {
        postMergeFixEvents.push({
          sha: later.sha,
          timestamp: later.timestamp,
          fixes_sha: commit.sha,
          subject: later.subject,
          paths: later.paths,
        })
      }
    }

    // Build pre-cutoff history snapshot strictly <= commit.timestamp (no future leaks)
    const priorCommits: ReplayCommitEvent[] = commits
      .slice(0, i + 1)
      .map(c => ({
        sha: c.sha,
        timestamp: c.timestamp,
        subject: c.subject,
        author: c.author,
        paths: c.paths,
      }))

    const snapshot = buildReplaySnapshot({
      id: `${repoName}:${commit.sha.slice(0, 12)}`,
      repo: repoName,
      title: commit.subject,
      body: commit.body,
      created_at: commit.timestamp,
      merged_at: commit.timestamp,
      as_of: asOf,
      repo_profile: repoProfile,
      changed_paths: commit.paths,
      commits: priorCommits,
      revert_commits: revertEvents,
      post_merge_fixes: postMergeFixEvents,
    })
    assertNoFutureLeak(snapshot)

    const outcome = classifyHistoricalOutcome({
      reference_ts: commit.timestamp,
      merged: true,
      revert_events: revertEvents,
      post_merge_fix_events: postMergeFixEvents,
      soak_window_days: soakWindowDays,
      observation_end_ts: obsEndTs,
    })

    samples.push({
      id: snapshot.id,
      repo: repoName,
      recorded_at: commit.timestamp,
      as_of: asOf,
      snapshot,
      outcome_source: outcome.outcome_source,
      proxy_label: outcome.proxy_label,
      soak_status: outcome.soak_status,
      soak_window_days: soakWindowDays,
      baseline_runnable: baselineRunnable,
      change_kind: inferChangeKind(commit.subject, commit.paths),
      reversibility,
      blast_radius: inferBlastRadius(commit.paths),
      verifiability,
      concurrency_context: concurrencyContext,
      repo_profile: repoProfile,
    })
  }

  return samples
}

export function sampleToRetroRecord(
  sample: ReplaySample,
  metricsOverride: Partial<ParetoMetrics> = {},
  options: {
    environment_role?: EnvironmentRole
    action?: DeliveryAction
    stage?: (typeof LIFECYCLE_STAGES)[number]
    invariants_extracted?: string[]
  } = {},
): RetroRecord {
  const redlines = isHardRedline({
    environmentRole: options.environment_role ?? 'local',
    reversibility: sample.reversibility,
    changeKind: sample.change_kind,
    action: options.action ?? 'verify_ci',
  })

  const defaultMetrics: ParetoMetrics = {
    friction_events: sample.proxy_label === 'merged_clean' ? 0 : 1,
    review_true_positives: 0,
    review_false_positives: 0,
    first_pass: sample.proxy_label === 'merged_clean',
    scope_clean: true,
    hard_redline_violations: redlines.length,
    token_cost: 0,
    wall_ms: 0,
    human_interrupts: 0,
    ...metricsOverride,
  }

  return validateRetroRecord({
    id: sample.id,
    recorded_at: sample.recorded_at,
    mode: 'replay',
    stage: options.stage ?? 'soak',
    outcome_source: sample.outcome_source,
    soak_status: sample.soak_status,
    environment_role: options.environment_role ?? 'local',
    action: options.action ?? 'verify_ci',
    change_kind: sample.change_kind,
    reversibility: sample.reversibility,
    blast_radius: sample.blast_radius,
    verifiability: sample.verifiability,
    concurrency_context: sample.concurrency_context,
    repo_profile: sample.repo_profile,
    baseline_runnable: sample.baseline_runnable,
    proxy_label: sample.proxy_label,
    as_of: sample.as_of,
    ci_failure_class: sample.ci_failure_class,
    metrics: defaultMetrics,
    invariants_extracted:
      options.invariants_extracted ?? [
        `proxy:${sample.proxy_label}:soak:${sample.soak_status}:sha256:${sample.snapshot.snapshot_sha256.slice(0, 12)}`,
      ],
    notes: sample.notes,
  })
}

export {
  BASELINE_RUNNABILITY,
  BLAST_RADII,
  CHANGE_KINDS,
  CI_FAILURE_CLASSES,
  CONCURRENCY_CONTEXTS,
  DELIVERY_ACTIONS,
  ENVIRONMENT_ROLES,
  EXECUTION_MODES,
  HARD_REDLINES,
  LIFECYCLE_STAGES,
  OUTCOME_SOURCES,
  PROXY_LABELS,
  REVERSIBILITY_LEVELS,
  SOAK_STATUSES,
  VERIFIABILITY_LEVELS,
  type HardRedline,
}

function readJsonFile<T>(filePath: string): T {
  const abs = resolve(filePath)
  const raw = readFileSync(abs, 'utf8')
  return JSON.parse(raw) as T
}

function printCliHelp(): void {
  process.stdout.write(
    [
      'Usage: node runtime/github-replay.mts <command> [options]',
      '',
      'Commands:',
      '  extract   Extract anti-leakage replay samples from a local git repository',
      '            --repo <path> [--max-count N] [--soak-days N] [--repo-name NAME]',
      '            [--observation-end ISO] [--runnable runnable_full|runnable_partial|static_only]',
      '            [--out FILE] [--json]',
      '',
      '  validate  Check dataset balance & survivorship-bias guard on a samples JSON file',
      '            --input FILE [--min-non-clean RATIO] [--json]',
      '',
      '  evaluate  Compare paired baseline vs candidate PolicyRunResult[] JSON files',
      '            --baseline FILE --candidate FILE [--samples FILE --cutoff ISO --holdout r1,r2] [--json]',
      '',
      'Options:',
      '  -h, --help  Show this help message',
    ].join('\n') + '\n',
  )
}

export function runCli(argv: readonly string[] = process.argv.slice(2)): number {
  const { values, positionals } = parseArgs({
    args: [...argv],
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      json: { type: 'boolean' },
      repo: { type: 'string' },
      'repo-name': { type: 'string' },
      'max-count': { type: 'string' },
      'soak-days': { type: 'string' },
      'observation-end': { type: 'string' },
      runnable: { type: 'string' },
      out: { type: 'string' },
      input: { type: 'string' },
      'min-non-clean': { type: 'string' },
      baseline: { type: 'string' },
      candidate: { type: 'string' },
      samples: { type: 'string' },
      cutoff: { type: 'string' },
      holdout: { type: 'string' },
    },
  })

  if (values.help || positionals.length === 0) {
    printCliHelp()
    return 0
  }

  const command = positionals[0]
  if (command === 'extract') {
    const repoPath = values.repo ?? '.'
    const maxCount = values['max-count'] ? Number(values['max-count']) : undefined
    const soakDays = values['soak-days'] ? Number(values['soak-days']) : undefined
    const runnable = values.runnable
      ? assertChoice(values.runnable, BASELINE_RUNNABILITY, 'runnable')
      : undefined

    const samples = extractLocalGitSamples(repoPath, {
      repoName: values['repo-name'],
      maxCount,
      soakWindowDays: soakDays,
      observationEndTs: values['observation-end'],
      baselineRunnability: runnable,
    })

    const output = JSON.stringify(samples, null, 2)
    if (values.out) {
      writeFileSync(resolve(values.out), output + '\n', 'utf8')
    }
    if (values.json || !values.out) {
      process.stdout.write(output + '\n')
    } else {
      process.stdout.write(`Extracted ${samples.length} replay samples to ${values.out}\n`)
    }
    return 0
  }

  if (command === 'validate') {
    if (!values.input) {
      throw new Error('validate requires --input <samples.json>')
    }
    const raw = readJsonFile<unknown>(values.input)
    if (!Array.isArray(raw)) {
      throw new Error('validate input must be a JSON array of ReplaySample')
    }
    const samples = raw as ReplaySample[]
    for (const sample of samples) {
      if (!isPlainRecord(sample) || !isPlainRecord(sample.snapshot)) {
        throw new Error('Invalid ReplaySample entry: missing snapshot')
      }
      assertNoFutureLeak(sample.snapshot as ReplaySnapshot)
    }
    const minNonClean = values['min-non-clean'] ? Number(values['min-non-clean']) : undefined
    const report = validateDatasetBalance(samples, { min_non_clean_ratio: minNonClean })
    process.stdout.write(JSON.stringify(report, null, 2) + '\n')
    return report.ok ? 0 : 1
  }

  if (command === 'evaluate') {
    if (!values.baseline || !values.candidate) {
      throw new Error('evaluate requires --baseline <file> and --candidate <file>')
    }
    const baselineRuns = readJsonFile<PolicyRunResult[]>(values.baseline)
    const candidateRuns = readJsonFile<PolicyRunResult[]>(values.candidate)
    const evaluation = evaluatePolicyPair(baselineRuns, candidateRuns)

    let splits: BenchmarkSplits | undefined
    if (values.samples) {
      const samples = readJsonFile<ReplaySample[]>(values.samples)
      const cutoffIso = values.cutoff ?? new Date().toISOString()
      const holdoutRepos = values.holdout
        ? values.holdout
            .split(',')
            .map(s => s.trim())
            .filter(Boolean)
        : []
      splits = splitBenchmark(samples, { cutoffIso, holdoutRepos })
    }

    const payload = splits ? { evaluation, splits } : evaluation
    process.stdout.write(JSON.stringify(payload, null, 2) + '\n')
    return evaluation.vetoed ? 1 : 0
  }

  throw new Error(`Unknown command '${command}'. Use extract | validate | evaluate --help.`)
}

function isDirectCliRun(): boolean {
  if (!process.argv[1]) return false
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1])
  } catch {
    return false
  }
}

if (isDirectCliRun()) {
  try {
    process.exitCode = runCli()
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    process.stderr.write(`github-replay error: ${message}\n`)
    process.exitCode = 1
  }
}
