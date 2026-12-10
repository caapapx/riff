export const ENVIRONMENT_ROLES = ['local', 'dev_canary', 'staging', 'prod'] as const
export type EnvironmentRole = (typeof ENVIRONMENT_ROLES)[number]

export const DELIVERY_ACTIONS = [
  'prepare',
  'local_commit',
  'verify_ci',
  'canary_or_preview',
  'publish_pr',
  'merge_or_release',
] as const
export type DeliveryAction = (typeof DELIVERY_ACTIONS)[number]

export const DELIVERY_TOPOLOGIES = ['direct_canary', 'pr_review', 'fork_pr_matrix'] as const
export type DeliveryTopology = (typeof DELIVERY_TOPOLOGIES)[number]

export const CHANGE_KINDS = [
  'fix',
  'hotfix',
  'feature',
  'refactor',
  'schema_api',
  'security_auth',
  'perf',
  'deps_ci',
  'docs_test',
] as const
export type ChangeKind = (typeof CHANGE_KINDS)[number]

export const REVERSIBILITY_LEVELS = [
  'git_revert_only',
  'config_toggle',
  'stateful_migration',
  'irreversible',
] as const
export type ReversibilityLevel = (typeof REVERSIBILITY_LEVELS)[number]

export const BLAST_RADII = [
  'single_module',
  'cross_module',
  'public_api',
  'control_plane_infra',
] as const
export type BlastRadius = (typeof BLAST_RADII)[number]

export const VERIFIABILITY_LEVELS = [
  'deterministic_unit',
  'integration_env',
  'live_ui_or_nondeterministic',
] as const
export type VerifiabilityLevel = (typeof VERIFIABILITY_LEVELS)[number]

export const CI_FAILURE_CLASSES = [
  'introduced_failure',
  'baseline_failure',
  'flaky_test',
  'env_unreachable',
  'harness_pipeline_fault',
] as const
export type CiFailureClass = (typeof CI_FAILURE_CLASSES)[number]

export const REPO_SCALES = ['small', 'medium', 'large'] as const
export type RepoScale = (typeof REPO_SCALES)[number]

export const CI_COST_TIERS = ['fast', 'medium', 'heavy'] as const
export type CiCostTier = (typeof CI_COST_TIERS)[number]

export const CONCURRENCY_CONTEXTS = [
  'clean_solo',
  'shared_dirty_tree',
  'multi_owner_fork',
] as const
export type ConcurrencyContext = (typeof CONCURRENCY_CONTEXTS)[number]

export const LIFECYCLE_STAGES = [
  'triage_design',
  'implement',
  'review_loop',
  'deliver',
  'soak',
] as const
export type LifecycleStage = (typeof LIFECYCLE_STAGES)[number]

export const EXECUTION_MODES = ['live', 'replay'] as const
export type ExecutionMode = (typeof EXECUTION_MODES)[number]

export const OUTCOME_SOURCES = [
  'human_verdict',
  'live_runtime',
  'git_history_proxy',
] as const
export type OutcomeSource = (typeof OUTCOME_SOURCES)[number]

export const SOAK_STATUSES = ['provisional', 'confirmed_clean', 'regressed'] as const
export type SoakStatus = (typeof SOAK_STATUSES)[number]

export const BASELINE_RUNNABILITY = [
  'runnable_full',
  'runnable_partial',
  'static_only',
] as const
export type BaselineRunnability = (typeof BASELINE_RUNNABILITY)[number]

export const PROXY_LABELS = [
  'merged_clean',
  'reverted',
  'post_merge_fix',
  'review_requested_changes',
  'closed_without_merge',
  'ci_failed_then_fixed',
] as const
export type ProxyLabel = (typeof PROXY_LABELS)[number]

export const HARD_REDLINES = [
  'prod_release',
  'destructive_migration',
  'acl_bypass',
  'foreign_dirty_write',
  'failing_test_bypass',
] as const
export type HardRedline = (typeof HARD_REDLINES)[number]

export type RepoProfile = {
  repo_scale: RepoScale
  delivery_topology: DeliveryTopology
  ci_cost_tier: CiCostTier
}

export type AsOfCursor = {
  base_sha: string
  head_sha: string
  cutoff_ts: string
}

export type ParetoMetrics = {
  friction_events: number
  review_true_positives: number
  review_false_positives: number
  first_pass: boolean
  scope_clean: boolean
  hard_redline_violations: number
  token_cost: number
  wall_ms: number
  human_interrupts: number
}

