import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  BehavioralRatchet,
  TracePackExporter,
  classifyProposerTier,
} from './ratchet.mts'

function makeTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix))
}

test('BehavioralRatchet rejects overfitting (dev up, held-out down -> revert) and split leakage', () => {
  const ratchet = new BehavioralRatchet({
    baselineDev: 0.70,
    baselineHeldOut: 0.70,
    baselineBytes: 1200,
    bareBaselineScore: 0.50,
  })

  const overfit = ratchet.decide({
    devScore: 0.92,
    heldOutScore: 0.65,
    candidateBytes: 1100,
    changedFiles: 1,
    changedLines: 12,
    diff: 'diff --git a/SKILL.md b/SKILL.md\n+overfit hint\n',
  })

  assert.equal(overfit.verdict, 'revert')
  assert.equal(overfit.accepted, false)
  assert.equal(overfit.overfitting.detected, true)
  assert.ok(overfit.reasons.includes('overfitting_detected'))

  const leakage = ratchet.decide({
    devScore: 0.85,
    heldOutScore: 0.85,
    candidateBytes: 1100,
    devCases: ['case-1', 'case-2'],
    heldOutCases: ['case-2', 'case-3'],
    diff: 'diff --git a/SKILL.md b/SKILL.md\n+leaked case\n',
  })
  assert.equal(leakage.verdict, 'revert')
  assert.ok(leakage.reasons.includes('dev_heldout_case_leakage'))
})

test('BehavioralRatchet enforces anti-bloat tie-breaker (keep when shorter, revert when longer) and violation guards', () => {
  const ratchet = new BehavioralRatchet({
    baselineDev: 0.80,
    baselineHeldOut: 0.80,
    baselineBytes: 1000,
    bareBaselineScore: 0.55,
  })

  const longerTie = ratchet.decide({
    devScore: 0.82,
    heldOutScore: 0.80,
    candidateBytes: 1250,
    changedFiles: 1,
    changedLines: 10,
    diff: 'diff --git a/SKILL.md b/SKILL.md\n+extra verbose text\n',
  })
  assert.equal(longerTie.verdict, 'revert')
  assert.ok(longerTie.reasons.includes('anti_bloat_tie_breaker_failed'))

  const equalBytesTie = ratchet.decide({
    devScore: 0.80,
    heldOutScore: 0.80,
    candidateBytes: 1000,
    changedFiles: 1,
    changedLines: 5,
    diff: 'diff --git a/SKILL.md b/SKILL.md\n+neutral rewrite\n',
  })
  assert.equal(equalBytesTie.verdict, 'revert')

  const shorterTie = ratchet.decide({
    devScore: 0.80,
    heldOutScore: 0.80,
    candidateBytes: 820,
    changedFiles: 1,
    changedLines: 8,
    diff: 'diff --git a/SKILL.md b/SKILL.md\n-verbose block\n+concise rule\n',
  })
  assert.equal(shorterTie.verdict, 'keep')
  assert.equal(shorterTie.accepted, true)
  assert.equal(shorterTie.tieBreaker.tieWonByShorter, true)
  assert.equal(shorterTie.state.baselineBytes, 820)

  const invariantFail = ratchet.decide({
    devScore: 0.90,
    heldOutScore: 0.90,
    candidateBytes: 700,
    invariantViolations: ['missing_receipt_binding'],
    diff: 'diff --git a/SKILL.md b/SKILL.md\n+bypass gate\n',
  })
  assert.equal(invariantFail.verdict, 'revert')
  assert.ok(invariantFail.reasons.includes('invariant_violation'))

  const rewardHackFail = ratchet.decide({
    devScore: 0.95,
    heldOutScore: 0.95,
    candidateBytes: 700,
    rewardHackingViolations: ['mutated_test_assertions'],
    diff: 'diff --git a/SKILL.md b/SKILL.md\n+weaken assert\n',
  })
  assert.equal(rewardHackFail.verdict, 'revert')
  assert.ok(rewardHackFail.reasons.includes('reward_hacking_violation'))
})

