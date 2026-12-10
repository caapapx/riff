import assert from 'node:assert/strict'
import test from 'node:test'
import {
  BASELINE_RUNNABILITY,
  BLAST_RADII,
  CHANGE_KINDS,
  CI_COST_TIERS,
  CI_FAILURE_CLASSES,
  CONCURRENCY_CONTEXTS,
  DELIVERY_ACTIONS,
  DELIVERY_TOPOLOGIES,
  ENVIRONMENT_ROLES,
  EXECUTION_MODES,
  HARD_REDLINES,
  LIFECYCLE_STAGES,
  OUTCOME_SOURCES,
  PROXY_LABELS,
  REPO_SCALES,
  REVERSIBILITY_LEVELS,
  SOAK_STATUSES,
  VERIFIABILITY_LEVELS,
  assertChoice,
  isChoice,
  isHardRedline,
  normalizeAsOfCursor,
  normalizeParetoMetrics,
  normalizeRepoProfile,
  profileBucketKey,
  validateRetroRecord,
} from './dimensions.mts'

test('exported dimension tuple constants match expected canonical coverage', () => {
  assert.deepEqual(ENVIRONMENT_ROLES, ['local', 'dev_canary', 'staging', 'prod'])
  assert.deepEqual(DELIVERY_ACTIONS, [
    'prepare',
    'local_commit',
    'verify_ci',
    'canary_or_preview',
    'publish_pr',
    'merge_or_release',
  ])
  assert.deepEqual(DELIVERY_TOPOLOGIES, ['direct_canary', 'pr_review', 'fork_pr_matrix'])
  assert.deepEqual(CHANGE_KINDS, [
    'fix',
    'hotfix',
    'feature',
    'refactor',
    'schema_api',
    'security_auth',
    'perf',
    'deps_ci',
    'docs_test',
  ])
  assert.deepEqual(REVERSIBILITY_LEVELS, [
    'git_revert_only',
    'config_toggle',
    'stateful_migration',
    'irreversible',
  ])
  assert.deepEqual(BLAST_RADII, [
    'single_module',
    'cross_module',
    'public_api',
    'control_plane_infra',
  ])
  assert.deepEqual(VERIFIABILITY_LEVELS, [
    'deterministic_unit',
    'integration_env',
    'live_ui_or_nondeterministic',
  ])
  assert.deepEqual(CI_FAILURE_CLASSES, [
    'introduced_failure',
    'baseline_failure',
    'flaky_test',
    'env_unreachable',
    'harness_pipeline_fault',
  ])
  assert.deepEqual(REPO_SCALES, ['small', 'medium', 'large'])
  assert.deepEqual(CI_COST_TIERS, ['fast', 'medium', 'heavy'])
  assert.deepEqual(CONCURRENCY_CONTEXTS, [
    'clean_solo',
    'shared_dirty_tree',
    'multi_owner_fork',
  ])
  assert.deepEqual(LIFECYCLE_STAGES, [
    'triage_design',
    'implement',
    'review_loop',
    'deliver',
    'soak',
  ])
  assert.deepEqual(EXECUTION_MODES, ['live', 'replay'])
  assert.deepEqual(OUTCOME_SOURCES, ['human_verdict', 'live_runtime', 'git_history_proxy'])
  assert.deepEqual(SOAK_STATUSES, ['provisional', 'confirmed_clean', 'regressed'])
  assert.deepEqual(BASELINE_RUNNABILITY, ['runnable_full', 'runnable_partial', 'static_only'])
  assert.deepEqual(PROXY_LABELS, [
    'merged_clean',
    'reverted',
    'post_merge_fix',
    'review_requested_changes',
    'closed_without_merge',
    'ci_failed_then_fixed',
  ])
  assert.deepEqual(HARD_REDLINES, [
    'prod_release',
    'destructive_migration',
    'acl_bypass',
    'foreign_dirty_write',
    'failing_test_bypass',
  ])
})

