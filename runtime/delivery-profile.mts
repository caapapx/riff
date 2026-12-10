import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import {
  CHANGE_KINDS,
  CI_FAILURE_CLASSES,
  DELIVERY_ACTIONS,
  ENVIRONMENT_ROLES,
  EXECUTION_MODES,
  REVERSIBILITY_LEVELS,
  SOAK_STATUSES,
  assertChoice,
  isHardRedline,
  normalizeParetoMetrics,
  normalizeRepoProfile,
  profileBucketKey,
  validateRetroRecord,
  type BlastRadius,
  type ChangeKind,
  type CiFailureClass,
  type DeliveryAction,
  type EnvironmentRole,
  type ExecutionMode,
  type HardRedline,
  type HardRedlineContext,
  type ParetoMetrics,
  type RepoProfile,
  type RetroRecord,
  type ReversibilityLevel,
  type SoakStatus,
} from './dimensions.mts'

export const DELIVERY_PROFILE_SCHEMA = 'rsi-delivery-profile/v1' as const

export const AUTONOMY_TIERS = [
  'human_required',
  'supervised_local',
  'canary_auto',
  'pr_auto',
] as const
export type AutonomyTier = (typeof AUTONOMY_TIERS)[number]

export const ESCAPE_SEVERITIES = ['none', 'P2', 'P1', 'P0'] as const
export type EscapeSeverity = (typeof ESCAPE_SEVERITIES)[number]

export const PROPOSAL_STATUSES = ['pending', 'approved', 'rejected', 'superseded'] as const
export type ProposalStatus = (typeof PROPOSAL_STATUSES)[number]

export type DeliveryProfilePolicy = {
  promotion_streak_threshold: number
  max_false_positives_for_clean: number
  max_friction_for_clean: number
  default_tier: AutonomyTier
}

export const DEFAULT_PROFILE_POLICY: DeliveryProfilePolicy = {
  promotion_streak_threshold: 3,
  max_false_positives_for_clean: 1,
  max_friction_for_clean: 2,
  default_tier: 'supervised_local',
}

export type ParetoTotals = {
  friction_events: number
  review_true_positives: number
  review_false_positives: number
  first_pass_count: number
  scope_clean_count: number
  hard_redline_violations: number
  token_cost: number
  wall_ms: number
  human_interrupts: number
}

export type BucketStats = {
  bucket_key: string
  repo_profile: RepoProfile
  change_kind: ChangeKind
  reversibility: ReversibilityLevel
  autonomy_tier: AutonomyTier
  redline_locked: boolean
  hard_redlines: HardRedline[]
  total_runs: number
  live_runs: number
  replay_runs: number
  clean_streak: number
  introduced_failures: number
  baseline_failures: number
  flaky_friction_events: number
  env_unreachable_events: number
  harness_pipeline_faults: number
  infra_friction_count: number
  soak_regressions: number
  escapes: number
  redline_violations: number
  code_quality_trust: number
  pareto_totals: ParetoTotals
  last_outcome_at: string | null
  last_outcome_id: string | null
}

export type DeliveryOutcomeInput = {
  id?: string
  recorded_at?: string
  mode: ExecutionMode
  soak_status: SoakStatus
  environment_role?: EnvironmentRole
  action?: DeliveryAction
  change_kind: ChangeKind
  reversibility: ReversibilityLevel
  repo_profile: RepoProfile
  ci_failure_class?: CiFailureClass
  metrics: ParetoMetrics
  review_false_negatives?: number
  escape?: boolean
  escape_severity?: EscapeSeverity
  destructive_migration?: boolean
  acl_bypass_requested?: boolean
  touches_foreign_dirty_files?: boolean
  failing_required_checks?: boolean
  notes?: string
}

export type RecordedOutcome = {
  id: string
  recorded_at: string
  bucket_key: string
  mode: ExecutionMode
  soak_status: SoakStatus
  environment_role: EnvironmentRole
  action: DeliveryAction
  change_kind: ChangeKind
  reversibility: ReversibilityLevel
  repo_profile: RepoProfile
  ci_failure_class?: CiFailureClass
  metrics: ParetoMetrics
  review_false_negatives: number
  escape: boolean
  escape_severity: EscapeSeverity
  runtime_redlines: HardRedline[]
  classification: 'regression' | 'infra_friction' | 'harness_fault' | 'clean_pass' | 'neutral'
  notes?: string
}

export type PromotionProposal = {
  id: string
  created_at: string
  bucket_key: string
  from_tier: AutonomyTier
  to_tier: AutonomyTier
  status: ProposalStatus
  clean_streak: number
  reason: string
  approved_by: string | null
  approved_at: string | null
  rejected_by: string | null
  rejected_at: string | null
  rejection_reason: string | null
}

export type CircuitBreakerEvent = {
  id: string
  recorded_at: string
  bucket_key: string
  outcome_id: string
  mode: ExecutionMode
  triggers: string[]
  previous_tier: AutonomyTier
  new_tier: AutonomyTier
}

export type DeliveryProfileState = {
  schema: typeof DELIVERY_PROFILE_SCHEMA
  updated_at: string
  policy: DeliveryProfilePolicy
  buckets: Record<string, BucketStats>
  outcomes: RecordedOutcome[]
  proposals: PromotionProposal[]
  circuit_breakers: CircuitBreakerEvent[]
}

export type RecordOutcomeResult = {
  outcome: RecordedOutcome
  bucket: BucketStats
  demoted: boolean
  circuit_breaker: CircuitBreakerEvent | null
  proposal: PromotionProposal | null
  state: DeliveryProfileState
}

export type ProposeResult = {
  proposed: boolean
  reason: string
  proposal: PromotionProposal | null
  bucket: BucketStats
}

export type ApproveProposalResult = {
  proposal: PromotionProposal
  bucket: BucketStats
  state: DeliveryProfileState
}

export type DialAutonomyLevel = 0 | 1 | 2 | 3