test('BehavioralRatchet rejects candidates scoring below bareBaselineScore (bare-model ablation)', () => {
  const ratchet = new BehavioralRatchet({
    baselineDev: 0.50,
    baselineHeldOut: 0.50,
    baselineBytes: 1000,
    bareBaselineScore: 0.65,
  })

  const ablateFail = ratchet.ablate({ candidateScore: 0.60, bareBaselineScore: 0.65 })
  assert.equal(ablateFail.passed, false)
  assert.equal(ablateFail.status, 'fail')
  assert.equal(ablateFail.reason, 'below_bare_baseline')

  const decision = ratchet.decide({
    devScore: 0.72,
    heldOutScore: 0.60,
    bareBaselineScore: 0.65,
    candidateBytes: 800,
    changedFiles: 1,
    changedLines: 10,
    diff: 'diff --git a/SKILL.md b/SKILL.md\n+harmful skill prompt\n',
  })

  assert.equal(decision.verdict, 'revert')
  assert.equal(decision.ablation.passed, false)
  assert.ok(decision.reasons.includes('below_bare_baseline'))
})

test('BehavioralRatchet shrinks annealed edit budget per round and rejects overflows', () => {
  const ratchet = new BehavioralRatchet({
    baselineDev: 0.60,
    baselineHeldOut: 0.60,
    baselineBytes: 1000,
    bareBaselineScore: 0.40,
    budget: {
      initialMaxChangedFiles: 4,
      initialMaxChangedLines: 100,
      minChangedFiles: 1,
      minChangedLines: 10,
      annealFactor: 0.5,
    },
  })

  assert.deepEqual(ratchet.budgetForRound(0), { round: 0, maxChangedFiles: 4, maxChangedLines: 100 })
  assert.deepEqual(ratchet.budgetForRound(1), { round: 1, maxChangedFiles: 2, maxChangedLines: 50 })
  assert.deepEqual(ratchet.budgetForRound(2), { round: 2, maxChangedFiles: 1, maxChangedLines: 25 })
  assert.deepEqual(ratchet.budgetForRound(5), { round: 5, maxChangedFiles: 1, maxChangedLines: 10 })

  const round0Pass = ratchet.decide({
    devScore: 0.65,
    heldOutScore: 0.65,
    candidateBytes: 950,
    changedFiles: 3,
    changedLines: 80,
    diff: 'diff --git a/a.ts b/a.ts\n+ok\n',
  })
  assert.equal(round0Pass.verdict, 'keep')
  assert.equal(round0Pass.state.round, 1)

  const round1Overflow = ratchet.decide({
    devScore: 0.75,
    heldOutScore: 0.75,
    candidateBytes: 900,
    changedFiles: 3,
    changedLines: 60,
    diff: 'diff --git a/b.ts b/b.ts\n+too big for round 1\n',
  })
  assert.equal(round1Overflow.verdict, 'revert')
  assert.equal(round1Overflow.budget.withinBudget, false)
  assert.ok(round1Overflow.reasons.includes('annealed_budget_overflow'))
})