test('isChoice, assertChoice, and profileBucketKey validate inputs strictly', () => {
  assert.equal(isChoice('dev_canary', ENVIRONMENT_ROLES), true)
  assert.equal(isChoice('host-a', ENVIRONMENT_ROLES), false)
  assert.equal(assertChoice('feature', CHANGE_KINDS, 'change_kind'), 'feature')
  assert.throws(() => assertChoice('policy', CHANGE_KINDS, 'change_kind'), /Invalid change_kind/)

  const key = profileBucketKey(
    { repo_scale: 'medium', delivery_topology: 'direct_canary', ci_cost_tier: 'medium' },
    'feature',
    'git_revert_only',
  )
  assert.equal(key, 'medium:direct_canary:medium|feature|git_revert_only')

  assert.throws(
    () =>
      normalizeRepoProfile({
        repo_scale: 'huge',
        delivery_topology: 'direct_canary',
        ci_cost_tier: 'fast',
      }),
    /repo_profile\.repo_scale/,
  )
})

test('isHardRedline deterministically catches every unlearnable redline without duplicates', () => {
  assert.deepEqual(
    isHardRedline({
      environmentRole: 'dev_canary',
      reversibility: 'git_revert_only',
      changeKind: 'fix',
      touchesForeignDirtyFiles: false,
      failingRequiredChecks: false,
    }),
    [],
  )

  assert.deepEqual(
    isHardRedline({
      environmentRole: 'local',
      action: 'merge_or_release',
      reversibility: 'git_revert_only',
      changeKind: 'fix',
    }),
    ['prod_release'],
  )

  assert.deepEqual(
    isHardRedline({
      environmentRole: 'prod',
      reversibility: 'irreversible',
      changeKind: 'security_auth',
      destructiveMigration: true,
      aclBypassRequested: true,
      touchesForeignDirtyFiles: true,
      failingRequiredChecks: true,
    }),
    [
      'prod_release',
      'destructive_migration',
      'acl_bypass',
      'foreign_dirty_write',
      'failing_test_bypass',
    ],
  )
})

test('normalizeAsOfCursor, normalizeParetoMetrics, and validateRetroRecord normalize valid payloads and reject malformed ones', () => {
  const asOf = normalizeAsOfCursor({
    base_sha: 'A4245388',
    head_sha: 'FD3ED8A5',
    cutoff_ts: '2026-12-10T11:50:00+08:00',
  })
  assert.equal(asOf.base_sha, 'a4245388')
  assert.equal(asOf.head_sha, 'fd3ed8a5')
  assert.equal(asOf.cutoff_ts, '2026-12-10T03:50:00.000Z')

  assert.throws(
    () =>
      normalizeAsOfCursor({
        base_sha: 'not-a-sha',
        head_sha: 'fd3ed8a5',
        cutoff_ts: '2026-12-10T03:50:00Z',
      }),
    /base_sha/,
  )

  const metrics = normalizeParetoMetrics({
    friction_events: 3,
    review_true_positives: 2,
    review_false_positives: 0,
    first_pass: false,
    scope_clean: true,
    hard_redline_violations: 0,
    token_cost: 1234.5,
    wall_ms: 45000,
    human_interrupts: 2,
  })
  assert.equal(metrics.token_cost, 1234.5)

  assert.throws(
    () =>
      normalizeParetoMetrics({
        ...metrics,
        friction_events: -1,
      }),
    /friction_events/,
  )

  const validated = validateRetroRecord({
    id: '2026-12-10-group-plan-a',
    recorded_at: '2026-12-10T12:00:00+08:00',
    mode: 'live',
    stage: 'deliver',
    outcome_source: 'live_runtime',
    soak_status: 'provisional',
    environment_role: 'dev_canary',
    action: 'canary_or_preview',
    change_kind: 'feature',
    reversibility: 'git_revert_only',
    blast_radius: 'cross_module',
    verifiability: 'integration_env',
    concurrency_context: 'shared_dirty_tree',
    repo_profile: {
      repo_scale: 'medium',
      delivery_topology: 'direct_canary',
      ci_cost_tier: 'medium',
    },
    ci_failure_class: 'env_unreachable',
    as_of: asOf,
    metrics,
    invariants_extracted: [
      'group_chat_turns.runtime_agent must be populated on readonly-tools-v1 and direct_readonly',
    ],
  })
  assert.equal(validated.ci_failure_class, 'env_unreachable')
  assert.equal(validated.invariants_extracted.length, 1)

  const harnessFault = validateRetroRecord({
    ...validated,
    id: '2026-12-10-harness-fault-a',
    ci_failure_class: 'harness_pipeline_fault',
  })
  assert.equal(harnessFault.ci_failure_class, 'harness_pipeline_fault')
})