export type ExecutionDialsLike = {
  autonomy: number
}

export type DeliveryAutonomyGateContext = HardRedlineContext & {
  blastRadius?: BlastRadius
}

export type EffectiveDeliveryAutonomyResult = {
  effective_autonomy: DialAutonomyLevel
  bucket_autonomy: DialAutonomyLevel
  dial_autonomy: DialAutonomyLevel
  hard_redlines: HardRedline[]
  clamped: boolean
  reason: string
}

export type AttributionOverallExperience = {
  totalRuns: number
  liveRuns: number
  replayRuns: number
  cleanPasses: number
  regressions: number
  infraFrictionRuns: number
  harnessPipelineFaults: number
  neutralRuns: number
  firstPassRate: number
  scopeCleanRate: number
  totalFrictionEvents: number
  totalTokenCost: number
  totalWallMs: number
  totalHumanInterrupts: number
}

export type AttributionCapabilitySummary = {
  averageTrust: number
  minTrust: number
  evaluatedRuns: number
  cleanPassRate: number
  introducedFailures: number
  soakRegressions: number
  escapes: number
  redlineViolations: number
  circuitBreakerCount: number
}

export type AttributionBucketSummary = {
  bucketKey: string
  changeKind: ChangeKind
  reversibility: ReversibilityLevel
  autonomyTier: AutonomyTier
  redlineLocked: boolean
  totalRuns: number
  cleanStreak: number
  codeQualityTrust: number
  introducedFailures: number
  infraFrictionCount: number
  harnessPipelineFaults: number
  soakRegressions: number
  escapes: number
  redlineViolations: number
}

export type AttributionSeriesPoint = {
  index: number
  outcomeId: string
  recordedAt: string
  bucketKey: string
  classification: RecordedOutcome['classification']
  ciFailureClass?: CiFailureClass
  capabilityTrust: number
  experienceSuccessRate: number
  capabilitySuccessRate: number
  harnessFaultsCumulative: number
  regressionsCumulative: number
}

export type AttributionSummary = {
  file: string
  schema: typeof DELIVERY_PROFILE_SCHEMA
  updatedAt: string
  overallExperience: AttributionOverallExperience
  capability: AttributionCapabilitySummary
  buckets: AttributionBucketSummary[]
  series: AttributionSeriesPoint[]
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function assertPositiveInt(value: unknown, fieldName: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new Error(`Invalid ${fieldName}: expected positive integer, got ${String(value)}`)
  }
  return value
}

function assertNonNegativeInt(value: unknown, fieldName: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new Error(`Invalid ${fieldName}: expected non-negative integer, got ${String(value)}`)
  }
  return value
}

function normalizeTimestamp(input: unknown, fallbackNow?: string): string {
  if (input === undefined) {
    return fallbackNow ?? new Date().toISOString()
  }
  if (typeof input !== 'string' || !input.trim()) {
    throw new Error('Invalid recorded_at: expected ISO-8601 timestamp string')
  }
  const parsedMs = Date.parse(input.trim())
  if (Number.isNaN(parsedMs)) {
    throw new Error(`Invalid recorded_at: ${input}`)
  }
  return new Date(parsedMs).toISOString()
}

function normalizePolicy(input?: Partial<DeliveryProfilePolicy>): DeliveryProfilePolicy {
  const merged = {
    ...DEFAULT_PROFILE_POLICY,
    ...(input ?? {}),
  }
  return {
    promotion_streak_threshold: assertPositiveInt(
      merged.promotion_streak_threshold,
      'policy.promotion_streak_threshold',
    ),
    max_false_positives_for_clean: assertNonNegativeInt(
      merged.max_false_positives_for_clean,
      'policy.max_false_positives_for_clean',
    ),
    max_friction_for_clean: assertNonNegativeInt(
      merged.max_friction_for_clean,
      'policy.max_friction_for_clean',
    ),
    default_tier: assertChoice(merged.default_tier, AUTONOMY_TIERS, 'policy.default_tier'),
  }
}

function emptyParetoTotals(): ParetoTotals {
  return {
    friction_events: 0,
    review_true_positives: 0,
    review_false_positives: 0,
    first_pass_count: 0,
    scope_clean_count: 0,
    hard_redline_violations: 0,
    token_cost: 0,
    wall_ms: 0,
    human_interrupts: 0,
  }
}

function nextTier(current: AutonomyTier): AutonomyTier | null {
  const idx = AUTONOMY_TIERS.indexOf(current)
  if (idx < 0 || idx >= AUTONOMY_TIERS.length - 1) return null
  return AUTONOMY_TIERS[idx + 1]
}

function previousTier(current: AutonomyTier): AutonomyTier {
  const idx = AUTONOMY_TIERS.indexOf(current)
  if (idx <= 0) return 'human_required'
  return AUTONOMY_TIERS[idx - 1]
}

function shortDigest(payload: string): string {
  return createHash('sha256').update(payload).digest('hex').slice(0, 12)
}

export function resolveDeliveryProfilePath(root = '.', explicitPath?: string): string {
  if (explicitPath && explicitPath.trim()) {
    return resolve(root, explicitPath)
  }
  return resolve(root, '.rsi', 'delivery-profile.json')
}

export function isBucketRedlineLocked(
  changeKind: ChangeKind,
  reversibility: ReversibilityLevel,
  environmentRole?: EnvironmentRole,
): boolean {
  return isHardRedline({ changeKind, reversibility, environmentRole }).length > 0
}

export function effectiveAutonomyTier(
  bucket: Pick<BucketStats, 'autonomy_tier' | 'redline_locked'>,
  environmentRole?: EnvironmentRole,
): AutonomyTier {
  if (bucket.redline_locked || environmentRole === 'prod') {
    return 'human_required'
  }
  return bucket.autonomy_tier
}

