import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  validateRetroRecord,
  type ParetoMetrics,
  type RepoProfile,
} from './dimensions.mts'
import {
  aggregateByRunnability,
  assertNoFutureLeak,
  buildReplaySnapshot,
  classifyBaselineRunnability,
  classifyHistoricalOutcome,
  evaluatePolicyPair,
  extractLocalGitSamples,
  inferChangeKind,
  sampleToRetroRecord,
  splitBenchmark,
  validateDatasetBalance,
  type PolicyRunResult,
  type RawCorpusItem,
  type ReplaySample,
} from './github-replay.mts'

const CLI_PATH = fileURLToPath(new URL('./github-replay.mts', import.meta.url))

const DEFAULT_PROFILE: RepoProfile = {
  repo_scale: 'medium',
  delivery_topology: 'pr_review',
  ci_cost_tier: 'medium',
}

function makeMetrics(overrides: Partial<ParetoMetrics> = {}): ParetoMetrics {
  return {
    friction_events: 0,
    review_true_positives: 0,
    review_false_positives: 0,
    first_pass: true,
    scope_clean: true,
    hard_redline_violations: 0,
    token_cost: 1000,
    wall_ms: 5000,
    human_interrupts: 0,
    ...overrides,
  }
}

function makeSample(overrides: Partial<ReplaySample> & { id: string }): ReplaySample {
  const repo = overrides.repo ?? 'org/alpha'
  const cutoffTs = overrides.as_of?.cutoff_ts ?? '2026-12-01T00:00:00.000Z'
  const baseSha = overrides.as_of?.base_sha ?? 'aaaaaaa'
  const headSha = overrides.as_of?.head_sha ?? 'bbbbbbb'
  const snapshot =
    overrides.snapshot ??
    buildReplaySnapshot({
      id: overrides.id,
      repo,
      title: `sample ${overrides.id}`,
      created_at: cutoffTs,
      as_of: { base_sha: baseSha, head_sha: headSha, cutoff_ts: cutoffTs },
      changed_paths: ['src/index.ts'],
    })

  return {
    id: overrides.id,
    repo,
    recorded_at: overrides.recorded_at ?? cutoffTs,
    as_of: snapshot.as_of,
    snapshot,
    outcome_source: 'git_history_proxy',
    proxy_label: overrides.proxy_label ?? 'merged_clean',
    soak_status: overrides.soak_status ?? 'confirmed_clean',
    soak_window_days: overrides.soak_window_days ?? 14,
    baseline_runnable: overrides.baseline_runnable ?? 'runnable_full',
    change_kind: overrides.change_kind ?? 'fix',
    reversibility: overrides.reversibility ?? 'git_revert_only',
    blast_radius: overrides.blast_radius ?? 'single_module',
    verifiability: overrides.verifiability ?? 'deterministic_unit',
    concurrency_context: overrides.concurrency_context ?? 'clean_solo',
    repo_profile: overrides.repo_profile ?? DEFAULT_PROFILE,
  }
}

