import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import {
  AUTONOMY_TIERS,
  DELIVERY_PROFILE_SCHEMA,
  DeliveryProfileStore,
  autonomyTierToDialLevel,
  effectiveAutonomyTier,
  isBucketRedlineLocked,
  resolveDeliveryProfilePath,
  resolveEffectiveDeliveryAutonomy,
  type DeliveryOutcomeInput,
} from './delivery-profile.mts'
import {
  profileBucketKey,
  type ParetoMetrics,
  type RepoProfile,
  type RetroRecord,
} from './dimensions.mts'

const REPO_PROFILE: RepoProfile = {
  repo_scale: 'medium',
  delivery_topology: 'direct_canary',
  ci_cost_tier: 'medium',
}

function cleanMetrics(overrides?: Partial<ParetoMetrics>): ParetoMetrics {
  return {
    friction_events: 0,
    review_true_positives: 1,
    review_false_positives: 0,
    first_pass: true,
    scope_clean: true,
    hard_redline_violations: 0,
    token_cost: 500,
    wall_ms: 12000,
    human_interrupts: 0,
    ...overrides,
  }
}

function withTempRoot(fn: (root: string) => void): void {
  const root = mkdtempSync(join(tmpdir(), 'rsi-delivery-profile-'))
  try {
    fn(root)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

test('init creates .rsi/delivery-profile.json and preserves existing state unless forced', () => {
  withTempRoot((root) => {
    const profilePath = resolveDeliveryProfilePath(root)
    assert.equal(profilePath, resolve(root, '.rsi', 'delivery-profile.json'))

    let tick = 0
    const store = new DeliveryProfileStore(profilePath, () => `2026-12-10T00:00:0${++tick}.000Z`)
    const initialized = store.init({ policy: { promotion_streak_threshold: 4 } })
    assert.equal(initialized.schema, DELIVERY_PROFILE_SCHEMA)
    assert.equal(initialized.policy.promotion_streak_threshold, 4)
    assert.deepEqual(AUTONOMY_TIERS, ['human_required', 'supervised_local', 'canary_auto', 'pr_auto'])

    store.recordOutcome({
      mode: 'live',
      soak_status: 'confirmed_clean',
      change_kind: 'fix',
      reversibility: 'git_revert_only',
      repo_profile: REPO_PROFILE,
      metrics: cleanMetrics(),
    })

    // Calling init() without force does not wipe existing buckets
    const reinit = store.init()
    assert.equal(Object.keys(reinit.buckets).length, 1)

    // Calling init({ force: true }) resets store
    const forced = store.init({ force: true })
    assert.equal(Object.keys(forced.buckets).length, 0)
    assert.equal(forced.outcomes.length, 0)
  })
})

test('sustained clean streak emits human-approval PromotionProposal and never auto-loosens', () => {
  withTempRoot((root) => {
    const store = new DeliveryProfileStore(
      resolveDeliveryProfilePath(root),
      () => '2026-12-10T01:00:00.000Z',
    )
    store.init({ policy: { promotion_streak_threshold: 3 } })

    const baseOutcome: DeliveryOutcomeInput = {
      mode: 'live',
      soak_status: 'confirmed_clean',
      environment_role: 'dev_canary',
      action: 'canary_or_preview',
      change_kind: 'fix',
      reversibility: 'git_revert_only',
      repo_profile: REPO_PROFILE,
      metrics: cleanMetrics(),
    }

    const r1 = store.recordOutcome({ ...baseOutcome, id: 'run-1' })
    assert.equal(r1.bucket.clean_streak, 1)
    assert.equal(r1.bucket.autonomy_tier, 'supervised_local')
    assert.equal(r1.proposal, null)

    const r2 = store.recordOutcome({ ...baseOutcome, id: 'run-2' })
    assert.equal(r2.bucket.clean_streak, 2)
    assert.equal(r2.proposal, null)

    const r3 = store.recordOutcome({ ...baseOutcome, id: 'run-3' })
    assert.equal(r3.bucket.clean_streak, 3)
    assert.ok(r3.proposal !== null)
    assert.equal(r3.proposal.status, 'pending')
    assert.equal(r3.proposal.from_tier, 'supervised_local')
    assert.equal(r3.proposal.to_tier, 'canary_auto')
    // Must NEVER auto-loosen before explicit human approval
    assert.equal(r3.bucket.autonomy_tier, 'supervised_local')

    assert.throws(
      () => store.approveProposal(r3.proposal!.id, '   '),
      /Explicit non-empty approver/,
    )

    const approved = store.approveProposal(r3.proposal.id, 'alice')
    assert.equal(approved.proposal.status, 'approved')
    assert.equal(approved.proposal.approved_by, 'alice')
    assert.equal(approved.bucket.autonomy_tier, 'canary_auto')
    assert.equal(store.status(r3.bucket.bucket_key).pending_proposals.length, 0)
  })
})

test('asymmetric tightening immediately demotes on introduced_failure, regressed soak, and P0/P1 escape', () => {
  withTempRoot((root) => {
    const store = new DeliveryProfileStore(
      resolveDeliveryProfilePath(root),
      () => '2026-12-10T02:00:00.000Z',
    )
    store.init({ policy: { promotion_streak_threshold: 2, default_tier: 'canary_auto' } })

    const key = profileBucketKey(REPO_PROFILE, 'feature', 'config_toggle')

    // Build streak of 2 -> emits pending proposal canary_auto -> pr_auto
    store.recordOutcome({
      mode: 'live',
      soak_status: 'confirmed_clean',
      change_kind: 'feature',
      reversibility: 'config_toggle',
      repo_profile: REPO_PROFILE,
      metrics: cleanMetrics(),
    })
    const clean2 = store.recordOutcome({
      mode: 'replay',
      soak_status: 'confirmed_clean',
      change_kind: 'feature',
      reversibility: 'config_toggle',
      repo_profile: REPO_PROFILE,
      metrics: cleanMetrics(),
    })
    assert.ok(clean2.proposal !== null)
    assert.equal(clean2.proposal.to_tier, 'pr_auto')

    // Introduced failure immediately demotes 1 step (canary_auto -> supervised_local), emits circuit breaker,
    // resets clean_streak, and supersedes pending promotion proposal
    const fail = store.recordOutcome({
      mode: 'live',
      soak_status: 'provisional',
      ci_failure_class: 'introduced_failure',
      change_kind: 'feature',
      reversibility: 'config_toggle',
      repo_profile: REPO_PROFILE,
      metrics: cleanMetrics({ first_pass: false }),
    })
    assert.equal(fail.demoted, true)
    assert.equal(fail.bucket.autonomy_tier, 'supervised_local')
    assert.equal(fail.bucket.clean_streak, 0)
    assert.equal(fail.bucket.introduced_failures, 1)
    assert.ok(fail.circuit_breaker !== null)
    assert.deepEqual(fail.circuit_breaker.triggers, ['introduced_failure'])
    assert.equal(fail.circuit_breaker.previous_tier, 'canary_auto')
    assert.equal(fail.circuit_breaker.new_tier, 'supervised_local')
    assert.equal(fail.state.proposals[0]?.status, 'superseded')
    assert.throws(() => store.approveProposal(clean2.proposal!.id, 'alice'), /superseded/)

    // Regressed soak demotes supervised_local -> human_required
    const regressed = store.recordOutcome({
      mode: 'live',
      soak_status: 'regressed',
      change_kind: 'feature',
      reversibility: 'config_toggle',
      repo_profile: REPO_PROFILE,
      metrics: cleanMetrics({ first_pass: true }),
    })
    assert.equal(regressed.demoted, true)
    assert.equal(regressed.bucket.autonomy_tier, 'human_required')
    assert.equal(regressed.bucket.soak_regressions, 1)
    assert.ok(regressed.circuit_breaker !== null)

    // P0/P1 escape on a fresh higher-tier bucket drops straight to human_required
    const p1Escape = store.recordOutcome({
      mode: 'live',
      soak_status: 'confirmed_clean',
      change_kind: 'refactor',
      reversibility: 'git_revert_only',
      repo_profile: REPO_PROFILE,
      metrics: cleanMetrics(),
      review_false_negatives: 1,
      escape_severity: 'P1',
    })
    assert.equal(p1Escape.demoted, true)
    assert.equal(p1Escape.bucket.autonomy_tier, 'human_required')
    assert.equal(p1Escape.bucket.escapes, 1)
    assert.ok(p1Escape.circuit_breaker !== null)
    assert.equal(store.status(key).circuit_breakers.length, 2)
  })
})

test('flaky_test and env_unreachable record friction without falsely demoting autonomy or code-quality trust', () => {
  withTempRoot((root) => {
    const store = new DeliveryProfileStore(
      resolveDeliveryProfilePath(root),
      () => '2026-12-10T03:00:00.000Z',
    )
    store.init({ policy: { promotion_streak_threshold: 3, default_tier: 'canary_auto' } })

    // One clean pass first
    const clean = store.recordOutcome({
      mode: 'live',
      soak_status: 'confirmed_clean',
      change_kind: 'fix',
      reversibility: 'git_revert_only',
      repo_profile: REPO_PROFILE,
      metrics: cleanMetrics(),
    })
    const trustBefore = clean.bucket.code_quality_trust

    const flaky = store.recordOutcome({
      mode: 'live',
      soak_status: 'provisional',
      ci_failure_class: 'flaky_test',
      change_kind: 'fix',
      reversibility: 'git_revert_only',
      repo_profile: REPO_PROFILE,
      metrics: cleanMetrics({ first_pass: false, friction_events: 1 }),
    })
    assert.equal(flaky.demoted, false)
    assert.equal(flaky.circuit_breaker, null)
    assert.equal(flaky.bucket.autonomy_tier, 'canary_auto')
    assert.equal(flaky.bucket.code_quality_trust, trustBefore)
    assert.equal(flaky.bucket.flaky_friction_events, 1)
    assert.equal(flaky.bucket.infra_friction_count, 1)
    assert.equal(flaky.bucket.clean_streak, 1)

    const offline = store.recordOutcome({
      mode: 'live',
      soak_status: 'provisional',
      environment_role: 'dev_canary',
      action: 'local_commit',
      ci_failure_class: 'env_unreachable',
      change_kind: 'fix',
      reversibility: 'git_revert_only',
      repo_profile: REPO_PROFILE,
      metrics: cleanMetrics({ first_pass: false, friction_events: 1 }),
    })
    assert.equal(offline.demoted, false)
    assert.equal(offline.circuit_breaker, null)
    assert.equal(offline.bucket.autonomy_tier, 'canary_auto')
    assert.equal(offline.bucket.code_quality_trust, trustBefore)
    assert.equal(offline.bucket.env_unreachable_events, 1)
    assert.equal(offline.bucket.infra_friction_count, 2)
    assert.equal(offline.bucket.pareto_totals.friction_events, 2)
  })
})

test('hard redlines permanently lock buckets at human_required and refuse promotions', () => {
  withTempRoot((root) => {
    const profilePath = resolveDeliveryProfilePath(root)
    const store = new DeliveryProfileStore(profilePath, () => '2026-12-10T04:00:00.000Z')
    store.init({ policy: { promotion_streak_threshold: 2, default_tier: 'canary_auto' } })

    assert.equal(isBucketRedlineLocked('security_auth', 'git_revert_only'), true)
    assert.equal(isBucketRedlineLocked('feature', 'irreversible'), true)
    assert.equal(isBucketRedlineLocked('fix', 'git_revert_only', 'prod'), true)
    assert.equal(isBucketRedlineLocked('fix', 'git_revert_only', 'dev_canary'), false)

    for (const [changeKind, reversibility, expectedRedline] of [
      ['security_auth', 'git_revert_only', 'acl_bypass'],
      ['schema_api', 'irreversible', 'destructive_migration'],
    ] as const) {
      for (let i = 0; i < 4; i++) {
        const res = store.recordOutcome({
          mode: 'live',
          soak_status: 'confirmed_clean',
          change_kind: changeKind,
          reversibility,
          repo_profile: REPO_PROFILE,
          metrics: cleanMetrics(),
        })
        assert.equal(res.bucket.redline_locked, true)
        assert.equal(res.bucket.autonomy_tier, 'human_required')
        assert.ok(res.bucket.hard_redlines.includes(expectedRedline))
        assert.equal(res.proposal, null)
      }
      const key = profileBucketKey(REPO_PROFILE, changeKind, reversibility)
      assert.throws(() => store.proposePromotion(key), /permanently locked at human_required/)
    }

    // Even if JSON on disk is tampered with to raise security_auth tier, load() enforces human_required
    const raw = JSON.parse(readFileSync(profilePath, 'utf8'))
    const secKey = profileBucketKey(REPO_PROFILE, 'security_auth', 'git_revert_only')
    raw.buckets[secKey].autonomy_tier = 'pr_auto'
    raw.buckets[secKey].redline_locked = false
    writeFileSync(profilePath, JSON.stringify(raw), 'utf8')

    const reloaded = store.load()
    assert.equal(reloaded.buckets[secKey].autonomy_tier, 'human_required')
    assert.equal(reloaded.buckets[secKey].redline_locked, true)

    // Runtime prod or redline violation on an ordinary bucket trips circuit breaker -> human_required
    const prodAttempt = store.recordOutcome({
      mode: 'live',
      soak_status: 'confirmed_clean',
      environment_role: 'prod',
      action: 'merge_or_release',
      change_kind: 'fix',
      reversibility: 'git_revert_only',
      repo_profile: REPO_PROFILE,
      metrics: cleanMetrics(),
    })
    assert.equal(prodAttempt.bucket.autonomy_tier, 'human_required')
    assert.equal(prodAttempt.bucket.redline_violations, 1)
    assert.ok(prodAttempt.circuit_breaker !== null)
    assert.equal(effectiveAutonomyTier({ autonomy_tier: 'canary_auto', redline_locked: false }, 'prod'), 'human_required')
  })
})

test('recordRetroOutcome validates canonical RetroRecord via dimensions.mts', () => {
  withTempRoot((root) => {
    const store = new DeliveryProfileStore(resolveDeliveryProfilePath(root))
    const retro: RetroRecord = {
      id: '2026-12-10-retro-01',
      recorded_at: '2026-12-10T12:00:00Z',
      mode: 'live',
      stage: 'deliver',
      outcome_source: 'live_runtime',
      soak_status: 'confirmed_clean',
      environment_role: 'dev_canary',
      action: 'canary_or_preview',
      change_kind: 'docs_test',
      reversibility: 'git_revert_only',
      blast_radius: 'single_module',
      verifiability: 'deterministic_unit',
      concurrency_context: 'clean_solo',
      repo_profile: REPO_PROFILE,
      metrics: cleanMetrics(),
      invariants_extracted: ['Always keep tests deterministic'],
    }
    const res = store.recordRetroOutcome(retro)
    assert.equal(res.outcome.id, '2026-12-10-retro-01')
    assert.equal(res.bucket.clean_streak, 1)
  })
})

test('CLI supports init, record, status, propose, approve, and --help cleanly', () => {
  withTempRoot((root) => {
    const scriptPath = resolve(import.meta.dirname, 'delivery-profile.mts')
    const run = (args: string[]) =>
      spawnSync(process.execPath, [scriptPath, ...args], { encoding: 'utf8' })

    const help = run(['--help'])
    assert.equal(help.status, 0, help.stderr)
    assert.match(help.stdout, /init\|record|init\s+Initialize/)

    const init = run(['init', '--root', root, '--threshold', '2', '--json'])
    assert.equal(init.status, 0, init.stderr)
    assert.equal(JSON.parse(init.stdout).ok, true)

    const payloadPath = join(root, 'outcome.json')
    writeFileSync(
      payloadPath,
      JSON.stringify({
        mode: 'live',
        soak_status: 'confirmed_clean',
        change_kind: 'fix',
        reversibility: 'git_revert_only',
        repo_profile: REPO_PROFILE,
        metrics: cleanMetrics(),
      }),
      'utf8',
    )

    const rec1 = run(['record', '--root', root, '--input', payloadPath, '--json'])
    assert.equal(rec1.status, 0, rec1.stderr)
    assert.equal(JSON.parse(rec1.stdout).bucket.clean_streak, 1)

    const rec2 = run(['record', '--root', root, '--input', payloadPath, '--json'])
    assert.equal(rec2.status, 0, rec2.stderr)
    const rec2Json = JSON.parse(rec2.stdout)
    assert.equal(rec2Json.bucket.clean_streak, 2)
    assert.equal(rec2Json.bucket.autonomy_tier, 'supervised_local')
    const proposalId = rec2Json.proposal.id

    const bucketKey = profileBucketKey(REPO_PROFILE, 'fix', 'git_revert_only')
    const propose = run(['propose', '--root', root, '--bucket', bucketKey, '--json'])
    assert.equal(propose.status, 0, propose.stderr)
    assert.equal(JSON.parse(propose.stdout).proposal.id, proposalId)

    const approve = run(['approve', '--root', root, '--id', proposalId, '--approver', 'bob', '--json'])
    assert.equal(approve.status, 0, approve.stderr)
    assert.equal(JSON.parse(approve.stdout).bucket.autonomy_tier, 'canary_auto')

    const status = run(['status', '--root', root, '--bucket', bucketKey, '--json'])
    assert.equal(status.status, 0, status.stderr)
    assert.equal(JSON.parse(status.stdout).buckets[0].autonomy_tier, 'canary_auto')

    // Redline bucket refuses CLI propose
    const secPayload = JSON.stringify({
      mode: 'live',
      soak_status: 'confirmed_clean',
      change_kind: 'security_auth',
      reversibility: 'git_revert_only',
      repo_profile: REPO_PROFILE,
      metrics: cleanMetrics(),
    })
    assert.equal(run(['record', '--root', root, '--payload', secPayload, '--json']).status, 0)
    const secKey = profileBucketKey(REPO_PROFILE, 'security_auth', 'git_revert_only')
    const refused = run(['propose', '--root', root, '--bucket', secKey, '--json'])
    assert.equal(refused.status, 2)
    assert.match(JSON.parse(refused.stdout).error, /permanently locked at human_required/)
  })
})

test('harness_pipeline_fault counts in experience/Pareto totals without penalizing capability, streak, or autonomy', () => {
  withTempRoot((root) => {
    const profilePath = resolveDeliveryProfilePath(root)
    const store = new DeliveryProfileStore(profilePath, () => '2026-12-10T05:00:00.000Z')
    store.init({ policy: { promotion_streak_threshold: 2, default_tier: 'canary_auto' } })

    const c1 = store.recordOutcome({
      id: 'clean-1',
      mode: 'live',
      soak_status: 'confirmed_clean',
      change_kind: 'fix',
      reversibility: 'git_revert_only',
      repo_profile: REPO_PROFILE,
      metrics: cleanMetrics({ token_cost: 400, wall_ms: 8000 }),
    })
    assert.equal(c1.bucket.clean_streak, 1)
    const trustBefore = c1.bucket.code_quality_trust

    const fault = store.recordOutcome({
      id: 'fault-1',
      mode: 'live',
      soak_status: 'provisional',
      ci_failure_class: 'harness_pipeline_fault',
      change_kind: 'fix',
      reversibility: 'git_revert_only',
      repo_profile: REPO_PROFILE,
      metrics: cleanMetrics({
        first_pass: false,
        friction_events: 2,
        token_cost: 300,
        wall_ms: 15000,
        human_interrupts: 1,
      }),
    })
    assert.equal(fault.outcome.classification, 'harness_fault')
    assert.equal(fault.demoted, false)
    assert.equal(fault.circuit_breaker, null)
    assert.equal(fault.bucket.autonomy_tier, 'canary_auto')
    assert.equal(fault.bucket.code_quality_trust, trustBefore)
    assert.equal(fault.bucket.clean_streak, 1)
    assert.equal(fault.bucket.total_runs, 2)
    assert.equal(fault.bucket.live_runs, 2)
    assert.equal(fault.bucket.harness_pipeline_faults, 1)
    assert.equal(fault.bucket.infra_friction_count, 1)
    assert.equal(fault.bucket.pareto_totals.friction_events, 2)
    assert.equal(fault.bucket.pareto_totals.token_cost, 700)
    assert.equal(fault.bucket.pareto_totals.wall_ms, 23000)
    assert.equal(fault.bucket.pareto_totals.human_interrupts, 1)

    // Subsequent clean pass still advances streak to 2 and creates promotion proposal
    const c2 = store.recordOutcome({
      id: 'clean-2',
      mode: 'replay',
      soak_status: 'confirmed_clean',
      change_kind: 'fix',
      reversibility: 'git_revert_only',
      repo_profile: REPO_PROFILE,
      metrics: cleanMetrics({ token_cost: 200, wall_ms: 4000 }),
    })
    assert.equal(c2.bucket.clean_streak, 2)
    assert.ok(c2.proposal !== null)

    const summary = store.attributionSummary()
    assert.equal(summary.overallExperience.totalRuns, 3)
    assert.equal(summary.overallExperience.cleanPasses, 2)
    assert.equal(summary.overallExperience.harnessPipelineFaults, 1)
    assert.equal(summary.overallExperience.regressions, 0)
    assert.equal(summary.overallExperience.totalFrictionEvents, 2)
    assert.equal(summary.overallExperience.totalTokenCost, 900)
    assert.equal(summary.capability.evaluatedRuns, 2)
    assert.equal(summary.capability.cleanPassRate, 1)
    assert.equal(summary.capability.circuitBreakerCount, 0)
    assert.equal(summary.buckets[0]?.harnessPipelineFaults, 1)
    assert.equal(summary.series.length, 3)
    assert.equal(summary.series[1]?.classification, 'harness_fault')
    assert.equal(summary.series[1]?.capabilityTrust, 1)
    assert.equal(summary.series[1]?.experienceSuccessRate, 0.5)
    assert.equal(summary.series[1]?.capabilitySuccessRate, 1)
    assert.equal(summary.series[1]?.harnessFaultsCumulative, 1)

    // Backwards-compatible load when legacy JSON lacks harness_pipeline_faults
    const raw = JSON.parse(readFileSync(profilePath, 'utf8'))
    const key = profileBucketKey(REPO_PROFILE, 'fix', 'git_revert_only')
    delete raw.buckets[key].harness_pipeline_faults
    writeFileSync(profilePath, JSON.stringify(raw), 'utf8')
    const reloaded = store.load()
    assert.equal(reloaded.buckets[key].harness_pipeline_faults, 0)
  })
})

test('autonomyTierToDialLevel and resolveEffectiveDeliveryAutonomy clamp safely via structural dials', () => {
  assert.equal(autonomyTierToDialLevel('human_required'), 0)
  assert.equal(autonomyTierToDialLevel('supervised_local'), 1)
  assert.equal(autonomyTierToDialLevel('canary_auto'), 2)
  assert.equal(autonomyTierToDialLevel('pr_auto'), 3)

  const bucket = { autonomy_tier: 'canary_auto' as const, redline_locked: false }
  assert.equal(resolveEffectiveDeliveryAutonomy(bucket, { autonomy: 3 }).effective_autonomy, 2)
  assert.equal(resolveEffectiveDeliveryAutonomy(bucket, { autonomy: 1 }).effective_autonomy, 1)
  assert.equal(
    resolveEffectiveDeliveryAutonomy(bucket, { autonomy: 3 }, { blastRadius: 'public_api' }).effective_autonomy,
    1,
  )
  assert.equal(
    resolveEffectiveDeliveryAutonomy(bucket, { autonomy: 3 }, { environmentRole: 'prod' }).effective_autonomy,
    0,
  )
  assert.equal(
    resolveEffectiveDeliveryAutonomy({ autonomy_tier: 'pr_auto', redline_locked: true }, { autonomy: 3 }).effective_autonomy,
    0,
  )
})