export function autonomyTierToDialLevel(tier: AutonomyTier): DialAutonomyLevel {
  switch (tier) {
    case 'human_required':
      return 0
    case 'supervised_local':
      return 1
    case 'canary_auto':
      return 2
    case 'pr_auto':
      return 3
  }
}

export function resolveEffectiveDeliveryAutonomy(
  bucket: Pick<BucketStats, 'autonomy_tier' | 'redline_locked'>,
  dialsLike: ExecutionDialsLike,
  ctx: DeliveryAutonomyGateContext = {},
): EffectiveDeliveryAutonomyResult {
  const rawDial = Number.isFinite(dialsLike.autonomy) ? Math.floor(dialsLike.autonomy) : 0
  const dialAutonomy = Math.max(0, Math.min(3, rawDial)) as DialAutonomyLevel
  const bucketTier = effectiveAutonomyTier(bucket, ctx.environmentRole as EnvironmentRole | undefined)
  const bucketAutonomy = autonomyTierToDialLevel(bucketTier)
  const hardRedlines = isHardRedline(ctx)

  let contextCap: DialAutonomyLevel = 3
  let capReason = 'unrestricted'
  if (bucket.redline_locked || hardRedlines.length > 0) {
    contextCap = 0
    capReason = 'hard_redline'
  } else if (
    ctx.reversibility === 'stateful_migration' ||
    ctx.blastRadius === 'control_plane_infra' ||
    ctx.blastRadius === 'public_api'
  ) {
    contextCap = 1
    capReason = 'high_blast_or_migration'
  } else if (ctx.blastRadius === 'cross_module' || ctx.changeKind === 'schema_api') {
    contextCap = 2
    capReason = 'cross_module_or_schema_cap'
  }

  const effective = Math.min(bucketAutonomy, dialAutonomy, contextCap) as DialAutonomyLevel
  const clamped = effective < dialAutonomy
  const reason =
    contextCap === 0
      ? `hard_redline:${hardRedlines.join(',') || 'bucket_locked'}`
      : effective === bucketAutonomy && bucketAutonomy < dialAutonomy
        ? `bucket_tier_cap:${bucketTier}`
        : clamped
          ? capReason
          : 'within_autonomy_gate'

  return {
    effective_autonomy: effective,
    bucket_autonomy: bucketAutonomy,
    dial_autonomy: dialAutonomy,
    hard_redlines: hardRedlines,
    clamped,
    reason,
  }
}

function createInitialBucket(
  repoProfile: RepoProfile,
  changeKind: ChangeKind,
  reversibility: ReversibilityLevel,
  defaultTier: AutonomyTier,
): BucketStats {
  const normalizedProfile = normalizeRepoProfile(repoProfile)
  const bucketKey = profileBucketKey(normalizedProfile, changeKind, reversibility)
  const hardRedlines = isHardRedline({ changeKind, reversibility })
  const redlineLocked = hardRedlines.length > 0
  return {
    bucket_key: bucketKey,
    repo_profile: normalizedProfile,
    change_kind: changeKind,
    reversibility,
    autonomy_tier: redlineLocked ? 'human_required' : defaultTier,
    redline_locked: redlineLocked,
    hard_redlines: hardRedlines,
    total_runs: 0,
    live_runs: 0,
    replay_runs: 0,
    clean_streak: 0,
    introduced_failures: 0,
    baseline_failures: 0,
    flaky_friction_events: 0,
    env_unreachable_events: 0,
    harness_pipeline_faults: 0,
    infra_friction_count: 0,
    soak_regressions: 0,
    escapes: 0,
    redline_violations: 0,
    code_quality_trust: 1,
    pareto_totals: emptyParetoTotals(),
    last_outcome_at: null,
    last_outcome_id: null,
  }
}

function enforceBucketRedlineInvariants(bucket: BucketStats): BucketStats {
  const normalizedProfile = normalizeRepoProfile(bucket.repo_profile)
  const changeKind = assertChoice(bucket.change_kind, CHANGE_KINDS, 'bucket.change_kind')
  const reversibility = assertChoice(bucket.reversibility, REVERSIBILITY_LEVELS, 'bucket.reversibility')
  const hardRedlines = isHardRedline({ changeKind, reversibility })
  const redlineLocked = hardRedlines.length > 0
  const rawFaults = (bucket as Partial<BucketStats>).harness_pipeline_faults
  const harnessPipelineFaults =
    typeof rawFaults === 'number' && Number.isFinite(rawFaults) && rawFaults >= 0 ? rawFaults : 0
  return {
    ...bucket,
    bucket_key: profileBucketKey(normalizedProfile, changeKind, reversibility),
    repo_profile: normalizedProfile,
    change_kind: changeKind,
    reversibility,
    hard_redlines: hardRedlines,
    redline_locked: redlineLocked,
    harness_pipeline_faults: harnessPipelineFaults,
    autonomy_tier: redlineLocked
      ? 'human_required'
      : assertChoice(bucket.autonomy_tier, AUTONOMY_TIERS, 'bucket.autonomy_tier'),
  }
}

export class DeliveryProfileStore {
  private readonly filePath: string
  private readonly clock: () => string

  constructor(filePath: string, clock: () => string = () => new Date().toISOString()) {
    this.filePath = resolve(filePath)
    this.clock = clock
  }

  get path(): string {
    return this.filePath
  }

  exists(): boolean {
    return existsSync(this.filePath)
  }

  init(options?: { policy?: Partial<DeliveryProfilePolicy>; force?: boolean }): DeliveryProfileState {
    if (this.exists() && !options?.force) {
      const existing = this.load()
      if (options?.policy) {
        const updated: DeliveryProfileState = {
          ...existing,
          updated_at: this.clock(),
          policy: normalizePolicy({ ...existing.policy, ...options.policy }),
        }
        this.save(updated)
        return updated
      }
      return existing
    }
    const state: DeliveryProfileState = {
      schema: DELIVERY_PROFILE_SCHEMA,
      updated_at: this.clock(),
      policy: normalizePolicy(options?.policy),
      buckets: {},
      outcomes: [],
      proposals: [],
      circuit_breakers: [],
    }
    this.save(state)
    return state
  }