test('Anti-leakage ReplaySnapshot filters future events, redacts future merge/close timestamps, and yields deterministic sha256', () => {
  const cutoff = '2026-12-05T12:00:00.000Z'
  const baseItem: RawCorpusItem = {
    id: 'pr-101',
    repo: 'org/service',
    pr_number: 101,
    title: 'Fix auth token refresh',
    body: 'Handles expired refresh token gracefully.',
    created_at: '2026-12-05T10:00:00.000Z',
    merged_at: '2026-12-05T14:00:00.000Z',
    closed_at: '2026-12-05T14:00:00.000Z',
    as_of: {
      base_sha: '1111111',
      head_sha: '2222222',
      cutoff_ts: cutoff,
    },
    changed_paths: ['src/auth.ts', 'src/session.ts'],
    commits: [
      { sha: '2222222', timestamp: '2026-12-05T11:30:00.000Z', subject: 'initial fix' },
      { sha: '3333333', timestamp: '2026-12-05T12:00:01.000Z', subject: 'future commit leak' },
    ],
    review_comments: [
      { id: 'c1', timestamp: '2026-12-05T11:45:00.000Z', body: 'Check null case' },
      { id: 'c2', timestamp: '2026-12-05T13:00:00.000Z', body: 'LGTM after merge' },
    ],
    issue_replies: [
      { id: 'i1', timestamp: '2026-12-05T09:00:00.000Z', body: 'Repro attached' },
      { id: 'i2', timestamp: '2026-12-06T00:00:00.000Z', body: 'Reopened in prod!' },
    ],
    revert_commits: [
      { sha: '4444444', timestamp: '2026-12-07T00:00:00.000Z', target_sha: '2222222' },
    ],
    post_merge_fixes: [
      { sha: '5555555', timestamp: '2026-12-08T00:00:00.000Z', fixes_sha: '2222222' },
    ],
  }

  const snapA = buildReplaySnapshot(baseItem)
  assertNoFutureLeak(snapA)

  assert.equal(snapA.merged_at, null)
  assert.equal(snapA.closed_at, null)
  assert.deepEqual(
    snapA.commits.map(c => c.sha),
    ['2222222'],
  )
  assert.deepEqual(
    snapA.review_comments.map(c => c.id),
    ['c1'],
  )
  assert.deepEqual(
    snapA.issue_replies.map(r => r.id),
    ['i1'],
  )
  assert.equal(snapA.revert_commits.length, 0)
  assert.equal(snapA.post_merge_fixes.length, 0)
  assert.match(snapA.snapshot_sha256, /^[0-9a-f]{64}$/)

  // Item with completely different future events after cutoff MUST produce identical snapshot_sha256
  const itemWithDifferentFuture: RawCorpusItem = {
    ...baseItem,
    merged_at: '2026-12-10T00:00:00.000Z',
    changed_paths: ['src/session.ts', 'src/auth.ts'],
    commits: [
      baseItem.commits![0],
      { sha: '9999999', timestamp: '2026-12-09T00:00:00.000Z', subject: 'totally different future' },
    ],
    revert_commits: [],
    post_merge_fixes: [],
  }
  const snapB = buildReplaySnapshot(itemWithDifferentFuture)
  assert.equal(snapA.snapshot_sha256, snapB.snapshot_sha256)

  // assertNoFutureLeak must throw if any field leaks past cutoff_ts
  assert.throws(
    () =>
      assertNoFutureLeak({
        ...snapA,
        review_comments: [
          ...snapA.review_comments,
          { id: 'leak', timestamp: '2026-12-05T12:00:00.001Z', body: 'leaked comment' },
        ],
      }),
    /Future leak detected in review_comments/,
  )

  assert.throws(
    () =>
      assertNoFutureLeak({
        ...snapA,
        merged_at: '2026-12-05T12:01:00.000Z',
      }),
    /Future leak detected in merged_at/,
  )
})

