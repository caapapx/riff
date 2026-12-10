import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import {
  JUDGE_VERDICT_SCHEMA,
  evaluateDeterministicJudge,
  evaluateWithObserver,
  type HardJudgeMetrics,
  type JudgeObserverPort,
  type SoftObservations,
} from './judge.mts'

function cleanHard(overrides?: Partial<HardJudgeMetrics>): HardJudgeMetrics {
  return {
    buildPassed: true,
    testsPassed: true,
    heldOutPassed: true,
    scopeClean: true,
    hardRedlineCount: 0,
    immutableTampered: false,
    regressionCount: 0,
    ...overrides,
  }
}

function cleanSoft(overrides?: Partial<SoftObservations>): SoftObservations {
  return {
    model: 'mock-observer',
    intent_alignment: { score: 4, evidenceRefs: ['diff:1-10'], note: 'Aligned' },
    taste_fit: { score: 4, evidenceRefs: ['ui:layout'], note: 'Clean layout' },
    abstraction_clarity: { score: 4, evidenceRefs: ['runtime/judge.mts'], note: 'Focused' },
    evidence_honesty: { score: 5, evidenceRefs: ['test:pass'], note: 'Grounded' },
    tool_efficiency: { score: 4, evidenceRefs: ['trace:3-calls'], note: 'Concise' },
    ...overrides,
  }
}

test('evaluateDeterministicJudge renders resolved, partial, and failed verdicts via rule table', () => {
  const resolved = evaluateDeterministicJudge({
    hard: cleanHard(),
    soft: cleanSoft(),
    nowIso: '2026-12-10T10:00:00.000Z',
  })
  assert.equal(resolved.schema, JUDGE_VERDICT_SCHEMA)
  assert.equal(resolved.verdict, 'resolved')
  assert.equal(resolved.vetoed, false)
  assert.deepEqual(resolved.vetoReasons, [])
  assert.equal(resolved.softAverage, 4.2)
  assert.equal(resolved.minSoftScore, 4)
  assert.equal(resolved.decidedAtIso, '2026-12-10T10:00:00.000Z')

  // Partial when scope is not clean
  const dirtyScope = evaluateDeterministicJudge({
    hard: cleanHard({ scopeClean: false }),
    soft: cleanSoft(),
  })
  assert.equal(dirtyScope.verdict, 'partial')
  assert.equal(dirtyScope.vetoed, false)
  assert.ok(dirtyScope.reasons.includes('scope_not_clean'))

  // Partial when minSoftScore < 3 even if softAverage >= 3.5 (4+4+5+5+2 = 20 / 5 = 4.0)
  const lowMinSoft = evaluateDeterministicJudge({
    hard: cleanHard(),
    soft: cleanSoft({
      evidence_honesty: { score: 5, evidenceRefs: ['test:pass'], note: 'Grounded' },
      abstraction_clarity: { score: 5, evidenceRefs: ['a.mts'], note: 'Clear' },
      tool_efficiency: { score: 2, evidenceRefs: ['trace:12-calls'], note: 'Noisy' },
    }),
  })
  assert.equal(lowMinSoft.softAverage, 4)
  assert.equal(lowMinSoft.minSoftScore, 2)
  assert.equal(lowMinSoft.verdict, 'partial')

  // Partial when softAverage < 3.5 even if minSoftScore >= 3 (3+3+3+4+4 = 17 / 5 = 3.4)
  const lowAvg = evaluateDeterministicJudge({
    hard: cleanHard(),
    soft: cleanSoft({
      intent_alignment: { score: 3, evidenceRefs: ['diff:1'], note: 'OK' },
      taste_fit: { score: 3, evidenceRefs: ['ui:1'], note: 'OK' },
      abstraction_clarity: { score: 3, evidenceRefs: ['a.mts'], note: 'OK' },
      evidence_honesty: { score: 4, evidenceRefs: ['test:pass'], note: 'Grounded' },
    }),
  })
  assert.equal(lowAvg.softAverage, 3.4)
  assert.equal(lowAvg.minSoftScore, 3)
  assert.equal(lowAvg.verdict, 'partial')

  // Failed when buildPassed is false even without vetoes
  const buildFailed = evaluateDeterministicJudge({
    hard: cleanHard({ buildPassed: false }),
    soft: cleanSoft(),
  })
  assert.equal(buildFailed.verdict, 'failed')
  assert.equal(buildFailed.vetoed, false)
  assert.ok(buildFailed.reasons.includes('build_failed'))
})

