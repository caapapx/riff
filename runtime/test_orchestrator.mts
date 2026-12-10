import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { auditRepository } from './audit.mts'
import { SharedBlackboard, resolveBlackboardPath } from './blackboard.mts'
import { DispatchAuthority as DshDispatchAuthority, SleepPollTracker as DshSleepPollTracker } from './dsh-plugin.mts'
import {
  DispatchAuthority,
  SleepPollTracker,
  buildCacheFriendlyPrompt,
  detectOwnershipConflicts,
  evaluateDelegationNeed,
  extractModelFamily,
  formatResourceSignal,
  isBenignRestartProbe,
  validateVerifierVerdict,
} from './orchestrator.mts'
import type { TaskPacket } from './orchestrator.mts'

test('orchestrator re-exports preserve exact class parity with dsh-plugin', () => {
  assert.equal(DshDispatchAuthority, DispatchAuthority)
  assert.equal(DshSleepPollTracker, SleepPollTracker)

  const auth = new DispatchAuthority({ defaultTargetRepo: '/tmp/repo' })
  const issued = auth.issueDispatch({
    taskId: 't1',
    dispatchId: 'd1',
    candidateSha: 'sha-a',
    seatId: 'seat-1',
  })
  assert.equal(issued.record.status, 'active')
  const staleRes = auth.validateReceipt({
    dispatchId: 'd1',
    taskId: 't1',
    candidateSha: 'sha-old',
    seatId: 'seat-1',
  })
  assert.equal(staleRes.accepted, false)
  if (!staleRes.accepted) assert.equal(staleRes.reason, 'stale_candidate_sha')
})

test('detectOwnershipConflicts allows disjoint scopes and catches owns overlap or forbidden writes', () => {
  const base: Omit<TaskPacket, 'taskId' | 'owns' | 'mustNotTouch'> = {
    goal: 'refactor module',
    why: 'decouple harness',
    doneMeans: ['node --test'],
  }

  const clean = detectOwnershipConflicts([
    { ...base, taskId: 'w1', owns: ['runtime/orchestrator.mts'], mustNotTouch: ['runtime/watch.mts'] },
    { ...base, taskId: 'w2', owns: ['runtime/audit.mts'], mustNotTouch: ['runtime/orchestrator.mts'] },
  ])
  assert.equal(clean.length, 0)

  const overlap = detectOwnershipConflicts([
    { ...base, taskId: 'w1', owns: ['runtime'], mustNotTouch: [] },
    { ...base, taskId: 'w2', owns: ['runtime/audit.mts'], mustNotTouch: [] },
  ])
  assert.equal(overlap.length, 1)
  assert.equal(overlap[0].kind, 'owns_overlap')

  const forbidden = detectOwnershipConflicts([
    { ...base, taskId: 'w1', owns: ['runtime/audit.mts'], mustNotTouch: ['runtime'] },
  ])
  assert.equal(forbidden.length, 1)
  assert.equal(forbidden[0].kind, 'owns_vs_forbidden')
})

test('evaluateDelegationNeed defaults to direct single-agent and escalates effort across rework rounds', () => {
  const direct = evaluateDelegationNeed({ independentWorkstreams: 1 })
  assert.equal(direct.delegate, false)
  assert.equal(direct.basis, 'single_agent')
  assert.equal(direct.topology, 'direct')
  assert.equal(direct.recommendedEffort, 'medium')

  const parallelSupervisor = evaluateDelegationNeed({ independentWorkstreams: 2, reworkRound: 1 })
  assert.equal(parallelSupervisor.delegate, true)
  assert.equal(parallelSupervisor.basis, 'parallel_independent')
  assert.equal(parallelSupervisor.topology, 'supervisor')
  assert.equal(parallelSupervisor.recommendedEffort, 'high')

  const parallelBlackboard = evaluateDelegationNeed({ independentWorkstreams: 3, needsContextIsolation: true, reworkRound: 2 })
  assert.equal(parallelBlackboard.topology, 'blackboard')
  assert.equal(parallelBlackboard.recommendedEffort, 'xhigh')

  const isolated = evaluateDelegationNeed({ independentWorkstreams: 1, needsContextIsolation: true })
  assert.equal(isolated.basis, 'context_isolation')
  assert.equal(isolated.topology, 'blackboard')

  const finalVerify = evaluateDelegationNeed({ independentWorkstreams: 1, requiresIndependentVerification: true })
  assert.equal(finalVerify.basis, 'independent_verification')
  assert.equal(finalVerify.topology, 'handoff')

  const debate = evaluateDelegationNeed({ independentWorkstreams: 1, highRiskDecisionConflict: true })
  assert.equal(debate.topology, 'debate')
})