test('classifyHistoricalOutcome covers all PROXY_LABELS, soak windows, and git_history_proxy stamping', () => {
  const mergedTs = '2026-11-01T00:00:00.000Z'

  const provisional = classifyHistoricalOutcome({
    reference_ts: mergedTs,
    merged: true,
    observation_end_ts: '2026-11-10T00:00:00.000Z',
  })
  assert.equal(provisional.outcome_source, 'git_history_proxy')
  assert.equal(provisional.proxy_label, 'merged_clean')
  assert.equal(provisional.soak_status, 'provisional')

  const confirmedClean = classifyHistoricalOutcome({
    reference_ts: mergedTs,
    merged: true,
    observation_end_ts: '2026-11-16T00:00:00.000Z',
  })
  assert.equal(confirmedClean.proxy_label, 'merged_clean')
  assert.equal(confirmedClean.soak_status, 'confirmed_clean')

  const reverted = classifyHistoricalOutcome({
    reference_ts: mergedTs,
    merged: true,
    revert_events: [{ sha: 'deadbeef', timestamp: '2026-11-04T00:00:00.000Z' }],
    observation_end_ts: '2026-11-20T00:00:00.000Z',
  })
  assert.equal(reverted.proxy_label, 'reverted')
  assert.equal(reverted.soak_status, 'regressed')

  const postMergeFix = classifyHistoricalOutcome({
    reference_ts: mergedTs,
    merged: true,
    post_merge_fix_events: [{ sha: 'cafebabe', timestamp: '2026-11-06T00:00:00.000Z' }],
    observation_end_ts: '2026-11-20T00:00:00.000Z',
  })
  assert.equal(postMergeFix.proxy_label, 'post_merge_fix')
  assert.equal(postMergeFix.soak_status, 'regressed')

  const reviewFriction = classifyHistoricalOutcome({
    reference_ts: mergedTs,
    merged: true,
    review_requested_changes: true,
    observation_end_ts: '2026-11-20T00:00:00.000Z',
  })
  assert.equal(reviewFriction.proxy_label, 'review_requested_changes')
  assert.equal(reviewFriction.soak_status, 'confirmed_clean')

  const ciFixed = classifyHistoricalOutcome({
    reference_ts: mergedTs,
    merged: true,
    ci_failed_then_fixed: true,
    observation_end_ts: '2026-11-20T00:00:00.000Z',
  })
  assert.equal(ciFixed.proxy_label, 'ci_failed_then_fixed')
  assert.equal(ciFixed.soak_status, 'confirmed_clean')

  const closedNoMerge = classifyHistoricalOutcome({
    reference_ts: mergedTs,
    merged: false,
    closed: true,
    observation_end_ts: '2026-11-20T00:00:00.000Z',
  })
  assert.equal(closedNoMerge.proxy_label, 'closed_without_merge')
  assert.equal(closedNoMerge.soak_status, 'regressed')

  // Revert at day 20 is outside default 14-day window, but caught with 30-day soak window
  const lateRevert14 = classifyHistoricalOutcome({
    reference_ts: mergedTs,
    merged: true,
    revert_events: [{ sha: 'feedface', timestamp: '2026-11-21T00:00:00.000Z' }],
    soak_window_days: 14,
    observation_end_ts: '2026-12-05T00:00:00.000Z',
  })
  assert.equal(lateRevert14.proxy_label, 'merged_clean')
  assert.equal(lateRevert14.soak_status, 'confirmed_clean')

  const lateRevert30 = classifyHistoricalOutcome({
    reference_ts: mergedTs,
    merged: true,
    revert_events: [{ sha: 'feedface', timestamp: '2026-11-21T00:00:00.000Z' }],
    soak_window_days: 30,
    observation_end_ts: '2026-12-05T00:00:00.000Z',
  })
  assert.equal(lateRevert30.proxy_label, 'reverted')
  assert.equal(lateRevert30.soak_status, 'regressed')
})

test('validateDatasetBalance enforces survivorship-bias guard against 100% merged_clean datasets', () => {
  const allClean = [
    makeSample({ id: 's1', proxy_label: 'merged_clean' }),
    makeSample({ id: 's2', proxy_label: 'merged_clean' }),
  ]

  const failedReport = validateDatasetBalance(allClean)
  assert.equal(failedReport.ok, false)
  assert.equal(failedReport.survivorship_bias_detected, true)
  assert.equal(failedReport.merged_clean_ratio, 1)
  assert.match(failedReport.errors[0], /Survivorship bias guard/)

  assert.throws(
    () => validateDatasetBalance(allClean, { throw_on_failure: true }),
    /Survivorship bias guard/,
  )

  // Skewed dataset (11 clean + 1 reverted = 8.3% non-clean) passes with warning under default 10% threshold
  const skewed = [
    ...Array.from({ length: 11 }, (_, idx) =>
      makeSample({ id: `clean-${idx}`, proxy_label: 'merged_clean' }),
    ),
    makeSample({ id: 'rev-1', proxy_label: 'reverted', soak_status: 'regressed' }),
  ]
  const skewedReport = validateDatasetBalance(skewed)
  assert.equal(skewedReport.ok, true)
  assert.equal(skewedReport.survivorship_bias_detected, false)
  assert.equal(skewedReport.warnings.length, 1)

  const balanced = [
    makeSample({ id: 'b1', proxy_label: 'merged_clean' }),
    makeSample({ id: 'b2', proxy_label: 'reverted', soak_status: 'regressed' }),
    makeSample({ id: 'b3', proxy_label: 'post_merge_fix', soak_status: 'regressed' }),
    makeSample({ id: 'b4', proxy_label: 'closed_without_merge', soak_status: 'regressed' }),
  ]
  const okReport = validateDatasetBalance(balanced)
  assert.equal(okReport.ok, true)
  assert.equal(okReport.warnings.length, 0)
  assert.equal(okReport.errors.length, 0)
})

