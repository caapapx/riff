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
  formatResourceSignal,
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
    const bbJson = JSON.parse(bbOut) as { ok: boolean; entryCount: number; openIssueCount: number }
    assert.equal(bbJson.ok, true)
    assert.equal(bbJson.entryCount, 0)
    assert.equal(bbJson.openIssueCount, 0)
  } finally {
    rmSync(tmpRepo, { recursive: true, force: true })
  }
})