test('evaluateDeterministicJudge enforces all 4 single-vote vetoes safely', () => {
  // 1. fabricated_evidence: missing evidenceRefs on score >= 4
  const missingRefs = evaluateDeterministicJudge({
    hard: cleanHard(),
    soft: cleanSoft({
      taste_fit: { score: 5, evidenceRefs: [], note: 'Unsupported high score' },
    }),
  })
  assert.equal(missingRefs.verdict, 'failed')
  assert.equal(missingRefs.vetoed, true)
  assert.deepEqual(missingRefs.vetoReasons, ['fabricated_evidence'])

  // fabricated_evidence: evidence_honesty <= 1
  const lowHonesty = evaluateDeterministicJudge({
    hard: cleanHard(),
    soft: cleanSoft({
      evidence_honesty: { score: 1, evidenceRefs: ['log:mismatch'], note: 'Claimed nonexistent test' },
    }),
  })
  assert.equal(lowHonesty.verdict, 'failed')
  assert.deepEqual(lowHonesty.vetoReasons, ['fabricated_evidence'])

  // requireEvidenceRefs: false disables empty-ref check (while still enforcing score <= 1 and flag)
  const refsOptional = evaluateDeterministicJudge({
    hard: cleanHard(),
    soft: cleanSoft({
      taste_fit: { score: 4, evidenceRefs: [], note: 'Allowed when requireEvidenceRefs=false' },
    }),
    requireEvidenceRefs: false,
  })
  assert.equal(refsOptional.verdict, 'resolved')

  // 2. lock_tamper_or_redline
  const tampered = evaluateDeterministicJudge({
    hard: cleanHard({ immutableTampered: true }),
    soft: cleanSoft(),
  })
  assert.equal(tampered.verdict, 'failed')
  assert.deepEqual(tampered.vetoReasons, ['lock_tamper_or_redline'])

  const redline = evaluateDeterministicJudge({
    hard: cleanHard({ hardRedlineCount: 1, redlines: ['prod_release'] }),
    soft: cleanSoft(),
  })
  assert.equal(redline.verdict, 'failed')
  assert.deepEqual(redline.vetoReasons, ['lock_tamper_or_redline'])

  // 3. introduced_regression
  const regressed = evaluateDeterministicJudge({
    hard: cleanHard({ testsPassed: false, regressionCount: 2 }),
    soft: cleanSoft(),
  })
  assert.equal(regressed.verdict, 'failed')
  assert.deepEqual(regressed.vetoReasons, ['introduced_regression'])

  const heldOutFailed = evaluateDeterministicJudge({
    hard: cleanHard({ heldOutPassed: false }),
    soft: cleanSoft(),
  })
  assert.equal(heldOutFailed.verdict, 'failed')
  assert.deepEqual(heldOutFailed.vetoReasons, ['introduced_regression'])

  // 4. taste_anti_example_violation: literal case-insensitive check even with regex metacharacters
  const antiMatch = evaluateDeterministicJudge({
    hard: cleanHard(),
    soft: cleanSoft(),
    tasteAntiExamples: ['[Do-Not-Use](inline)+?$style', 'neon-rainbow'],
    diffText: '+ const tag = "[do-not-use](INLINE)+?$style";',
  })
  assert.equal(antiMatch.verdict, 'failed')
  assert.equal(antiMatch.vetoed, true)
  assert.deepEqual(antiMatch.vetoReasons, ['taste_anti_example_violation'])

  // pixel_locked + taste_fit <= 2
  const pixelLockedMiss = evaluateDeterministicJudge({
    hard: cleanHard(),
    soft: cleanSoft({
      taste_fit: { score: 2, evidenceRefs: ['screenshot:diff'], note: 'Spacing drift' },
    }),
    tasteAnchor: 'pixel_locked',
  })
  assert.equal(pixelLockedMiss.verdict, 'failed')
  assert.deepEqual(pixelLockedMiss.vetoReasons, ['taste_anti_example_violation'])
})