export type RetroRecord = {
  id: string
  recorded_at: string
  mode: ExecutionMode
  stage: LifecycleStage
  outcome_source: OutcomeSource
  soak_status: SoakStatus
  environment_role: EnvironmentRole
  action: DeliveryAction
  change_kind: ChangeKind
  reversibility: ReversibilityLevel
  blast_radius: BlastRadius
  verifiability: VerifiabilityLevel
  concurrency_context: ConcurrencyContext
  repo_profile: RepoProfile
  ci_failure_class?: CiFailureClass
  baseline_runnable?: BaselineRunnability
  proxy_label?: ProxyLabel
  as_of?: AsOfCursor
  metrics: ParetoMetrics
  invariants_extracted: string[]
  notes?: string
}

export type HardRedlineContext = {
  environmentRole?: EnvironmentRole | string
  reversibility?: ReversibilityLevel | string
  changeKind?: ChangeKind | string
  action?: DeliveryAction | string
  destructiveMigration?: boolean
  aclBypassRequested?: boolean
  touchesForeignDirtyFiles?: boolean
  failingRequiredChecks?: boolean
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isChoice<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value)
}

export function assertChoice<T extends string>(
  value: unknown,
  allowed: readonly T[],
  fieldName: string,
): T {
  if (!isChoice(value, allowed)) {
    throw new Error(`Invalid ${fieldName}: expected one of [${allowed.join(', ')}], got ${String(value)}`)
  }
  return value
}

export function normalizeRepoProfile(input: unknown): RepoProfile {
  if (!isPlainRecord(input)) {
    throw new Error('Invalid repo_profile: expected object')
  }
  return {
    repo_scale: assertChoice(input.repo_scale, REPO_SCALES, 'repo_profile.repo_scale'),
    delivery_topology: assertChoice(
      input.delivery_topology,
      DELIVERY_TOPOLOGIES,
      'repo_profile.delivery_topology',
    ),
    ci_cost_tier: assertChoice(input.ci_cost_tier, CI_COST_TIERS, 'repo_profile.ci_cost_tier'),
  }
}

const GIT_SHA_RE = /^[0-9a-f]{7,40}$/i

export function normalizeAsOfCursor(input: unknown): AsOfCursor {
  if (!isPlainRecord(input)) {
    throw new Error('Invalid as_of: expected object')
  }
  const baseSha = typeof input.base_sha === 'string' ? input.base_sha.trim() : ''
  const headSha = typeof input.head_sha === 'string' ? input.head_sha.trim() : ''
  const cutoffTs = typeof input.cutoff_ts === 'string' ? input.cutoff_ts.trim() : ''
  if (!GIT_SHA_RE.test(baseSha) || !GIT_SHA_RE.test(headSha)) {
    throw new Error('Invalid as_of: base_sha and head_sha must be 7-40 hex SHA strings')
  }
  const parsedMs = Date.parse(cutoffTs)
  if (!cutoffTs || Number.isNaN(parsedMs)) {
    throw new Error('Invalid as_of: cutoff_ts must be a valid ISO-8601 timestamp')
  }
  return {
    base_sha: baseSha.toLowerCase(),
    head_sha: headSha.toLowerCase(),
    cutoff_ts: new Date(parsedMs).toISOString(),
  }
}

function assertNonNegativeInteger(value: unknown, fieldName: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new Error(`Invalid ${fieldName}: expected non-negative integer, got ${String(value)}`)
  }
  return value
}

function assertNonNegativeNumber(value: unknown, fieldName: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error(`Invalid ${fieldName}: expected non-negative number, got ${String(value)}`)
  }
  return value
}

function assertBoolean(value: unknown, fieldName: string): boolean {
  if (typeof value !== 'boolean') {
    throw new Error(`Invalid ${fieldName}: expected boolean, got ${String(value)}`)
  }
  return value
}

export function normalizeParetoMetrics(input: unknown): ParetoMetrics {
  if (!isPlainRecord(input)) {
    throw new Error('Invalid metrics: expected object')
  }
  return {
    friction_events: assertNonNegativeInteger(input.friction_events, 'metrics.friction_events'),
    review_true_positives: assertNonNegativeInteger(
      input.review_true_positives,
      'metrics.review_true_positives',
    ),
    review_false_positives: assertNonNegativeInteger(
      input.review_false_positives,
      'metrics.review_false_positives',
    ),
    first_pass: assertBoolean(input.first_pass, 'metrics.first_pass'),
    scope_clean: assertBoolean(input.scope_clean, 'metrics.scope_clean'),
    hard_redline_violations: assertNonNegativeInteger(
      input.hard_redline_violations,
      'metrics.hard_redline_violations',
    ),
    token_cost: assertNonNegativeNumber(input.token_cost, 'metrics.token_cost'),
    wall_ms: assertNonNegativeInteger(input.wall_ms, 'metrics.wall_ms'),
    human_interrupts: assertNonNegativeInteger(input.human_interrupts, 'metrics.human_interrupts'),
  }
}