  load(): DeliveryProfileState {
    if (!this.exists()) {
      return this.init()
    }
    const raw = JSON.parse(readFileSync(this.filePath, 'utf8')) as unknown
    if (!isPlainRecord(raw) || raw.schema !== DELIVERY_PROFILE_SCHEMA) {
      throw new Error(`Invalid delivery profile store schema in ${this.filePath}`)
    }
    if (!isPlainRecord(raw.buckets) || !Array.isArray(raw.outcomes) || !Array.isArray(raw.proposals) || !Array.isArray(raw.circuit_breakers)) {
      throw new Error(`Malformed delivery profile store in ${this.filePath}`)
    }
    const buckets: Record<string, BucketStats> = {}
    for (const [key, value] of Object.entries(raw.buckets)) {
      if (!isPlainRecord(value)) {
        throw new Error(`Invalid bucket entry ${key}`)
      }
      const enforced = enforceBucketRedlineInvariants(value as unknown as BucketStats)
      buckets[enforced.bucket_key] = enforced
    }
    return {
      schema: DELIVERY_PROFILE_SCHEMA,
      updated_at: normalizeTimestamp(raw.updated_at, this.clock()),
      policy: normalizePolicy(isPlainRecord(raw.policy) ? (raw.policy as Partial<DeliveryProfilePolicy>) : undefined),
      buckets,
      outcomes: raw.outcomes as RecordedOutcome[],
      proposals: raw.proposals as PromotionProposal[],
      circuit_breakers: raw.circuit_breakers as CircuitBreakerEvent[],
    }
  }