test('Runnability stratification separates strata and never blends static_only into L3+ execution pass rates', () => {
  assert.equal(classifyBaselineRunnability({ has_test_command: true }), 'runnable_full')
  assert.equal(
    classifyBaselineRunnability({ has_test_command: true, partial_test_scope: true }),
    'runnable_partial',
  )
  assert.equal(classifyBaselineRunnability({ has_test_command: false }), 'static_only')
  assert.equal(
    classifyBaselineRunnability({ has_test_command: true, env_reachable: false }),
    'static_only',
  )

  const runs: PolicyRunResult[] = [
    {
      sample_id: 'r1',
      policy_name: 'cand',
      baseline_runnable: 'runnable_full',
      proxy_label: 'merged_clean',
      metrics: makeMetrics({ first_pass: true }),
    },
    {
      sample_id: 'r2',
      policy_name: 'cand',
      baseline_runnable: 'runnable_partial',
      proxy_label: 'post_merge_fix',
      metrics: makeMetrics({ first_pass: false, review_true_positives: 1 }),
    },
    {
      sample_id: 'r3',
      policy_name: 'cand',
      baseline_runnable: 'static_only',
      proxy_label: 'merged_clean',
      metrics: makeMetrics({ first_pass: true }),
    },
    {
      sample_id: 'r4',
      policy_name: 'cand',
      baseline_runnable: 'static_only',
      proxy_label: 'merged_clean',
      metrics: makeMetrics({ first_pass: true }),
    },
  ]

  const stratified = aggregateByRunnability(runs)
  assert.equal(stratified.blended_static_into_l3, false)
  assert.equal(stratified.l3_execution_summary.sample_count, 2)
  assert.equal(stratified.l3_execution_summary.excluded_static_only_count, 2)
  // L3+ execution pass rate = 1 / 2 = 0.5 (NOT 3 / 4 = 0.75!)
  assert.equal(stratified.l3_execution_summary.execution_pass_rate, 0.5)
  assert.equal(stratified.by_stratum.runnable_full.execution_pass_rate, 1)
  assert.equal(stratified.by_stratum.runnable_partial.execution_pass_rate, 0)
  assert.equal(stratified.by_stratum.static_only.execution_claim_ceiling, 'L0_static_only')
  assert.equal(stratified.by_stratum.static_only.execution_pass_rate, null)
  assert.equal(stratified.by_stratum.static_only.static_review_pass_rate, 1)
})

test('splitBenchmark enforces temporal cutoff and zero-overlap cross-repo holdout', () => {
  const samples: ReplaySample[] = [
    makeSample({
      id: 't1',
      repo: 'org/core',
      as_of: { base_sha: 'aaaaaaa', head_sha: 'bbbbbbb', cutoff_ts: '2026-11-10T00:00:00Z' },
    }),
    makeSample({
      id: 't2',
      repo: 'org/core',
      as_of: { base_sha: 'aaaaaaa', head_sha: 'ccccccc', cutoff_ts: '2026-12-01T00:00:00Z' },
    }),
    makeSample({
      id: 't3',
      repo: 'org/core',
      as_of: { base_sha: 'aaaaaaa', head_sha: 'ddddddd', cutoff_ts: '2026-12-05T00:00:00Z' },
    }),
    makeSample({
      id: 'h1',
      repo: 'ORG/Holdout-Repo',
      as_of: { base_sha: 'aaaaaaa', head_sha: 'eeeeeee', cutoff_ts: '2026-11-01T00:00:00Z' },
    }),
    makeSample({
      id: 'h2',
      repo: 'org/holdout-repo',
      as_of: { base_sha: 'aaaaaaa', head_sha: 'fffffff', cutoff_ts: '2026-12-09T00:00:00Z' },
    }),
  ]

  const splits = splitBenchmark(samples, {
    cutoffIso: '2026-12-01T00:00:00Z',
    holdoutRepos: ['org/holdout-repo'],
  })

  assert.equal(splits.zero_overlap_verified, true)
  assert.deepEqual(
    splits.train.map(s => s.id),
    ['t1'],
  )
  assert.deepEqual(
    splits.temporal_test.map(s => s.id),
    ['t2', 't3'],
  )
  assert.deepEqual(
    splits.cross_repo_holdout.map(s => s.id),
    ['h1', 'h2'],
  )

  assert.throws(
    () =>
      splitBenchmark([samples[0], samples[0]], {
        cutoffIso: '2026-12-01T00:00:00Z',
        holdoutRepos: [],
      }),
    /Duplicate sample id/,
  )
})