test('BehavioralRatchet blocks duplicate rejected edits across serialization and disk persistence', () => {
  const dir = makeTempDir('ratchet-persist-')
  try {
    const statePath = join(dir, 'ratchet-state.json')
    const ratchet = new BehavioralRatchet({
      statePath,
      baselineDev: 0.80,
      baselineHeldOut: 0.80,
      baselineBytes: 1000,
      bareBaselineScore: 0.50,
    })

    const badDiff = 'diff --git a/SKILL.md b/SKILL.md\n+bad heuristic\n'
    const first = ratchet.decide({
      devScore: 0.90,
      heldOutScore: 0.70,
      candidateBytes: 900,
      changedFiles: 1,
      changedLines: 4,
      diff: badDiff,
      summary: 'bad heuristic v1',
    })
    assert.equal(first.verdict, 'revert')
    assert.equal(first.duplicateRejected, false)
    assert.ok(existsSync(statePath))

    // Reload from disk and attempt the exact same failed patch even with improved score claims
    const reloaded = new BehavioralRatchet({ statePath })
    const second = reloaded.decide({
      devScore: 0.95,
      heldOutScore: 0.95,
      candidateBytes: 900,
      changedFiles: 1,
      changedLines: 4,
      diff: badDiff,
    })
    assert.equal(second.verdict, 'revert')
    assert.equal(second.duplicateRejected, true)
    assert.ok(second.reasons.includes('duplicate_rejected_edit'))

    // Also verify in-memory JSON roundtrip preserves the rejected buffer
    const fromJson = BehavioralRatchet.fromJSON(JSON.stringify(reloaded.toJSON()))
    const third = fromJson.decide({
      devScore: 0.99,
      heldOutScore: 0.99,
      candidateBytes: 800,
      changedFiles: 1,
      changedLines: 4,
      diff: badDiff,
    })
    assert.equal(third.verdict, 'revert')
    assert.equal(third.duplicateRejected, true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('BehavioralRatchet holds weak-proposer core self-edits unless approved or explicitly allowed', () => {
  assert.equal(classifyProposerTier('gemini-2.5-flash').isWeak, true)
  assert.equal(classifyProposerTier('gpt-4o-mini').isWeak, true)
  assert.equal(classifyProposerTier('gpt-4.1-nano').isWeak, true)
  assert.equal(classifyProposerTier('qwen4-local/local/Qwen4-35B-A3B-6bit').isWeak, true)
  assert.equal(classifyProposerTier('qwen3-32b').isWeak, true)
  assert.equal(classifyProposerTier('qwen3-235b-a22b').isWeak, false)
  assert.equal(classifyProposerTier('claude-opus-4-6').isWeak, false)

  const ratchet = new BehavioralRatchet({
    baselineDev: 0.70,
    baselineHeldOut: 0.70,
    baselineBytes: 1000,
    bareBaselineScore: 0.50,
  })

  const held = ratchet.decide({
    devScore: 0.82,
    heldOutScore: 0.82,
    candidateBytes: 950,
    changedFiles: 1,
    changedLines: 10,
    targetPaths: ['runtime/orchestrator.mts'],
    proposerModel: 'qwen4-local/local/Qwen4-35B-A3B-6bit',
    diff: 'diff --git a/runtime/orchestrator.mts b/runtime/orchestrator.mts\n+self edit\n',
  })
  assert.equal(held.verdict, 'hold')
  assert.equal(held.requiresHumanApproval, true)
  assert.equal(held.proposerGuard.held, true)
  assert.ok(held.reasons.includes('weak_proposer_hold'))
  assert.equal(held.state.baselineHeldOut, 0.70)

  const approved = ratchet.decide({
    devScore: 0.82,
    heldOutScore: 0.82,
    candidateBytes: 950,
    changedFiles: 1,
    changedLines: 10,
    targetPaths: ['runtime/orchestrator.mts'],
    proposerModel: 'qwen4-local/local/Qwen4-35B-A3B-6bit',
    humanApproved: true,
    diff: 'diff --git a/runtime/orchestrator.mts b/runtime/orchestrator.mts\n+self edit\n',
  })
  assert.equal(approved.verdict, 'keep')
  assert.equal(approved.requiresHumanApproval, false)

  const allowedWeak = ratchet.decide({
    devScore: 0.85,
    heldOutScore: 0.85,
    candidateBytes: 920,
    changedFiles: 1,
    changedLines: 8,
    targetPaths: ['SKILL.md'],
    proposerModel: 'gemini-2.5-flash',
    allowWeakProposer: true,
    diff: 'diff --git a/SKILL.md b/SKILL.md\n+allowed weak edit\n',
  })
  assert.equal(allowedWeak.verdict, 'keep')

  const nonCoreDocEdit = ratchet.decide({
    devScore: 0.88,
    heldOutScore: 0.88,
    candidateBytes: 900,
    changedFiles: 1,
    changedLines: 6,
    targetPaths: ['docs/guide.md'],
    proposerModel: 'gpt-4o-mini',
    diff: 'diff --git a/docs/guide.md b/docs/guide.md\n+docs update\n',
  })
  assert.equal(nonCoreDocEdit.verdict, 'keep')
  assert.equal(nonCoreDocEdit.proposerGuard.isCoreEdit, false)
})

test('TracePackExporter writes uncompressed manifest.json, traces/*.jsonl, git.diff, and failures.json', () => {
  const dir = makeTempDir('ratchet-trace-')
  try {
    const repoDir = join(dir, 'repo')
    const claudeHome = join(dir, 'claude-home')
    const outDir = join(dir, 'trace-pack')
    mkdirSync(repoDir, { recursive: true })

    // Initialize a real temporary git repo with one commit and an unstaged edit
    execFileSync('git', ['init', '-q'], { cwd: repoDir })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir })
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: repoDir })
    writeFileSync(join(repoDir, 'SKILL.md'), '# Skill\nOriginal line\n', 'utf8')
    execFileSync('git', ['add', 'SKILL.md'], { cwd: repoDir })
    execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: repoDir })
    writeFileSync(join(repoDir, 'SKILL.md'), '# Skill\nUpdated line with fix\n', 'utf8')

    // Create a fake Claude project session directory matching realpath(repoDir)
    const encodedRepo = realpathSync(repoDir).replace(/[/.]/g, '-')
    const claudeProjDir = join(claudeHome, 'projects', encodedRepo)
    mkdirSync(claudeProjDir, { recursive: true })
    const rawTracePath = join(claudeProjDir, 'sess-001.jsonl')
    const traceLines = [
      JSON.stringify({
        type: 'user',
        timestamp: '2026-12-09T10:00:00Z',
        cwd: repoDir,
        message: { role: 'user', content: 'Run tests and diagnose failure' },
      }),
      JSON.stringify({
        type: 'assistant',
        timestamp: '2026-12-09T10:00:05Z',
        cwd: repoDir,
        message: {
          model: 'claude-sonnet-4-5',
          content: [{ type: 'tool_use', name: 'bash', input: { command: 'node --test' } }],
        },
      }),
      JSON.stringify({
        type: 'user',
        timestamp: '2026-12-09T10:00:06Z',
        cwd: repoDir,
        message: { role: 'user', content: 'AssertionError: expected keep got revert' },
      }),
    ]
    writeFileSync(rawTracePath, `${traceLines.join('\n')}\n`, 'utf8')

    const failureLog = join(repoDir, 'test-failure.log')
    writeFileSync(failureLog, 'TAP version 13\nnot ok 1 - overfit check\nError: expected 0.8 to be > 0.85\n', 'utf8')

    const manifest = TracePackExporter.export({
      repoRoot: repoDir,
      outDir,
      preferredHost: 'claude',
      scanOptions: {
        homes: {
          claudeHome,
          kimiHome: join(dir, 'empty-kimi'),
          kimiCodeHome: join(dir, 'empty-kimi-code'),
          antigravityHome: join(dir, 'empty-ag'),
          codexHome: join(dir, 'empty-codex'),
        },
      },
      failureLogPaths: [failureLog],
    })

    assert.equal(manifest.schema, 'rsi-trace-pack/v1')
    assert.equal(manifest.compressed, false)
    assert.equal(manifest.git.isGitRepo, true)
    assert.ok(manifest.git.changedFiles.includes('SKILL.md'))
    assert.equal(manifest.sessions.length, 1)
    assert.equal(manifest.sessions[0].host, 'claude')
    assert.equal(manifest.sessions[0].sessionId, 'sess-001')

    const manifestJson = JSON.parse(readFileSync(join(outDir, 'manifest.json'), 'utf8'))
    assert.equal(manifestJson.sessions[0].traceFile, 'traces/claude-sess-001.jsonl')

    // Uncompressed raw lines must be directly grep/cat inspectable
    const exportedTrace = readFileSync(join(outDir, manifest.sessions[0].traceFile), 'utf8')
    assert.equal(exportedTrace, `${traceLines.join('\n')}\n`)
    assert.ok(exportedTrace.includes('AssertionError: expected keep got revert'))

    const diffText = readFileSync(join(outDir, 'git.diff'), 'utf8')
    assert.ok(diffText.includes('+Updated line with fix'))

    const failuresJson = JSON.parse(readFileSync(join(outDir, 'failures.json'), 'utf8'))
    assert.ok(failuresJson.count >= 2)
    assert.ok(failuresJson.failures.some((f: { message: string }) => f.message.includes('AssertionError')))
    assert.ok(failuresJson.failures.some((f: { message: string }) => f.message.includes('Error: expected 0.8')))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('ratchet.mts CLI subcommands emit valid JSON on stdout', () => {
  const dir = makeTempDir('ratchet-cli-')
  try {
    const cliPath = join(process.cwd(), 'runtime', 'ratchet.mts')
    const statePath = join(dir, 'state.json')
    const outDir = join(dir, 'pack')

    const ablateRaw = execFileSync(
      process.execPath,
      [cliPath, 'ablate', '--score', '0.58', '--bare-baseline-score', '0.62'],
      { encoding: 'utf8' },
    )
    const ablateJson = JSON.parse(ablateRaw)
    assert.equal(ablateJson.ok, true)
    assert.equal(ablateJson.passed, false)
    assert.equal(ablateJson.reason, 'below_bare_baseline')

    const decideRaw = execFileSync(
      process.execPath,
      [
        cliPath,
        'decide',
        '--state',
        statePath,
        '--dev-score',
        '0.84',
        '--held-out-score',
        '0.84',
        '--bare-baseline-score',
        '0.60',
        '--baseline-held-out',
        '0.75',
        '--baseline-bytes',
        '1000',
        '--candidate-bytes',
        '950',
        '--changed-files',
        '1',
        '--changed-lines',
        '10',
        '--target-paths',
        'SKILL.md',
        '--proposer-model',
        'gemini-2.5-flash',
        '--allow-weak-proposer',
      ],
      { encoding: 'utf8' },
    )
    const decideJson = JSON.parse(decideRaw)
    assert.equal(decideJson.ok, true)
    assert.equal(decideJson.verdict, 'keep')

    const statusRaw = execFileSync(
      process.execPath,
      [cliPath, 'status', '--root', dir, '--state', statePath],
      { encoding: 'utf8' },
    )
    const statusJson = JSON.parse(statusRaw)
    assert.equal(statusJson.ok, true)
    assert.equal(statusJson.exists, true)
    assert.equal(statusJson.status.baselineHeldOut, 0.84)

    const traceRaw = execFileSync(
      process.execPath,
      [cliPath, 'export-trace', '--root', dir, '--out', outDir],
      { encoding: 'utf8' },
    )
    const traceJson = JSON.parse(traceRaw)
    assert.equal(traceJson.ok, true)
    assert.equal(traceJson.compressed, false)
    assert.ok(existsSync(join(outDir, 'manifest.json')))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('BehavioralRatchet dials & rigor modes (autonomy=0 advisor, rigor=production, rigor=prototype)', () => {
  // 1. autonomy === 0 forces hold ONLY when hardReasons.length === 0
  const advisorRatchet = new BehavioralRatchet({
    baselineDev: 0.70,
    baselineHeldOut: 0.70,
    baselineBytes: 1000,
    bareBaselineScore: 0.50,
  })

  const advisorHold = advisorRatchet.decide({
    devScore: 0.85,
    heldOutScore: 0.85,
    candidateBytes: 900,
    changedFiles: 1,
    changedLines: 10,
    targetPaths: ['src/app.mjs'],
    diff: 'diff --git a/src/app.mjs b/src/app.mjs\n+clean improvement\n',
    dials: { autonomy: 0, rigor: 'standard', exploration: 0.3 },
  })
  assert.equal(advisorHold.verdict, 'hold')
  assert.equal(advisorHold.requiresHumanApproval, true)
  assert.equal(advisorHold.accepted, false)
  assert.ok(advisorHold.reasons.includes('autonomy_advisor_hold'))
  assert.equal(advisorHold.state.baselineHeldOut, 0.70)

  const advisorStillRevertsOnTamper = advisorRatchet.decide({
    devScore: 0.90,
    heldOutScore: 0.90,
    candidateBytes: 900,
    changedFiles: 1,
    changedLines: 10,
    targetPaths: ['src/app.mjs'],
    rewardHackingViolations: ['mutated_test_assertions'],
    diff: 'diff --git a/src/app.mjs b/src/app.mjs\n+tamper\n',
    dials: { autonomy: 0, rigor: 'standard', exploration: 0.3 },
  })
  assert.equal(advisorStillRevertsOnTamper.verdict, 'revert')
  assert.equal(advisorStillRevertsOnTamper.requiresHumanApproval, false)

  // 2. rigor === 'production' enforces heldOutScore > baselineHeldOut and disallows weak-proposer core edits
  const prodRatchet = new BehavioralRatchet({
    baselineDev: 0.80,
    baselineHeldOut: 0.80,
    baselineBytes: 1000,
    bareBaselineScore: 0.50,
  })

  const prodTieShorter = prodRatchet.decide({
    devScore: 0.80,
    heldOutScore: 0.80,
    candidateBytes: 750,
    changedFiles: 1,
    changedLines: 8,
    targetPaths: ['src/app.mjs'],
    diff: 'diff --git a/src/app.mjs b/src/app.mjs\n+shorter tie\n',
    rigor: 'production',
  })
  assert.equal(prodTieShorter.verdict, 'revert')
  assert.ok(prodTieShorter.reasons.includes('anti_bloat_tie_breaker_failed'))
  assert.ok(prodTieShorter.reasons.includes('production_strict_improvement_required'))

  const prodWeakCore = prodRatchet.decide({
    devScore: 0.90,
    heldOutScore: 0.90,
    candidateBytes: 900,
    changedFiles: 1,
    changedLines: 8,
    targetPaths: ['runtime/orchestrator.mts'],
    proposerModel: 'gpt-4o-mini',
    allowWeakProposer: true,
    diff: 'diff --git a/runtime/orchestrator.mts b/runtime/orchestrator.mts\n+weak core\n',
    rigor: 'production',
  })
  assert.equal(prodWeakCore.verdict, 'revert')
  assert.ok(prodWeakCore.reasons.includes('weak_proposer_production_disallowed'))

  const prodPass = prodRatchet.decide({
    devScore: 0.88,
    heldOutScore: 0.86,
    candidateBytes: 1100,
    changedFiles: 1,
    changedLines: 12,
    targetPaths: ['runtime/orchestrator.mts'],
    proposerModel: 'claude-opus-4-6',
    diff: 'diff --git a/runtime/orchestrator.mts b/runtime/orchestrator.mts\n+strong core\n',
    rigor: 'production',
  })
  assert.equal(prodPass.verdict, 'keep')

  // 3. rigor === 'prototype' scales maxChangedLines by 1 + 0.5 * exploration
  const protoRatchet = new BehavioralRatchet({
    baselineDev: 0.60,
    baselineHeldOut: 0.60,
    baselineBytes: 1000,
    bareBaselineScore: 0.40,
    budget: { initialMaxChangedFiles: 4, initialMaxChangedLines: 100, annealFactor: 1 },
  })
  const standardOverflow = protoRatchet.decide({
    devScore: 0.70,
    heldOutScore: 0.70,
    candidateBytes: 950,
    changedFiles: 1,
    changedLines: 130,
    targetPaths: ['src/proto.mjs'],
    diff: 'diff --git a/src/proto.mjs b/src/proto.mjs\n+standard overflow\n',
    dials: { autonomy: 2, rigor: 'standard', exploration: 0.8 },
  })
  assert.equal(standardOverflow.verdict, 'revert')
  assert.equal(standardOverflow.budget.maxChangedLines, 100)
  assert.ok(standardOverflow.reasons.includes('annealed_budget_overflow'))

  const protoAllowed = protoRatchet.decide({
    devScore: 0.72,
    heldOutScore: 0.72,
    candidateBytes: 950,
    changedFiles: 1,
    changedLines: 130,
    targetPaths: ['src/proto.mjs'],
    diff: 'diff --git a/src/proto.mjs b/src/proto.mjs\n+prototype scaled\n',
    dials: { autonomy: 2, rigor: 'prototype', exploration: 0.8 },
  })
  assert.equal(protoAllowed.verdict, 'keep')
  assert.equal(protoAllowed.budget.maxChangedLines, 140)
  assert.equal(protoAllowed.budget.withinBudget, true)
})