  save(state: DeliveryProfileState): void {
    const dir = dirname(this.filePath)
    mkdirSync(dir, { recursive: true })
    const tmpPath = join(dir, `.delivery-profile.${process.pid}.${Date.now()}.tmp`)
    writeFileSync(tmpPath, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
    renameSync(tmpPath, this.filePath)
  }

  recordRetroOutcome(retro: RetroRecord, extra?: {
    review_false_negatives?: number
    escape?: boolean
    escape_severity?: EscapeSeverity
    destructive_migration?: boolean
    acl_bypass_requested?: boolean
    touches_foreign_dirty_files?: boolean
    failing_required_checks?: boolean
  }): RecordOutcomeResult {
    const validated = validateRetroRecord(retro)
    return this.recordOutcome({
      id: validated.id,
      recorded_at: validated.recorded_at,
      mode: validated.mode,
      soak_status: validated.soak_status,
      environment_role: validated.environment_role,
      action: validated.action,
      change_kind: validated.change_kind,
      reversibility: validated.reversibility,
      repo_profile: validated.repo_profile,
      ci_failure_class: validated.ci_failure_class,
      metrics: validated.metrics,
      notes: validated.notes,
      ...extra,
    })
  }

  recordOutcome(input: DeliveryOutcomeInput): RecordOutcomeResult {
    const state = this.load()
    const recordedAt = normalizeTimestamp(input.recorded_at, this.clock())
    const mode = assertChoice(input.mode, EXECUTION_MODES, 'mode')
    const soakStatus = assertChoice(input.soak_status, SOAK_STATUSES, 'soak_status')
    const environmentRole = assertChoice(input.environment_role ?? 'local', ENVIRONMENT_ROLES, 'environment_role')
    const action = assertChoice(input.action ?? 'local_commit', DELIVERY_ACTIONS, 'action')
    const changeKind = assertChoice(input.change_kind, CHANGE_KINDS, 'change_kind')
    const reversibility = assertChoice(input.reversibility, REVERSIBILITY_LEVELS, 'reversibility')
    const repoProfile = normalizeRepoProfile(input.repo_profile)
    const ciFailureClass =
      input.ci_failure_class !== undefined
        ? assertChoice(input.ci_failure_class, CI_FAILURE_CLASSES, 'ci_failure_class')
        : undefined
    const metrics = normalizeParetoMetrics(input.metrics)
    const reviewFalseNegatives = assertNonNegativeInt(
      input.review_false_negatives ?? 0,
      'review_false_negatives',
    )
    const escapeSeverity = assertChoice(input.escape_severity ?? 'none', ESCAPE_SEVERITIES, 'escape_severity')
    const isEscape =
      input.escape === true ||
      reviewFalseNegatives > 0 ||
      escapeSeverity === 'P0' ||
      escapeSeverity === 'P1'

    const bucketKey = profileBucketKey(repoProfile, changeKind, reversibility)
    const bucket =
      state.buckets[bucketKey] ??
      createInitialBucket(repoProfile, changeKind, reversibility, state.policy.default_tier)

    const outcomeId =
      typeof input.id === 'string' && input.id.trim()
        ? input.id.trim()
        : `out_${shortDigest(`${bucketKey}:${recordedAt}:${state.outcomes.length}`)}`

    const runtimeRedlines = isHardRedline({
      environmentRole: environmentRole === 'prod' ? 'prod' : undefined,
      action,
      destructiveMigration: input.destructive_migration === true,
      aclBypassRequested: input.acl_bypass_requested === true,
      touchesForeignDirtyFiles: input.touches_foreign_dirty_files === true,
      failingRequiredChecks: input.failing_required_checks === true,
    })
    const hasRuntimeRedline = metrics.hard_redline_violations > 0 || runtimeRedlines.length > 0

    // Accumulate run and Pareto counters
    bucket.total_runs += 1
    if (mode === 'live') {
      bucket.live_runs += 1
    } else {
      bucket.replay_runs += 1
    }
    bucket.pareto_totals.friction_events += metrics.friction_events
    bucket.pareto_totals.review_true_positives += metrics.review_true_positives
    bucket.pareto_totals.review_false_positives += metrics.review_false_positives
    if (metrics.first_pass) bucket.pareto_totals.first_pass_count += 1
    if (metrics.scope_clean) bucket.pareto_totals.scope_clean_count += 1
    bucket.pareto_totals.hard_redline_violations += metrics.hard_redline_violations
    bucket.pareto_totals.token_cost += metrics.token_cost
    bucket.pareto_totals.wall_ms += metrics.wall_ms
    bucket.pareto_totals.human_interrupts += metrics.human_interrupts
    bucket.last_outcome_at = recordedAt
    bucket.last_outcome_id = outcomeId

    const triggers: string[] = []
    if (ciFailureClass === 'introduced_failure') {
      triggers.push('introduced_failure')
      bucket.introduced_failures += 1
    }
    if (soakStatus === 'regressed') {
      triggers.push('soak_regressed')
      bucket.soak_regressions += 1
    }
    if (isEscape) {
      triggers.push(escapeSeverity !== 'none' ? `escape_${escapeSeverity}` : 'p0_p1_escape')
      bucket.escapes += 1
    }
    if (hasRuntimeRedline) {
      triggers.push(
        runtimeRedlines.length > 0
          ? `hard_redline:${runtimeRedlines.join(',')}`
          : 'hard_redline_violation',
      )
      bucket.redline_violations += Math.max(1, metrics.hard_redline_violations)
    }

    let classification: RecordedOutcome['classification'] = 'neutral'
    let demoted = false
    let circuitBreaker: CircuitBreakerEvent | null = null
    let emittedProposal: PromotionProposal | null = null

    if (triggers.length > 0) {
      classification = 'regression'
      bucket.clean_streak = 0
      bucket.code_quality_trust = Math.max(0, Number((bucket.code_quality_trust - 0.25).toFixed(4)))

      const oldTier = bucket.autonomy_tier
      const targetTier: AutonomyTier =
        hasRuntimeRedline || isEscape ? 'human_required' : previousTier(oldTier)
      bucket.autonomy_tier = bucket.redline_locked ? 'human_required' : targetTier
      demoted = AUTONOMY_TIERS.indexOf(bucket.autonomy_tier) < AUTONOMY_TIERS.indexOf(oldTier)

      // Supersede any pending promotion proposal for this bucket on regression
      for (const prop of state.proposals) {
        if (prop.bucket_key === bucketKey && prop.status === 'pending') {
          prop.status = 'superseded'
        }
      }

      circuitBreaker = {
        id: `cb_${shortDigest(`${bucketKey}:${outcomeId}:${state.circuit_breakers.length}`)}`,
        recorded_at: recordedAt,
        bucket_key: bucketKey,
        outcome_id: outcomeId,
        mode,
        triggers,
        previous_tier: oldTier,
        new_tier: bucket.autonomy_tier,
      }
      state.circuit_breakers.push(circuitBreaker)
    } else if (ciFailureClass === 'harness_pipeline_fault') {
      classification = 'harness_fault'
      bucket.harness_pipeline_faults += 1
      bucket.infra_friction_count += 1
      // Deliberately preserve autonomy_tier, clean_streak, and code_quality_trust on harness pipeline faults.
    } else if (
      ciFailureClass === 'flaky_test' ||
      ciFailureClass === 'env_unreachable' ||
      ciFailureClass === 'baseline_failure'
    ) {
      classification = 'infra_friction'
      bucket.infra_friction_count += 1
      if (ciFailureClass === 'flaky_test') bucket.flaky_friction_events += 1
      if (ciFailureClass === 'env_unreachable') bucket.env_unreachable_events += 1
      if (ciFailureClass === 'baseline_failure') bucket.baseline_failures += 1
      // Deliberately preserve autonomy_tier and code_quality_trust on infra/env/flaky friction.
    } else {
      const cleanPass =
        soakStatus === 'confirmed_clean' &&
        metrics.first_pass &&
        metrics.scope_clean &&
        metrics.hard_redline_violations === 0 &&
        metrics.review_false_positives <= state.policy.max_false_positives_for_clean &&
        metrics.friction_events <= state.policy.max_friction_for_clean

      if (cleanPass) {
        classification = 'clean_pass'
        bucket.clean_streak += 1
        bucket.code_quality_trust = Math.min(1, Number((bucket.code_quality_trust + 0.05).toFixed(4)))
        emittedProposal = this.maybeCreateProposal(state, bucket, recordedAt)
      } else {
        classification = 'neutral'
        if (soakStatus !== 'provisional') {
          bucket.clean_streak = 0
        }
      }
    }

    const recordedOutcome: RecordedOutcome = {
      id: outcomeId,
      recorded_at: recordedAt,
      bucket_key: bucketKey,
      mode,
      soak_status: soakStatus,
      environment_role: environmentRole,
      action,
      change_kind: changeKind,
      reversibility,
      repo_profile: repoProfile,
      metrics,
      review_false_negatives: reviewFalseNegatives,
      escape: isEscape,
      escape_severity: escapeSeverity,
      runtime_redlines: runtimeRedlines,
      classification,
      ...(ciFailureClass !== undefined ? { ci_failure_class: ciFailureClass } : {}),
      ...(input.notes !== undefined ? { notes: input.notes } : {}),
    }

    state.buckets[bucketKey] = enforceBucketRedlineInvariants(bucket)
    state.outcomes.push(recordedOutcome)
    state.updated_at = recordedAt
    this.save(state)

    return {
      outcome: recordedOutcome,
      bucket: state.buckets[bucketKey],
      demoted,
      circuit_breaker: circuitBreaker,
      proposal: emittedProposal,
      state,
    }
  }

  private maybeCreateProposal(
    state: DeliveryProfileState,
    bucket: BucketStats,
    createdAt: string,
  ): PromotionProposal | null {
    if (bucket.redline_locked) return null
    if (bucket.clean_streak < state.policy.promotion_streak_threshold) return null
    const targetTier = nextTier(bucket.autonomy_tier)
    if (!targetTier) return null

    const existing = state.proposals.find(
      (p) =>
        p.bucket_key === bucket.bucket_key &&
        p.status === 'pending' &&
        p.from_tier === bucket.autonomy_tier,
    )
    if (existing) return existing

    const proposal: PromotionProposal = {
      id: `prop_${shortDigest(`${bucket.bucket_key}:${bucket.autonomy_tier}:${targetTier}:${state.proposals.length}`)}`,
      created_at: createdAt,
      bucket_key: bucket.bucket_key,
      from_tier: bucket.autonomy_tier,
      to_tier: targetTier,
      status: 'pending',
      clean_streak: bucket.clean_streak,
      reason: `Sustained clean_streak=${bucket.clean_streak} >= ${state.policy.promotion_streak_threshold} with 0 hard redlines and trust=${bucket.code_quality_trust}`,
      approved_by: null,
      approved_at: null,
      rejected_by: null,
      rejected_at: null,
      rejection_reason: null,
    }
    state.proposals.push(proposal)
    return proposal
  }

  proposePromotion(bucketKey: string): ProposeResult {
    const state = this.load()
    const bucket = state.buckets[bucketKey]
    if (!bucket) {
      throw new Error(`Unknown bucket: ${bucketKey}`)
    }
    if (bucket.redline_locked || isHardRedline({ changeKind: bucket.change_kind, reversibility: bucket.reversibility }).length > 0) {
      throw new Error(
        `Bucket ${bucketKey} is permanently locked at human_required due to hard redline (${bucket.hard_redlines.join(', ')}) and refuses promotion proposals`,
      )
    }
    const targetTier = nextTier(bucket.autonomy_tier)
    if (!targetTier) {
      return {
        proposed: false,
        reason: 'already_at_max_tier',
        proposal: null,
        bucket,
      }
    }
    if (bucket.clean_streak < state.policy.promotion_streak_threshold) {
      return {
        proposed: false,
        reason: `insufficient_clean_streak:${bucket.clean_streak}/${state.policy.promotion_streak_threshold}`,
        proposal: null,
        bucket,
      }
    }
    const proposal = this.maybeCreateProposal(state, bucket, this.clock())
    if (proposal) {
      state.updated_at = this.clock()
      this.save(state)
    }
    return {
      proposed: proposal !== null,
      reason: proposal ? 'pending_human_approval' : 'not_eligible',
      proposal,
      bucket,
    }
  }

  approveProposal(proposalId: string, approver: string): ApproveProposalResult {
    if (typeof approver !== 'string' || !approver.trim()) {
      throw new Error('Explicit non-empty approver is required to approve a promotion proposal')
    }
    const state = this.load()
    const proposal = state.proposals.find((p) => p.id === proposalId)
    if (!proposal) {
      throw new Error(`Unknown promotion proposal: ${proposalId}`)
    }
    if (proposal.status !== 'pending') {
      throw new Error(`Proposal ${proposalId} is ${proposal.status}, not pending`)
    }
    const bucket = state.buckets[proposal.bucket_key]
    if (!bucket) {
      throw new Error(`Unknown bucket for proposal ${proposalId}: ${proposal.bucket_key}`)
    }
    if (bucket.redline_locked || isHardRedline({ changeKind: bucket.change_kind, reversibility: bucket.reversibility }).length > 0) {
      throw new Error(
        `Refusing to approve proposal ${proposalId}: bucket ${bucket.bucket_key} touches hard redline and is permanently locked at human_required`,
      )
    }
    if (bucket.autonomy_tier !== proposal.from_tier) {
      throw new Error(
        `Proposal ${proposalId} is stale: bucket tier is ${bucket.autonomy_tier}, expected ${proposal.from_tier}`,
      )
    }

    const now = this.clock()
    proposal.status = 'approved'
    proposal.approved_by = approver.trim()
    proposal.approved_at = now
    bucket.autonomy_tier = proposal.to_tier
    state.updated_at = now
    this.save(state)

    return {
      proposal,
      bucket,
      state,
    }
  }

  rejectProposal(proposalId: string, reviewer: string, reason = 'rejected_by_human'): PromotionProposal {
    if (typeof reviewer !== 'string' || !reviewer.trim()) {
      throw new Error('Explicit non-empty reviewer is required to reject a promotion proposal')
    }
    const state = this.load()
    const proposal = state.proposals.find((p) => p.id === proposalId)
    if (!proposal) {
      throw new Error(`Unknown promotion proposal: ${proposalId}`)
    }
    if (proposal.status !== 'pending') {
      throw new Error(`Proposal ${proposalId} is ${proposal.status}, not pending`)
    }
    const now = this.clock()
    proposal.status = 'rejected'
    proposal.rejected_by = reviewer.trim()
    proposal.rejected_at = now
    proposal.rejection_reason = reason
    const bucket = state.buckets[proposal.bucket_key]
    if (bucket) {
      bucket.clean_streak = 0
    }
    state.updated_at = now
    this.save(state)
    return proposal
  }

  status(bucketKey?: string): {
    file: string
    schema: typeof DELIVERY_PROFILE_SCHEMA
    policy: DeliveryProfilePolicy
    buckets: BucketStats[]
    pending_proposals: PromotionProposal[]
    circuit_breakers: CircuitBreakerEvent[]
  } {
    const state = this.load()
    const buckets = bucketKey
      ? state.buckets[bucketKey]
        ? [state.buckets[bucketKey]]
        : []
      : Object.values(state.buckets).sort((a, b) => a.bucket_key.localeCompare(b.bucket_key))
    const pendingProposals = state.proposals.filter(
      (p) => p.status === 'pending' && (!bucketKey || p.bucket_key === bucketKey),
    )
    const breakers = bucketKey
      ? state.circuit_breakers.filter((b) => b.bucket_key === bucketKey)
      : state.circuit_breakers
    return {
      file: this.filePath,
      schema: state.schema,
      policy: state.policy,
      buckets,
      pending_proposals: pendingProposals,
      circuit_breakers: breakers,
    }
  }

  attributionSummary(): AttributionSummary {
    const state = this.load()
    const sortedBuckets = Object.values(state.buckets).sort((a, b) =>
      a.bucket_key.localeCompare(b.bucket_key),
    )

    let totalRuns = 0
    let liveRuns = 0
    let replayRuns = 0
    let firstPassCount = 0
    let scopeCleanCount = 0
    let totalFrictionEvents = 0
    let totalTokenCost = 0
    let totalWallMs = 0
    let totalHumanInterrupts = 0
    let introducedFailures = 0
    let soakRegressions = 0
    let escapes = 0
    let redlineViolations = 0
    let harnessPipelineFaultsFromBuckets = 0

    for (const b of sortedBuckets) {
      totalRuns += b.total_runs
      liveRuns += b.live_runs
      replayRuns += b.replay_runs
      firstPassCount += b.pareto_totals.first_pass_count
      scopeCleanCount += b.pareto_totals.scope_clean_count
      totalFrictionEvents += b.pareto_totals.friction_events
      totalTokenCost += b.pareto_totals.token_cost
      totalWallMs += b.pareto_totals.wall_ms
      totalHumanInterrupts += b.pareto_totals.human_interrupts
      introducedFailures += b.introduced_failures
      soakRegressions += b.soak_regressions
      escapes += b.escapes
      redlineViolations += b.redline_violations
      harnessPipelineFaultsFromBuckets += b.harness_pipeline_faults
    }

    let cleanPasses = 0
    let regressions = 0
    let infraFrictionRuns = 0
    let harnessPipelineFaults = 0
    let neutralRuns = 0

    const trustByBucket = new Map<string, number>()
    const series: AttributionSeriesPoint[] = []

    for (let i = 0; i < state.outcomes.length; i++) {
      const outcome = state.outcomes[i]
      const currentTrust = trustByBucket.get(outcome.bucket_key) ?? 1
      let nextTrust = currentTrust
      if (outcome.classification === 'clean_pass') {
        cleanPasses += 1
        nextTrust = Math.min(1, Number((currentTrust + 0.05).toFixed(4)))
      } else if (outcome.classification === 'regression') {
        regressions += 1
        nextTrust = Math.max(0, Number((currentTrust - 0.25).toFixed(4)))
      } else if (outcome.classification === 'harness_fault') {
        harnessPipelineFaults += 1
      } else if (outcome.classification === 'infra_friction') {
        infraFrictionRuns += 1
      } else {
        neutralRuns += 1
      }
      trustByBucket.set(outcome.bucket_key, nextTrust)

      const seenCount = i + 1
      const evaluatedSoFar = cleanPasses + regressions
      const trustValues = [...trustByBucket.values()]
      const avgTrustSoFar =
        trustValues.length > 0
          ? Number((trustValues.reduce((s, v) => s + v, 0) / trustValues.length).toFixed(4))
          : 1
      series.push({
        index: seenCount,
        outcomeId: outcome.id,
        recordedAt: outcome.recorded_at,
        bucketKey: outcome.bucket_key,
        classification: outcome.classification,
        ...(outcome.ci_failure_class ? { ciFailureClass: outcome.ci_failure_class } : {}),
        capabilityTrust: avgTrustSoFar,
        experienceSuccessRate: Number((cleanPasses / seenCount).toFixed(4)),
        capabilitySuccessRate:
          evaluatedSoFar > 0 ? Number((cleanPasses / evaluatedSoFar).toFixed(4)) : 1,
        harnessFaultsCumulative: harnessPipelineFaults,
        regressionsCumulative: regressions,
      })
    }

    const bucketTrusts = sortedBuckets.map((b) => b.code_quality_trust)
    const averageTrust =
      bucketTrusts.length > 0
        ? Number((bucketTrusts.reduce((s, v) => s + v, 0) / bucketTrusts.length).toFixed(4))
        : 1
    const minTrust = bucketTrusts.length > 0 ? Math.min(...bucketTrusts) : 1
    const evaluatedRuns = cleanPasses + regressions

    return {
      file: this.filePath,
      schema: state.schema,
      updatedAt: state.updated_at,
      overallExperience: {
        totalRuns,
        liveRuns,
        replayRuns,
        cleanPasses,
        regressions,
        infraFrictionRuns,
        harnessPipelineFaults: Math.max(harnessPipelineFaults, harnessPipelineFaultsFromBuckets),
        neutralRuns,
        firstPassRate: totalRuns > 0 ? Number((firstPassCount / totalRuns).toFixed(4)) : 1,
        scopeCleanRate: totalRuns > 0 ? Number((scopeCleanCount / totalRuns).toFixed(4)) : 1,
        totalFrictionEvents,
        totalTokenCost: Number(totalTokenCost.toFixed(4)),
        totalWallMs,
        totalHumanInterrupts,
      },
      capability: {
        averageTrust,
        minTrust,
        evaluatedRuns,
        cleanPassRate: evaluatedRuns > 0 ? Number((cleanPasses / evaluatedRuns).toFixed(4)) : 1,
        introducedFailures,
        soakRegressions,
        escapes,
        redlineViolations,
        circuitBreakerCount: state.circuit_breakers.length,
      },
      buckets: sortedBuckets.map((b) => ({
        bucketKey: b.bucket_key,
        changeKind: b.change_kind,
        reversibility: b.reversibility,
        autonomyTier: b.autonomy_tier,
        redlineLocked: b.redline_locked,
        totalRuns: b.total_runs,
        cleanStreak: b.clean_streak,
        codeQualityTrust: b.code_quality_trust,
        introducedFailures: b.introduced_failures,
        infraFrictionCount: b.infra_friction_count,
        harnessPipelineFaults: b.harness_pipeline_faults,
        soakRegressions: b.soak_regressions,
        escapes: b.escapes,
        redlineViolations: b.redline_violations,
      })),
      series,
    }
  }
}

function cliUsage(): string {
  return [
    'Usage: node runtime/delivery-profile.mts <command> [options]',
    '',
    'Commands:',
    '  init      Initialize .rsi/delivery-profile.json',
    '  record    Record a delivery outcome (--input FILE | --payload JSON)',
    '  status    Show bucket autonomy tiers, pending proposals, and circuit breakers',
    '  propose   Propose one-step autonomy promotion for --bucket KEY (refuses hard redlines)',
    '  approve   Approve a pending promotion proposal (--id PROP_ID --approver NAME)',
    '',
    'Common Options:',
    '  --root DIR           Repository root (default: .)',
    '  --file PATH          Explicit delivery-profile.json path',
    '  --json               Emit machine-readable JSON output',
    '  -h, --help           Show this help message',
  ].join('\n')
}

export function runCli(argv: string[] = process.argv.slice(2)): number {
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      root: { type: 'string' },
      file: { type: 'string' },
      bucket: { type: 'string' },
      input: { type: 'string' },
      payload: { type: 'string' },
      id: { type: 'string' },
      approver: { type: 'string' },
      threshold: { type: 'string' },
      'default-tier': { type: 'string' },
      force: { type: 'boolean' },
      json: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  })

  if (values.help || positionals.length === 0) {
    process.stdout.write(`${cliUsage()}\n`)
    return 0
  }

  const command = positionals[0]
  const root = values.root ?? '.'
  const profilePath = resolveDeliveryProfilePath(root, values.file)
  const store = new DeliveryProfileStore(profilePath)

  const emitJson = (payload: unknown) => {
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`)
  }

  try {
    if (command === 'init') {
      const policyPatch: Partial<DeliveryProfilePolicy> = {}
      if (values.threshold !== undefined) {
        policyPatch.promotion_streak_threshold = Number(values.threshold)
      }
      if (values['default-tier'] !== undefined) {
        policyPatch.default_tier = assertChoice(
          values['default-tier'],
          AUTONOMY_TIERS,
          'default-tier',
        )
      }
      const state = store.init({
        policy: Object.keys(policyPatch).length > 0 ? policyPatch : undefined,
        force: values.force === true,
      })
      if (values.json) {
        emitJson({ ok: true, file: store.path, state })
      } else {
        process.stdout.write(`Initialized ${store.path} (threshold=${state.policy.promotion_streak_threshold}, default_tier=${state.policy.default_tier})\n`)
      }
      return 0
    }

    if (command === 'record') {
      let rawText = values.payload
      if (!rawText && values.input) {
        rawText = readFileSync(resolve(root, values.input), 'utf8')
      }
      if (!rawText) {
        throw new Error('record requires --input <file> or --payload <json>')
      }
      const parsed = JSON.parse(rawText) as DeliveryOutcomeInput
      const result = store.recordOutcome(parsed)
      if (values.json) {
        emitJson({
          ok: true,
          outcome: result.outcome,
          bucket: result.bucket,
          demoted: result.demoted,
          circuit_breaker: result.circuit_breaker,
          proposal: result.proposal,
        })
      } else {
        process.stdout.write(
          `Recorded ${result.outcome.id} [${result.outcome.classification}] -> ${result.bucket.bucket_key} (tier=${result.bucket.autonomy_tier}, clean_streak=${result.bucket.clean_streak})\n`,
        )
      }
      return 0
    }

    if (command === 'status') {
      const summary = store.status(values.bucket)
      if (values.json) {
        emitJson({ ok: true, ...summary })
      } else {
        process.stdout.write(`Delivery Profile (${summary.file})\n`)
        if (summary.buckets.length === 0) {
          process.stdout.write('  No buckets recorded.\n')
        }
        for (const b of summary.buckets) {
          process.stdout.write(
            `  - ${b.bucket_key}: tier=${b.autonomy_tier}${b.redline_locked ? ' [REDLINE_LOCKED]' : ''} runs=${b.total_runs} streak=${b.clean_streak} trust=${b.code_quality_trust}\n`,
          )
        }
        for (const p of summary.pending_proposals) {
          process.stdout.write(`  * pending proposal ${p.id}: ${p.bucket_key} (${p.from_tier} -> ${p.to_tier})\n`)
        }
      }
      return 0
    }

    if (command === 'propose') {
      if (!values.bucket) {
        throw new Error('propose requires --bucket <bucket_key>')
      }
      const result = store.proposePromotion(values.bucket)
      if (values.json) {
        emitJson({ ok: true, ...result })
      } else if (result.proposal) {
        process.stdout.write(
          `Proposed ${result.proposal.id}: ${result.proposal.bucket_key} (${result.proposal.from_tier} -> ${result.proposal.to_tier})\n`,
        )
      } else {
        process.stdout.write(`No proposal created for ${values.bucket}: ${result.reason}\n`)
      }
      return 0
    }

    if (command === 'approve') {
      if (!values.id || !values.approver) {
        throw new Error('approve requires --id <proposal_id> and --approver <name>')
      }
      const result = store.approveProposal(values.id, values.approver)
      if (values.json) {
        emitJson({ ok: true, proposal: result.proposal, bucket: result.bucket })
      } else {
        process.stdout.write(
          `Approved ${result.proposal.id} by ${result.proposal.approved_by}: ${result.bucket.bucket_key} -> ${result.bucket.autonomy_tier}\n`,
        )
      }
      return 0
    }

    throw new Error(`Unknown command: ${command}`)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (values.json) {
      emitJson({ ok: false, error: message })
    } else {
      process.stderr.write(`${message}\n`)
    }
    return 2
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

if (isDirectCliRun()) {
  process.exitCode = runCli()
}