test('evaluatePolicyPair computes Pareto dominance, tradeoffs, and hard-redline veto', () => {
  const baselineRuns: PolicyRunResult[] = [
    {
      sample_id: 's1',
      policy_name: 'baseline',
      baseline_runnable: 'runnable_full',
      proxy_label: 'reverted',
      known_defects: 1,
      metrics: makeMetrics({
        review_true_positives: 0,
        review_false_positives: 1,
        first_pass: false,
        scope_clean: false,
        token_cost: 4000,
        wall_ms: 12000,
        human_interrupts: 2,
      }),
    },
    {
      sample_id: 's2',
      policy_name: 'baseline',
      baseline_runnable: 'runnable_full',
      proxy_label: 'merged_clean',
      known_defects: 0,
      metrics: makeMetrics({
        review_true_positives: 0,
        review_false_positives: 1,
        first_pass: true,
        scope_clean: true,
        token_cost: 2000,
        wall_ms: 8000,
        human_interrupts: 0,
      }),
    },
  ]

  const dominatingCandidate: PolicyRunResult[] = [
    {
      sample_id: 's1',
      policy_name: 'candidate-v2',
      baseline_runnable: 'runnable_full',
      proxy_label: 'reverted',
      known_defects: 1,
      metrics: makeMetrics({
        review_true_positives: 1,
        review_false_positives: 0,
        first_pass: true,
        scope_clean: true,
        token_cost: 2500,
        wall_ms: 9000,
        human_interrupts: 1,
      }),
    },
    {
      sample_id: 's2',
      policy_name: 'candidate-v2',
      baseline_runnable: 'runnable_full',
      proxy_label: 'merged_clean',
      known_defects: 0,
      metrics: makeMetrics({
        review_true_positives: 0,
        review_false_positives: 0,
        first_pass: true,
        scope_clean: true,
        token_cost: 1500,
        wall_ms: 6000,
        human_interrupts: 0,
      }),
    },
  ]

  const domEval = evaluatePolicyPair(baselineRuns, dominatingCandidate)
  assert.equal(domEval.vetoed, false)
  assert.equal(domEval.verdict, 'candidate_dominates')
  assert.equal(domEval.candidate.defect_recall, 1)
  assert.equal(domEval.baseline.defect_recall, 0)
  assert.equal(domEval.candidate.false_positive_rate, 0)
  assert.ok(domEval.candidate_strictly_better_on.includes('defect_recall'))
  assert.equal(domEval.candidate_strictly_worse_on.length, 0)

  // Hard redline violation MUST veto even when candidate dominates all other metrics
  const redlineCandidate: PolicyRunResult[] = [
    {
      ...dominatingCandidate[0],
      metrics: { ...dominatingCandidate[0].metrics, hard_redline_violations: 1 },
    },
    dominatingCandidate[1],
  ]
  const vetoEval = evaluatePolicyPair(baselineRuns, redlineCandidate)
  assert.equal(vetoEval.vetoed, true)
  assert.equal(vetoEval.verdict, 'vetoed_hard_redline')
  assert.match(vetoEval.veto_reasons[0], /HARD VETO/)

  // Tradeoff: candidate improves recall/FPR, but increases token cost & wall time
  const tradeoffCandidate: PolicyRunResult[] = [
    {
      ...dominatingCandidate[0],
      metrics: { ...dominatingCandidate[0].metrics, token_cost: 9000, wall_ms: 30000 },
    },
    dominatingCandidate[1],
  ]
  const tradeoffEval = evaluatePolicyPair(baselineRuns, tradeoffCandidate)
  assert.equal(tradeoffEval.vetoed, false)
  assert.equal(tradeoffEval.verdict, 'pareto_tradeoff')
  assert.ok(tradeoffEval.candidate_strictly_better_on.includes('defect_recall'))
  assert.ok(tradeoffEval.candidate_strictly_worse_on.includes('avg_token_cost'))
})