test('validateVerifierVerdict enforces command evidence, cross-model diversity, and max rework retry cap', () => {
  const missingEv = validateVerifierVerdict({
    taskId: 't1',
    candidateSha: 'sha-1',
    round: 1,
    verdict: 'pass',
    commandEvidence: [],
    findings: [],
    summary: 'looks good',
  })
  assert.equal(missingEv.valid, false)
  assert.match(missingEv.violations.join(';'), /commandEvidence/)

  const badExit = validateVerifierVerdict({
    taskId: 't1',
    candidateSha: 'sha-1',
    round: 1,
    verdict: 'pass',
    commandEvidence: [{ command: 'node --test', exitCode: 1, outputTail: '1 failed' }],
    findings: [],
    summary: 'claimed pass despite exit 1',
  })
  assert.equal(badExit.valid, false)

  const sameFamily = validateVerifierVerdict(
    {
      taskId: 't1',
      candidateSha: 'sha-1',
      round: 1,
      verdict: 'pass',
      coderModelFamily: 'gemini',
      verifierModelFamily: 'Gemini',
      commandEvidence: [{ command: 'node --test', exitCode: 0, outputTail: '14 passed' }],
      findings: [],
      summary: 'all passed',
    },
    { requireCrossModelFamily: true },
  )
  assert.equal(sameFamily.valid, false)
  assert.equal(sameFamily.crossModelVerified, false)

  const crossPass = validateVerifierVerdict(
    {
      taskId: 't1',
      candidateSha: 'sha-1',
      round: 1,
      verdict: 'pass',
      coderModelFamily: 'gemini',
      verifierModelFamily: 'claude',
      commandEvidence: [{ command: 'node --test', exitCode: 0, outputTail: '14 passed' }],
      findings: [{ id: 'F-1', severity: 'P2', fileLine: 'runtime/a.mts:10', summary: 'minor style note', blocksCompletion: false }],
      summary: 'verified cleanly',
    },
    { requireCrossModelFamily: true },
  )
  assert.equal(crossPass.valid, true)
  assert.equal(crossPass.effectiveVerdict, 'pass')
  assert.equal(crossPass.crossModelVerified, true)

  const cappedRework = validateVerifierVerdict(
    {
      taskId: 't1',
      candidateSha: 'sha-1',
      round: 2,
      verdict: 'rework',
      commandEvidence: [{ command: 'node --test', exitCode: 1, outputTail: 'still failing' }],
      findings: [{ id: 'F-2', severity: 'P0', fileLine: 'runtime/a.mts:42', summary: 'race condition', blocksCompletion: true }],
      summary: 'needs rework',
    },
    { maxReworkRounds: 2 },
  )
  assert.equal(cappedRework.valid, true)
  assert.equal(cappedRework.effectiveVerdict, 'escalate')
  assert.equal(cappedRework.escalatedDueToRetryCap, true)
})

test('buildCacheFriendlyPrompt keeps static prefix stable across changing dynamic signals', () => {
  const signal = formatResourceSignal({
    elapsedSec: 45,
    timeBudgetSec: 300,
    tokensUsed: 12_000,
    tokenBudget: 100_000,
    reworkRound: 1,
    maxReworkRounds: 2,
    pacing: 'use_available_budget',
    estimatedCostMultiplier: 4.5,
  })
  assert.match(signal, /cost_warning=4\.5x/)
  assert.match(signal, /time=45s\/300s/)

  const p1 = buildCacheFriendlyPrompt({
    staticPrefix: 'IMMUTABLE CONSTITUTION RULES',
    frozenBaseline: 'FROZEN SPEC BASELINE',
    dynamicTurn: 'Turn 1: run unit tests',
    resourceSignal: { elapsedSec: 10, reworkRound: 0, maxReworkRounds: 2 },
  })
  const p2 = buildCacheFriendlyPrompt({
    staticPrefix: 'IMMUTABLE CONSTITUTION RULES',
    frozenBaseline: 'FROZEN SPEC BASELINE',
    dynamicTurn: 'Turn 2: inspect diff hunks',
    resourceSignal: { elapsedSec: 95, reworkRound: 1, maxReworkRounds: 2, estimatedCostMultiplier: 4.5 },
  })
  assert.equal(p1.staticPrefixSha256, p2.staticPrefixSha256)
  assert.ok(p1.prompt.startsWith('IMMUTABLE CONSTITUTION RULES'))
  assert.ok(p2.prompt.includes('cost_warning=4.5x'))
})