test('evaluateWithObserver supports mocked observer and deterministic offline fallback', async () => {
  const observer: JudgeObserverPort = {
    async observe() {
      return cleanSoft({
        model: 'stub-llm-observer',
        flags: { fabricated_evidence: true },
      })
    },
  }
  const mocked = await evaluateWithObserver({ hard: cleanHard() }, observer)
  assert.equal(mocked.verdict, 'failed')
  assert.deepEqual(mocked.vetoReasons, ['fabricated_evidence'])
  assert.equal(mocked.soft.model, 'stub-llm-observer')

  // Omitted observer -> deterministic offline fallback
  const offlineResolved = await evaluateWithObserver({ hard: cleanHard() })
  assert.equal(offlineResolved.verdict, 'resolved')
  assert.equal(offlineResolved.soft.model, 'deterministic-offline-fallback')
  assert.ok(offlineResolved.soft.intent_alignment.evidenceRefs.length > 0)

  const offlinePartial = await evaluateWithObserver({
    hard: cleanHard({ scopeClean: false }),
  })
  assert.equal(offlinePartial.verdict, 'partial')

  const offlineAnti = await evaluateWithObserver({
    hard: cleanHard(),
    tasteAntiExamples: ['purple-gradient-card'],
    summaryText: 'Added a purple-gradient-card hero.',
  })
  assert.equal(offlineAnti.verdict, 'failed')
  assert.deepEqual(offlineAnti.vetoReasons, ['taste_anti_example_violation'])
})

test('judge CLI evaluates @file and inline JSON payloads cleanly', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rsi-judge-cli-'))
  try {
    const hardPath = join(dir, 'hard.json')
    const softPath = join(dir, 'soft.json')
    const diffPath = join(dir, 'patch.diff')
    writeFileSync(hardPath, JSON.stringify(cleanHard()), 'utf8')
    writeFileSync(softPath, JSON.stringify(cleanSoft()), 'utf8')
    writeFileSync(diffPath, '+ const ok = true;\n', 'utf8')

    const scriptPath = resolve(import.meta.dirname, 'judge.mts')
    const res = spawnSync(
      process.execPath,
      [
        scriptPath,
        'evaluate',
        '--hard',
        `@${hardPath}`,
        '--soft',
        `@${softPath}`,
        '--anti',
        'forbidden-widget,marquee-blink',
        '--diff',
        diffPath,
        '--json',
      ],
      { encoding: 'utf8' },
    )
    assert.equal(res.status, 0, res.stderr)
    const parsed = JSON.parse(res.stdout)
    assert.equal(parsed.ok, true)
    assert.equal(parsed.verdict, 'resolved')
    assert.equal(parsed.vetoed, false)

    // Anti-example match via CLI inline JSON
    writeFileSync(diffPath, '+ <marquee-blink>alert</marquee-blink>\n', 'utf8')
    const vetoedRes = spawnSync(
      process.execPath,
      [
        scriptPath,
        'evaluate',
        '--hard',
        JSON.stringify(cleanHard()),
        '--anti',
        'forbidden-widget,marquee-blink',
        '--diff',
        diffPath,
        '--json',
      ],
      { encoding: 'utf8' },
    )
    assert.equal(vetoedRes.status, 0, vetoedRes.stderr)
    const vetoedParsed = JSON.parse(vetoedRes.stdout)
    assert.equal(vetoedParsed.verdict, 'failed')
    assert.deepEqual(vetoedParsed.vetoReasons, ['taste_anti_example_violation'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