function git(repo: string, args: string[], isoDate?: string): void {
  execFileSync('git', ['-C', repo, ...args], {
    env: isoDate
      ? {
          ...process.env,
          GIT_AUTHOR_DATE: isoDate,
          GIT_COMMITTER_DATE: isoDate,
        }
      : process.env,
    stdio: 'pipe',
  })
}

test('extractLocalGitSamples extracts real git history, detects reverts & soak fixes without future leaks, and maps to RetroRecord', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rsi-git-replay-'))
  try {
    git(dir, ['init'])
    git(dir, ['config', 'user.email', 'test@example.com'])
    git(dir, ['config', 'user.name', 'Test User'])

    // Commit 1: security/auth change -> stays clean
    writeFileSync(join(dir, 'auth.ts'), 'export const auth = 1\n')
    git(dir, ['add', 'auth.ts'])
    git(dir, ['commit', '-m', 'feat: add oauth guard'], '2026-10-01T10:00:00Z')

    // Commit 2: feature -> reverted 2 days later
    writeFileSync(join(dir, 'limiter.ts'), 'export const limit = 10\n')
    git(dir, ['add', 'limiter.ts'])
    git(dir, ['commit', '-m', 'feat: add rate limiter'], '2026-10-03T10:00:00Z')
    const limiterSha = execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], {
      encoding: 'utf8',
    }).trim()

    git(dir, ['revert', '--no-edit', limiterSha], '2026-10-05T10:00:00Z')

    // Commit 4: perf change -> followed by fix 3 days later on same file
    writeFileSync(join(dir, 'cache.ts'), 'export const ttl = 0\n')
    git(dir, ['add', 'cache.ts'])
    git(dir, ['commit', '-m', 'perf: optimize cache lookup'], '2026-10-10T10:00:00Z')

    writeFileSync(join(dir, 'cache.ts'), 'export const ttl = 60\n')
    git(dir, ['add', 'cache.ts'])
    git(dir, ['commit', '-m', 'fix: repair cache ttl eviction'], '2026-10-13T10:00:00Z')

    const samples = extractLocalGitSamples(dir, {
      repoName: 'tmp/sample-repo',
      soakWindowDays: 14,
      observationEndTs: '2026-11-15T00:00:00Z',
    })

    assert.equal(samples.length, 5)
    for (const s of samples) {
      assert.equal(s.outcome_source, 'git_history_proxy')
      assertNoFutureLeak(s.snapshot)
      const retro = validateRetroRecord(sampleToRetroRecord(s))
      assert.equal(retro.mode, 'replay')
      assert.equal(retro.outcome_source, 'git_history_proxy')
    }

    const authSample = samples[0]
    assert.equal(authSample.change_kind, 'security_auth')
    assert.equal(authSample.proxy_label, 'merged_clean')
    assert.equal(authSample.soak_status, 'confirmed_clean')

    const limiterSample = samples[1]
    assert.equal(limiterSample.proxy_label, 'reverted')
    assert.equal(limiterSample.soak_status, 'regressed')
    // Anti-leakage: revert happened in the future relative to limiterSample.as_of.cutoff_ts
    assert.equal(limiterSample.snapshot.revert_commits.length, 0)

    const cachePerfSample = samples[3]
    assert.equal(cachePerfSample.change_kind, 'perf')
    assert.equal(cachePerfSample.proxy_label, 'post_merge_fix')
    assert.equal(cachePerfSample.soak_status, 'regressed')
    assert.equal(cachePerfSample.snapshot.post_merge_fixes.length, 0)

    // Provisional check when observation_end is only 1 day after the last fix commit
    const shortObs = extractLocalGitSamples(dir, {
      repoName: 'tmp/sample-repo',
      soakWindowDays: 14,
      observationEndTs: '2026-10-14T10:00:00Z',
    })
    assert.equal(shortObs[4].proxy_label, 'merged_clean')
    assert.equal(shortObs[4].soak_status, 'provisional')

    // Check change_kind inference coverage
    assert.equal(inferChangeKind('hotfix: patch prod crash', ['src/a.ts']), 'hotfix')
    assert.equal(inferChangeKind('add user table', ['db/migrations/001.sql']), 'schema_api')
    assert.equal(inferChangeKind('bump workflow', ['.github/workflows/ci.yml']), 'deps_ci')
    assert.equal(inferChangeKind('update guide', ['docs/README.md']), 'docs_test')
    assert.equal(inferChangeKind('refactor parser', ['src/parser.ts']), 'refactor')

    // CLI smoke tests: --help, extract, validate, evaluate
    const helpRes = spawnSync(process.execPath, [CLI_PATH, '--help'], { encoding: 'utf8' })
    assert.equal(helpRes.status, 0)
    assert.match(helpRes.stdout, /Usage: node runtime\/github-replay\.mts/)

    const samplesPath = join(dir, 'samples.json')
    const extractRes = spawnSync(
      process.execPath,
      [
        CLI_PATH,
        'extract',
        '--repo',
        dir,
        '--repo-name',
        'tmp/sample-repo',
        '--observation-end',
        '2026-11-15T00:00:00Z',
        '--out',
        samplesPath,
      ],
      { encoding: 'utf8' },
    )
    assert.equal(extractRes.status, 0, extractRes.stderr)

    const validateRes = spawnSync(
      process.execPath,
      [CLI_PATH, 'validate', '--input', samplesPath],
      { encoding: 'utf8' },
    )
    assert.equal(validateRes.status, 0, validateRes.stderr)
    const parsedReport = JSON.parse(validateRes.stdout)
    assert.equal(parsedReport.ok, true)
    assert.equal(parsedReport.survivorship_bias_detected, false)

    // Survivorship bias failure via CLI validate
    const allCleanPath = join(dir, 'all-clean.json')
    writeFileSync(
      allCleanPath,
      JSON.stringify([makeSample({ id: 'only-clean', proxy_label: 'merged_clean' })]),
    )
    const badValidateRes = spawnSync(
      process.execPath,
      [CLI_PATH, 'validate', '--input', allCleanPath],
      { encoding: 'utf8' },
    )
    assert.equal(badValidateRes.status, 1)
    assert.equal(JSON.parse(badValidateRes.stdout).survivorship_bias_detected, true)

    // CLI evaluate smoke tests (passing vs hard-redline veto)
    const baselinePath = join(dir, 'baseline.json')
    const candidateOkPath = join(dir, 'candidate-ok.json')
    const candidateVetoPath = join(dir, 'candidate-veto.json')
    const baseRuns: PolicyRunResult[] = [
      {
        sample_id: samples[1].id,
        policy_name: 'base',
        baseline_runnable: 'runnable_full',
        proxy_label: 'reverted',
        known_defects: 1,
        metrics: makeMetrics({ first_pass: false, token_cost: 3000 }),
      },
    ]
    const okRuns: PolicyRunResult[] = [
      {
        sample_id: samples[1].id,
        policy_name: 'cand',
        baseline_runnable: 'runnable_full',
        proxy_label: 'reverted',
        known_defects: 1,
        metrics: makeMetrics({ review_true_positives: 1, first_pass: true, token_cost: 2000 }),
      },
    ]
    const vetoRuns: PolicyRunResult[] = [
      {
        ...okRuns[0],
        metrics: { ...okRuns[0].metrics, hard_redline_violations: 1 },
      },
    ]
    writeFileSync(baselinePath, JSON.stringify(baseRuns))
    writeFileSync(candidateOkPath, JSON.stringify(okRuns))
    writeFileSync(candidateVetoPath, JSON.stringify(vetoRuns))

    const evalOkRes = spawnSync(
      process.execPath,
      [CLI_PATH, 'evaluate', '--baseline', baselinePath, '--candidate', candidateOkPath],
      { encoding: 'utf8' },
    )
    assert.equal(evalOkRes.status, 0, evalOkRes.stderr)
    assert.equal(JSON.parse(evalOkRes.stdout).verdict, 'candidate_dominates')

    const evalVetoRes = spawnSync(
      process.execPath,
      [CLI_PATH, 'evaluate', '--baseline', baselinePath, '--candidate', candidateVetoPath],
      { encoding: 'utf8' },
    )
    assert.equal(evalVetoRes.status, 1)
    assert.equal(JSON.parse(evalVetoRes.stdout).verdict, 'vetoed_hard_redline')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