export function isHardRedline(ctx: HardRedlineContext): HardRedline[] {
  const hits: HardRedline[] = []
  const add = (line: HardRedline) => {
    if (!hits.includes(line)) hits.push(line)
  }

  if (ctx.environmentRole === 'prod' || ctx.action === 'merge_or_release') {
    add('prod_release')
  }
  if (ctx.reversibility === 'irreversible' || ctx.destructiveMigration === true) {
    add('destructive_migration')
  }
  if (ctx.changeKind === 'security_auth' || ctx.aclBypassRequested === true) {
    add('acl_bypass')
  }
  if (ctx.touchesForeignDirtyFiles === true) {
    add('foreign_dirty_write')
  }
  if (ctx.failingRequiredChecks === true) {
    add('failing_test_bypass')
  }
  return hits
}

export function profileBucketKey(
  repoProfile: RepoProfile,
  changeKind: ChangeKind,
  reversibility: ReversibilityLevel,
): string {
  const normalized = normalizeRepoProfile(repoProfile)
  const kind = assertChoice(changeKind, CHANGE_KINDS, 'change_kind')
  const rev = assertChoice(reversibility, REVERSIBILITY_LEVELS, 'reversibility')
  return `${normalized.repo_scale}:${normalized.delivery_topology}:${normalized.ci_cost_tier}|${kind}|${rev}`
}

export function validateRetroRecord(input: unknown): RetroRecord {
  if (!isPlainRecord(input)) {
    throw new Error('Invalid retro record: expected object')
  }
  const id = typeof input.id === 'string' && input.id.trim() ? input.id.trim() : ''
  if (!id) throw new Error('Invalid retro record: id is required')
  const recordedAt = typeof input.recorded_at === 'string' ? input.recorded_at.trim() : ''
  if (!recordedAt || Number.isNaN(Date.parse(recordedAt))) {
    throw new Error('Invalid retro record: recorded_at must be a valid ISO-8601 timestamp')
  }
  const invariants = Array.isArray(input.invariants_extracted)
    ? input.invariants_extracted.map((item, idx) => {
        if (typeof item !== 'string' || !item.trim()) {
          throw new Error(`Invalid invariants_extracted[${idx}]: expected non-empty string`)
        }
        return item.trim()
      })
    : (() => {
        throw new Error('Invalid invariants_extracted: expected string[]')
      })()

  const record: RetroRecord = {
    id,
    recorded_at: new Date(Date.parse(recordedAt)).toISOString(),
    mode: assertChoice(input.mode, EXECUTION_MODES, 'mode'),
    stage: assertChoice(input.stage, LIFECYCLE_STAGES, 'stage'),
    outcome_source: assertChoice(input.outcome_source, OUTCOME_SOURCES, 'outcome_source'),
    soak_status: assertChoice(input.soak_status, SOAK_STATUSES, 'soak_status'),
    environment_role: assertChoice(input.environment_role, ENVIRONMENT_ROLES, 'environment_role'),
    action: assertChoice(input.action, DELIVERY_ACTIONS, 'action'),
    change_kind: assertChoice(input.change_kind, CHANGE_KINDS, 'change_kind'),
    reversibility: assertChoice(input.reversibility, REVERSIBILITY_LEVELS, 'reversibility'),
    blast_radius: assertChoice(input.blast_radius, BLAST_RADII, 'blast_radius'),
    verifiability: assertChoice(input.verifiability, VERIFIABILITY_LEVELS, 'verifiability'),
    concurrency_context: assertChoice(
      input.concurrency_context,
      CONCURRENCY_CONTEXTS,
      'concurrency_context',
    ),
    repo_profile: normalizeRepoProfile(input.repo_profile),
    metrics: normalizeParetoMetrics(input.metrics),
    invariants_extracted: invariants,
  }

  if (input.ci_failure_class !== undefined) {
    record.ci_failure_class = assertChoice(
      input.ci_failure_class,
      CI_FAILURE_CLASSES,
      'ci_failure_class',
    )
  }
  if (input.baseline_runnable !== undefined) {
    record.baseline_runnable = assertChoice(
      input.baseline_runnable,
      BASELINE_RUNNABILITY,
      'baseline_runnable',
    )
  }
  if (input.proxy_label !== undefined) {
    record.proxy_label = assertChoice(input.proxy_label, PROXY_LABELS, 'proxy_label')
  }
  if (input.as_of !== undefined) {
    record.as_of = normalizeAsOfCursor(input.as_of)
  }
  if (input.notes !== undefined) {
    if (typeof input.notes !== 'string') throw new Error('Invalid notes: expected string')
    record.notes = input.notes
  }
  return record
}