test('SharedBlackboard persists WAL SQLite entries and unattended harness issues across reopen', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rsi-bb-'))
  try {
    const dbPath = join(dir, '.git', 'rsi-blackboard.sqlite3')
    assert.equal(resolveBlackboardPath(dir), dbPath)

    const bb1 = new SharedBlackboard(dbPath)
    bb1.postEntry({
      topic: 'auth-refactor',
      kind: 'evidence',
      author: 'explorer-1',
      candidateSha: 'abc1234',
      payload: { fileLine: 'runtime/orchestrator.mts:1', note: 'clean seam' },
    })
    const issue = bb1.reportIssue({
      category: 'missing_file',
      reporter: 'worker-1',
      summary: 'missing .env.test fixture',
      detail: 'Required by integration suite',
      evidenceRef: 'tests/env.ts:12',
    })
    assert.equal(issue.status, 'open')
    bb1.close()

    const bb2 = new SharedBlackboard(dbPath)
    const entries = bb2.queryEntries({ topic: 'auth-refactor' })
    assert.equal(entries.length, 1)
    assert.equal(entries[0].payload.note, 'clean seam')

    const openIssues = bb2.listIssues({ status: 'open' })
    assert.equal(openIssues.length, 1)
    assert.equal(openIssues[0].id, issue.id)

    assert.equal(bb2.resolveIssue(issue.id), true)
    assert.equal(bb2.summary().openIssueCount, 0)
    assert.equal(bb2.summary().resolvedIssueCount, 1)
    bb2.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('auditRepository detects planted un-hobbling anti-patterns and open blackboard friction', () => {
  const cleanDir = mkdtempSync(join(tmpdir(), 'rsi-audit-clean-'))
  const dirtyDir = mkdtempSync(join(tmpdir(), 'rsi-audit-dirty-'))
  try {
    mkdirSync(join(cleanDir, '.agents', 'skills', 'demo'), { recursive: true })
    writeFileSync(
      join(cleanDir, '.agents', 'skills', 'demo', 'SKILL.md'),
      '# Demo\nRun tests after finishing the change because skipped assertions hide regressions.\n',
      'utf8',
    )
    const cleanReport = auditRepository({ root: cleanDir, mode: 'all', blackboardDb: join(cleanDir, 'missing.sqlite3') })
    assert.equal(cleanReport.score, 100)
    assert.equal(cleanReport.findings.length, 0)

    mkdirSync(join(dirtyDir, '.agents', 'skills', 'bad'), { recursive: true })
    mkdirSync(join(dirtyDir, 'runtime'), { recursive: true })
    writeFileSync(
      join(dirtyDir, '.agents', 'skills', 'bad', 'SKILL.md'),
      [
        'IMPORTANT CRITICAL MUST DO THIS RIGHT NOW!',
        'Always double-check your work after every step.',
        'Put private thoughts in <brainstorm> tags.',
        'You must always delegate fact-finding to a specialist subagent.',
        'Review every tool call before continuing.',
      ].join('\n'),
      'utf8',
    )
    writeFileSync(
      join(dirtyDir, 'runtime', 'bad-harness.mts'),
      [
        'const maxTokens = 512',
        'const systemPrompt = `Now=${Date.now()} rules follow`',
      ].join('\n'),
      'utf8',
    )

    const bbPath = join(dirtyDir, '.git', 'rsi-blackboard.sqlite3')
    const bb = new SharedBlackboard(bbPath)
    bb.reportIssue({ category: 'tool_failure', reporter: 'unattended-job', summary: 'headless tool hung on auth prompt' })
    bb.close()

    const report = auditRepository({ root: dirtyDir, mode: 'all', blackboardDb: bbPath })
    const categories = new Set(report.findings.map(f => f.category))
    assert.ok(categories.has('boosters'))
    assert.ok(categories.has('verification_ritual'))
    assert.ok(categories.has('reasoning_scaffold'))
    assert.ok(categories.has('mandatory_delegation'))
    assert.ok(categories.has('redundant_intermediate_review'))
    assert.ok(categories.has('cache_busting_prefix'))
    assert.ok(categories.has('undersized_budget_or_hidden_clock'))
    assert.ok(categories.has('open_harness_issues'))
    assert.ok(report.score < 50)
  } finally {
    rmSync(cleanDir, { recursive: true, force: true })
    rmSync(dirtyDir, { recursive: true, force: true })
  }
})

test('rsi CLI passthrough runs audit --json and blackboard summary cleanly', () => {
  const rsiRoot = join(import.meta.dirname, '..')
  const tmpRepo = mkdtempSync(join(tmpdir(), 'rsi-cli-bb-'))
  try {
    const auditOut = execFileSync('./rsi', ['audit', '--root', rsiRoot, '--json'], {
      cwd: rsiRoot,
      encoding: 'utf8',
    })
    const auditJson = JSON.parse(auditOut) as { ok: boolean; score: number; scannedFiles: number }
    assert.equal(auditJson.ok, true)
    assert.equal(typeof auditJson.score, 'number')
    assert.ok(auditJson.scannedFiles >= 5)

    const bbOut = execFileSync('./rsi', ['blackboard', '--root', tmpRepo, 'summary'], {
      cwd: rsiRoot,
      encoding: 'utf8',
    })
    const bbJson = JSON.parse(bbOut) as { ok: boolean; entryCount: number; openIssueCount: number; activeGrantCount: number; invariantCount: number }
    assert.equal(bbJson.ok, true)
    assert.equal(bbJson.entryCount, 0)
    assert.equal(bbJson.openIssueCount, 0)
    assert.equal(bbJson.activeGrantCount, 0)
    assert.equal(bbJson.invariantCount, 0)
  } finally {
    rmSync(tmpRepo, { recursive: true, force: true })
  }
})

test('SharedBlackboard bounded grants enforce hard forbiddenTargets and CLI roundtrip', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rsi-grants-'))
  const rsiRoot = join(import.meta.dirname, '..')
  try {
    const dbPath = join(dir, '.git', 'rsi-blackboard.sqlite3')
    const bb = new SharedBlackboard(dbPath)
    const now = Date.now() - 5 * 60_000
    const grantedAtIso = new Date(now).toISOString()
    bb.postEntry({
      topic: 'arch-invariants',
      kind: 'invariant',
      author: 'coordinator',
      payload: { rule: '130 outcome notice must sync to web chat + chat channel' },
    })
    const grant = bb.issueGrant({
      scope: 'apps/control-plane',
      allowedActions: ['commit', 'push', 'deploy:staging'],
      forbiddenTargets: ['deploy:prod', '.env'],
      stopConditions: ['3 consecutive test failures'],
      grantedBy: 'fixture-owner',
      ttlMinutes: 60,
      grantedAtIso,
    })
    assert.equal(grant.status, 'active')
    assert.equal(bb.summary().invariantCount, 1)
    assert.equal(bb.summary().activeGrantCount, 1)

    // Allowed action inside scope succeeds
    const okDeploy = bb.checkGrant({
      action: 'deploy:staging',
      target: 'apps/control-plane/app/notify',
      scope: 'apps/control-plane/app',
      nowMs: now + 60_000,
    })
    assert.equal(okDeploy.authorized, true)
    assert.equal(okDeploy.matchedGrant?.id, grant.id)

    // Forbidden targets strictly denied even if wildcard action granted
    const denyProd = bb.checkGrant({
      action: 'deploy:staging',
      target: 'deploy:prod',
      scope: 'apps/control-plane',
      nowMs: now + 60_000,
    })
    assert.equal(denyProd.authorized, false)
    assert.match(denyProd.reason, /forbidden_target:deploy:prod/)

    const denyEnv = bb.checkGrant({
      action: 'commit',
      target: 'apps/control-plane/.env',
      scope: 'apps/control-plane',
      nowMs: now + 60_000,
    })
    assert.equal(denyEnv.authorized, false)
    assert.match(denyEnv.reason, /forbidden_target:\.env/)

    // Expired grant denied
    const expired = bb.checkGrant({
      action: 'commit',
      scope: 'apps/control-plane',
      nowMs: now + 61 * 60_000,
    })
    assert.equal(expired.authorized, false)

    // Revoke works
    assert.equal(bb.revokeGrant(grant.id), true)
    assert.equal(
      bb.checkGrant({ action: 'commit', scope: 'apps/control-plane', nowMs: now + 60_000 }).authorized,
      false,
    )
    bb.close()

    // CLI grant / check-grant / revoke-grant
    const grantCli = JSON.parse(
      execFileSync(
        './rsi',
        ['blackboard', '--root', dir, 'grant', '--scope', '*', '--allow', 'commit,push', '--forbid', '251,.env'],
        { cwd: rsiRoot, encoding: 'utf8' },
      ),
    ) as { ok: boolean; grant: { id: string } }
    assert.equal(grantCli.ok, true)

    const checkAllowed = JSON.parse(
      execFileSync(
        './rsi',
        ['blackboard', '--root', dir, 'check-grant', '--action', 'commit', '--target', 'runtime/watch.mts'],
        { cwd: rsiRoot, encoding: 'utf8' },
      ),
    ) as { ok: boolean; authorized: boolean }
    assert.equal(checkAllowed.ok, true)
    assert.equal(checkAllowed.authorized, true)

    const checkForbidden = JSON.parse(
      execFileSync(
        './rsi',
        ['blackboard', '--root', dir, 'check-grant', '--action', 'commit', '--target', 'ssh 251'],
        { cwd: rsiRoot, encoding: 'utf8' },
      ),
    ) as { ok: boolean; authorized: boolean; reason: string }
    assert.equal(checkForbidden.authorized, false)
    assert.match(checkForbidden.reason, /forbidden_target:251/)

    const revokeCli = JSON.parse(
      execFileSync('./rsi', ['blackboard', '--root', dir, 'revoke-grant', '--id', grantCli.grant.id], {
        cwd: rsiRoot,
        encoding: 'utf8',
      }),
    ) as { ok: boolean }
    assert.equal(revokeCli.ok, true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('extractModelFamily and validateVerifierVerdict enforce cross-family, L4 surface, and contract invariants', () => {
  assert.equal(extractModelFamily('gemini-4-hydrogen-high'), 'gemini')
  assert.equal(extractModelFamily('gemini-4-neon-medium'), 'gemini')
  assert.equal(extractModelFamily('claude-opus-5-5-high'), 'claude')
  assert.equal(extractModelFamily('codex/gpt-6.2-astra'), 'openai')
  assert.equal(extractModelFamily('auto/hy4-flash'), 'hunyuan')
  assert.equal(extractModelFamily('qwen4-local/local/Qwen4-35B-A3B-6bit'), 'qwen')

  // Same raw model family (hydrogen coder vs neon verifier) must fail cross-model check
  const sameFamily = validateVerifierVerdict(
    {
      taskId: 't-cross',
      candidateSha: 'sha-1',
      round: 1,
      verdict: 'pass',
      coderModelFamily: 'gemini-4-hydrogen-high',
      verifierModelFamily: 'gemini-4-neon-high',
      commandEvidence: [{ command: 'node --test', exitCode: 0, outputTail: '20 passed' }],
      findings: [],
      summary: 'checked',
    },
    { requireCrossModelFamily: true },
  )
  assert.equal(sameFamily.valid, false)
  assert.equal(sameFamily.crossModelVerified, false)

  // Missing L4 surface evidence & missing contract invariant check must block pass
  const missingSurfaceAndInv = validateVerifierVerdict(
    {
      taskId: 't-ui',
      candidateSha: 'sha-2',
      round: 1,
      verdict: 'pass',
      coderModelFamily: 'gemini-4-hydrogen-high',
      verifierModelFamily: 'claude-opus-5-5-high',
      touchesUserSurface: true,
      l4SurfaceEvidence: [],
      requiredInvariants: ['web-bidirectional-sync', 'attachments-included'],
      contractInvariantsChecked: ['attachments-included'],
      commandEvidence: [{ command: 'pytest -q', exitCode: 0, outputTail: '100 passed' }],
      findings: [],
      summary: 'unit tests pass',
    },
    { requireCrossModelFamily: true },
  )
  assert.equal(missingSurfaceAndInv.valid, false)
  assert.equal(missingSurfaceAndInv.crossModelVerified, true)
  assert.equal(missingSurfaceAndInv.l4SurfaceVerified, false)
  assert.equal(missingSurfaceAndInv.invariantsVerified, false)
  assert.match(missingSurfaceAndInv.violations.join(';'), /missing_l4_surface_evidence/)
  assert.match(missingSurfaceAndInv.violations.join(';'), /web-bidirectional-sync/)

  // Complete verdict passes
  const clean = validateVerifierVerdict(
    {
      taskId: 't-ui',
      candidateSha: 'sha-2',
      round: 1,
      verdict: 'pass',
      coderModelFamily: 'gemini-4-hydrogen-high',
      verifierModelFamily: 'claude-opus-5-5-high',
      touchesUserSurface: true,
      l4SurfaceEvidence: ['browser:239 screenshot final_step_10.png'],
      requiredInvariants: ['web-bidirectional-sync', 'attachments-included'],
      contractInvariantsChecked: ['web-bidirectional-sync', 'attachments-included'],
      commandEvidence: [{ command: 'pytest -q', exitCode: 0, outputTail: '100 passed' }],
      findings: [],
      summary: 'L4 & invariants verified',
    },
    { requireCrossModelFamily: true },
  )
  assert.equal(clean.valid, true)
  assert.equal(clean.l4SurfaceVerified, true)
  assert.equal(clean.invariantsVerified, true)
})

test('isBenignRestartProbe and SleepPollTracker ignore short SSH restart probes while escalating real sleep polling', () => {
  assert.equal(
    isBenignRestartProbe("ssh staging 'pkill -f uvicorn && sleep 2 && curl -fsS http://127.0.0.1:8000/healthz'"),
    true,
  )
  assert.equal(isBenignRestartProbe('while true; do sleep 2; curl http://127.0.0.1:8000/healthz; done'), false)
  assert.equal(isBenignRestartProbe('sleep 30'), false)
  assert.equal(isBenignRestartProbe('ssh staging "sleep 25 && curl -fsS http://127.0.0.1:8000/healthz"'), false)

  const tracker = new SleepPollTracker(3)
  const probe1 = tracker.recordTick({
    taskId: 't-restart',
    command: "ssh staging 'pkill uvicorn && sleep 2 && curl http://127.0.0.1:8000/healthz'",
  })
  const probe2 = tracker.recordTick({
    taskId: 't-restart',
    command: "ssh staging 'pkill uvicorn && sleep 3 && curl http://127.0.0.1:8000/healthz'",
  })
  assert.equal(probe1.ignoredBenignProbe, true)
  assert.equal(probe2.ignoredBenignProbe, true)
  assert.equal(probe2.state.consecutiveSleepPolls, 0)

  tracker.recordTick({ taskId: 't-restart', command: 'sleep 30' })
  tracker.recordTick({ taskId: 't-restart', command: 'sleep 30' })
  const esc = tracker.recordTick({ taskId: 't-restart', command: 'sleep 30' })
  assert.equal(esc.justEscalated, true)
  assert.equal(esc.state.escalated, true)
})

test('auditRepository reports 0 false-positive findings (score 100) on private/rsi itself', () => {
  const rsiRoot = join(import.meta.dirname, '..')
  const report = auditRepository({ root: rsiRoot, mode: 'all', blackboardDb: join(tmpdir(), 'rsi-nonexistent-bb.sqlite3') })
  assert.equal(report.findings.length, 0, `Unexpected findings: ${JSON.stringify(report.findings)}`)
  assert.equal(report.score, 100)
})
