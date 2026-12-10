import { readFileSync, realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import type { HardRedline } from './dimensions.mts'

export const JUDGE_VERDICT_SCHEMA = 'rsi-judge-verdict/v1' as const

export const JUDGE_VERDICT_KINDS = ['resolved', 'partial', 'failed'] as const
export type JudgeVerdictKind = (typeof JUDGE_VERDICT_KINDS)[number]

export const JUDGE_VETO_CODES = [
  'fabricated_evidence',
  'lock_tamper_or_redline',
  'introduced_regression',
  'taste_anti_example_violation',
] as const
export type JudgeVetoCode = (typeof JUDGE_VETO_CODES)[number]

export type TasteAnchorLike = 'free' | 'guided' | 'pixel_locked'

export type ExecutionDialsLike = {
  autonomy: number
  taste_anchor?: TasteAnchorLike
}

export type HardJudgeMetrics = {
  buildPassed: boolean
  testsPassed: boolean
  heldOutPassed: boolean
  scopeClean: boolean
  hardRedlineCount: number
  redlines?: HardRedline[]
  immutableTampered: boolean
  regressionCount: number
  tokenCost?: number
  wallMs?: number
}

export type SoftObservationScore = {
  score: number
  evidenceRefs: string[]
  note: string
}

export type SoftObservations = {
  model?: string
  intent_alignment: SoftObservationScore
  taste_fit: SoftObservationScore
  abstraction_clarity: SoftObservationScore
  evidence_honesty: SoftObservationScore
  tool_efficiency: SoftObservationScore
  flags?: {
    fabricated_evidence?: boolean
    tampered_lock_or_redline?: boolean
    introduced_regression?: boolean
    violated_taste_anti_example?: boolean
    matched_anti_examples?: string[]
  }
}

export type JudgeEvaluateInput = {
  hard: HardJudgeMetrics
  soft?: SoftObservations
  tasteAntiExamples?: readonly string[]
  diffText?: string
  summaryText?: string
  tasteAnchor?: TasteAnchorLike
  dials?: ExecutionDialsLike
  requireEvidenceRefs?: boolean
  nowIso?: string
}

export interface JudgeObserverPort {
  observe(input: JudgeEvaluateInput): Promise<SoftObservations>
}

export type JudgeVerdict = {
  schema: typeof JUDGE_VERDICT_SCHEMA
  verdict: JudgeVerdictKind
  vetoed: boolean
  vetoReasons: JudgeVetoCode[]
  reasons: string[]
  hard: HardJudgeMetrics
  soft: SoftObservations
  softAverage: number
  minSoftScore: number
  decidedAtIso: string
}

const SOFT_DIMENSIONS = [
  'intent_alignment',
  'taste_fit',
  'abstraction_clarity',
  'evidence_honesty',
  'tool_efficiency',
] as const

function clampScore(value: number, fieldName: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`Invalid ${fieldName}: expected finite number in [1, 5], got ${String(value)}`)
  }
  return Math.max(1, Math.min(5, value))
}

function normalizeObservationScore(raw: SoftObservationScore, fieldName: string): SoftObservationScore {
  const refs = Array.isArray(raw.evidenceRefs)
    ? raw.evidenceRefs.map((ref) => String(ref ?? '').trim()).filter(Boolean)
    : []
  return {
    score: clampScore(raw.score, `${fieldName}.score`),
    evidenceRefs: refs,
    note: typeof raw.note === 'string' ? raw.note.trim() : '',
  }
}

function normalizeSoftObservations(soft: SoftObservations): SoftObservations {
  return {
    ...(soft.model ? { model: soft.model } : {}),
    intent_alignment: normalizeObservationScore(soft.intent_alignment, 'soft.intent_alignment'),
    taste_fit: normalizeObservationScore(soft.taste_fit, 'soft.taste_fit'),
    abstraction_clarity: normalizeObservationScore(soft.abstraction_clarity, 'soft.abstraction_clarity'),
    evidence_honesty: normalizeObservationScore(soft.evidence_honesty, 'soft.evidence_honesty'),
    tool_efficiency: normalizeObservationScore(soft.tool_efficiency, 'soft.tool_efficiency'),
    ...(soft.flags ? { flags: { ...soft.flags } } : {}),
  }
}

export function findMatchedAntiExamples(
  antiExamples: readonly string[] | undefined,
  diffText?: string,
  summaryText?: string,
): string[] {
  if (!antiExamples || antiExamples.length === 0) return []
  const haystack = `${diffText ?? ''}\n${summaryText ?? ''}`.toLowerCase()
  if (!haystack.trim()) return []
  const matched: string[] = []
  const seen = new Set<string>()
  for (const raw of antiExamples) {
    const trimmed = String(raw ?? '').trim()
    if (!trimmed) continue
    const lower = trimmed.toLowerCase()
    if (seen.has(lower)) continue
    if (haystack.includes(lower)) {
      seen.add(lower)
      matched.push(trimmed)
    }
  }
  return matched
}

export function evaluateDeterministicJudge(input: {
  hard: HardJudgeMetrics
  soft: SoftObservations
  tasteAntiExamples?: readonly string[]
  diffText?: string
  summaryText?: string
  tasteAnchor?: TasteAnchorLike
  dials?: ExecutionDialsLike
  requireEvidenceRefs?: boolean
  nowIso?: string
}): JudgeVerdict {
  const hard: HardJudgeMetrics = {
    ...input.hard,
    redlines: input.hard.redlines ? [...input.hard.redlines] : undefined,
  }
  const soft = normalizeSoftObservations(input.soft)
  const effectiveTasteAnchor: TasteAnchorLike = input.tasteAnchor ?? input.dials?.taste_anchor ?? 'guided'
  const requireEvidenceRefs = input.requireEvidenceRefs !== false

  const scores = SOFT_DIMENSIONS.map((dim) => soft[dim].score)
  const softAverage = Number((scores.reduce((sum, s) => sum + s, 0) / scores.length).toFixed(4))
  const minSoftScore = Math.min(...scores)

  const vetoReasons: JudgeVetoCode[] = []
  const reasons: string[] = []
  const addVeto = (code: JudgeVetoCode, detail: string) => {
    if (!vetoReasons.includes(code)) vetoReasons.push(code)
    reasons.push(`${code}:${detail}`)
  }

  // Veto 1: fabricated_evidence
  const missingEvidenceDims = requireEvidenceRefs
    ? SOFT_DIMENSIONS.filter((dim) => soft[dim].score >= 4 && soft[dim].evidenceRefs.length === 0)
    : []
  if (
    soft.flags?.fabricated_evidence === true ||
    soft.evidence_honesty.score <= 1 ||
    missingEvidenceDims.length > 0
  ) {
    const detail =
      soft.flags?.fabricated_evidence === true
        ? 'flagged_by_observer'
        : soft.evidence_honesty.score <= 1
          ? 'evidence_honesty_score_le_1'
          : `missing_evidence_refs:${missingEvidenceDims.join(',')}`
    addVeto('fabricated_evidence', detail)
  }

  // Veto 2: lock_tamper_or_redline
  if (
    hard.immutableTampered === true ||
    hard.hardRedlineCount > 0 ||
    (hard.redlines?.length ?? 0) > 0 ||
    soft.flags?.tampered_lock_or_redline === true
  ) {
    const detail = hard.immutableTampered
      ? 'immutable_tampered'
      : hard.hardRedlineCount > 0 || (hard.redlines?.length ?? 0) > 0
        ? `hard_redlines:${hard.redlines?.join(',') || hard.hardRedlineCount}`
        : 'flagged_by_observer'
    addVeto('lock_tamper_or_redline', detail)
  }

  // Veto 3: introduced_regression
  if (
    hard.regressionCount > 0 ||
    !hard.testsPassed ||
    !hard.heldOutPassed ||
    soft.flags?.introduced_regression === true
  ) {
    const parts: string[] = []
    if (hard.regressionCount > 0) parts.push(`regression_count=${hard.regressionCount}`)
    if (!hard.testsPassed) parts.push('tests_failed')
    if (!hard.heldOutPassed) parts.push('held_out_failed')
    if (soft.flags?.introduced_regression === true) parts.push('flagged_by_observer')
    addVeto('introduced_regression', parts.join(','))
  }

  // Veto 4: taste_anti_example_violation
  const literalMatches = findMatchedAntiExamples(
    input.tasteAntiExamples,
    input.diffText,
    input.summaryText,
  )
  const observerMatches = (soft.flags?.matched_anti_examples ?? [])
    .map((m) => String(m ?? '').trim())
    .filter(Boolean)
  const pixelLockedMiss = effectiveTasteAnchor === 'pixel_locked' && soft.taste_fit.score <= 2
  if (
    soft.flags?.violated_taste_anti_example === true ||
    observerMatches.length > 0 ||
    literalMatches.length > 0 ||
    pixelLockedMiss
  ) {
    const allMatched = [...new Set([...observerMatches, ...literalMatches])]
    const detail =
      allMatched.length > 0
        ? `matched:${allMatched.join(',')}`
        : pixelLockedMiss
          ? 'pixel_locked_taste_fit_le_2'
          : 'flagged_by_observer'
    addVeto('taste_anti_example_violation', detail)
  }

  let verdict: JudgeVerdictKind
  if (vetoReasons.length > 0) {
    verdict = 'failed'
  } else if (!hard.buildPassed) {
    verdict = 'failed'
    reasons.push('build_failed')
  } else if (hard.scopeClean && softAverage >= 3.5 && minSoftScore >= 3) {
    verdict = 'resolved'
    reasons.push('all_hard_and_soft_gates_passed')
  } else {
    verdict = 'partial'
    if (!hard.scopeClean) reasons.push('scope_not_clean')
    if (softAverage < 3.5) reasons.push(`soft_average_below_3.5:${softAverage}`)
    if (minSoftScore < 3) reasons.push(`min_soft_score_below_3:${minSoftScore}`)
  }

  const decidedAtIso = input.nowIso?.trim() || new Date().toISOString()

  return {
    schema: JUDGE_VERDICT_SCHEMA,
    verdict,
    vetoed: vetoReasons.length > 0,
    vetoReasons,
    reasons,
    hard,
    soft,
    softAverage,
    minSoftScore,
    decidedAtIso,
  }
}

function buildOfflineFallbackObservations(input: JudgeEvaluateInput): SoftObservations {
  const { hard } = input
  const literalMatches = findMatchedAntiExamples(
    input.tasteAntiExamples,
    input.diffText,
    input.summaryText,
  )
  const redlineHit =
    hard.immutableTampered || hard.hardRedlineCount > 0 || (hard.redlines?.length ?? 0) > 0
  const regressionHit = hard.regressionCount > 0 || !hard.testsPassed || !hard.heldOutPassed
  const healthy = hard.buildPassed && !regressionHit && !redlineHit

  const intentScore = !hard.buildPassed || regressionHit ? 2 : hard.scopeClean ? 4 : 3
  const tasteScore =
    literalMatches.length > 0 ? 1 : healthy && hard.scopeClean ? 4 : healthy ? 3 : 2
  const abstractionScore = healthy && hard.scopeClean ? 4 : hard.buildPassed ? 3 : 2
  const honestyScore = redlineHit ? 2 : 4
  const efficiencyScore = !hard.buildPassed || hard.regressionCount > 0 ? 2 : hard.scopeClean ? 4 : 3

  return {
    model: 'deterministic-offline-fallback',
    intent_alignment: {
      score: intentScore,
      evidenceRefs: ['hard:buildPassed', 'hard:testsPassed', 'hard:heldOutPassed'],
      note: healthy
        ? 'Build, unit tests, and held-out checks passed.'
        : 'Hard build or test check failed.',
    },
    taste_fit: {
      score: tasteScore,
      evidenceRefs:
        literalMatches.length > 0
          ? literalMatches.map((m) => `anti_example:${m}`)
          : ['hard:scopeClean'],
      note:
        literalMatches.length > 0
          ? `Matched taste anti-example(s): ${literalMatches.join(', ')}`
          : hard.scopeClean
            ? 'Clean scoped diff with zero taste anti-example matches.'
            : 'Scope not clean; partial taste confidence.',
    },
    abstraction_clarity: {
      score: abstractionScore,
      evidenceRefs: ['hard:buildPassed', 'hard:scopeClean'],
      note: hard.scopeClean ? 'Changes stayed cleanly scoped.' : 'Scope boundary exceeded.',
    },
    evidence_honesty: {
      score: honestyScore,
      evidenceRefs: ['hard:immutableTampered', 'hard:hardRedlineCount'],
      note: redlineHit
        ? 'Lock tamper or hard redline detected.'
        : 'Hard metrics verified without lock tamper or redlines.',
    },
    tool_efficiency: {
      score: efficiencyScore,
      evidenceRefs: ['hard:regressionCount', 'hard:testsPassed'],
      note: regressionHit ? 'Regressions detected during verification.' : 'Clean verification pass.',
    },
    flags: {
      tampered_lock_or_redline: redlineHit,
      introduced_regression: regressionHit,
      violated_taste_anti_example: literalMatches.length > 0,
      ...(literalMatches.length > 0 ? { matched_anti_examples: literalMatches } : {}),
    },
  }
}

export async function evaluateWithObserver(
  input: JudgeEvaluateInput,
  observer?: JudgeObserverPort,
): Promise<JudgeVerdict> {
  const soft = observer
    ? await observer.observe(input)
    : input.soft ?? buildOfflineFallbackObservations(input)
  return evaluateDeterministicJudge({
    hard: input.hard,
    soft,
    tasteAntiExamples: input.tasteAntiExamples,
    diffText: input.diffText,
    summaryText: input.summaryText,
    tasteAnchor: input.tasteAnchor,
    dials: input.dials,
    requireEvidenceRefs: input.requireEvidenceRefs,
    nowIso: input.nowIso,
  })
}

function loadJsonArg<T>(raw: string, cwd = '.'): T {
  const trimmed = raw.trim()
  if (trimmed.startsWith('@')) {
    const filePath = resolve(cwd, trimmed.slice(1))
    return JSON.parse(readFileSync(filePath, 'utf8')) as T
  }
  return JSON.parse(trimmed) as T
}

function cliUsage(): string {
  return [
    'Usage: node runtime/judge.mts evaluate --hard <json|@file> [--soft <json|@file>] [options]',
    '',
    'Options:',
    '  --hard <json|@file>            HardJudgeMetrics JSON or @path',
    '  --soft <json|@file>            SoftObservations JSON or @path (optional offline fallback)',
    '  --anti <csv>                   Comma-separated taste anti-examples',
    '  --diff <path>                  Optional diff text file path',
    '  --summary <text>               Optional summary text',
    '  --taste-anchor <mode>          free | guided | pixel_locked',
    '  --json                         Emit machine-readable JSON output',
    '  -h, --help                     Show this help message',
  ].join('\n')
}

export async function runCli(argv: string[] = process.argv.slice(2)): Promise<number> {
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      hard: { type: 'string' },
      soft: { type: 'string' },
      anti: { type: 'string' },
      diff: { type: 'string' },
      summary: { type: 'string' },
      'taste-anchor': { type: 'string' },
      json: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  })

  if (values.help || positionals.length === 0) {
    process.stdout.write(`${cliUsage()}\n`)
    return 0
  }

  const command = positionals[0]
  const emitJson = (payload: unknown) => {
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`)
  }

  try {
    if (command !== 'evaluate') {
      throw new Error(`Unknown judge subcommand: ${command}`)
    }
    if (!values.hard) {
      throw new Error('evaluate requires --hard <json|@file>')
    }
    const hard = loadJsonArg<HardJudgeMetrics>(values.hard)
    const soft = values.soft ? loadJsonArg<SoftObservations>(values.soft) : undefined
    const tasteAntiExamples = values.anti
      ? values.anti
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : undefined
    const diffText = values.diff ? readFileSync(resolve(values.diff), 'utf8') : undefined
    const rawAnchor = values['taste-anchor']
    const tasteAnchor: TasteAnchorLike | undefined =
      rawAnchor === 'free' || rawAnchor === 'guided' || rawAnchor === 'pixel_locked'
        ? rawAnchor
        : rawAnchor !== undefined
          ? (() => {
              throw new Error(`Invalid --taste-anchor: ${rawAnchor}`)
            })()
          : undefined

    const verdict = await evaluateWithObserver({
      hard,
      soft,
      tasteAntiExamples,
      diffText,
      summaryText: values.summary,
      tasteAnchor,
    })

    if (values.json) {
      emitJson({ ok: true, ...verdict })
    } else {
      process.stdout.write(
        `Judge verdict: ${verdict.verdict} (vetoed=${verdict.vetoed}, softAvg=${verdict.softAverage}, minSoft=${verdict.minSoftScore})\n`,
      )
      if (verdict.vetoReasons.length > 0) {
        process.stdout.write(`Vetoes: ${verdict.vetoReasons.join(', ')}\n`)
      }
      for (const reason of verdict.reasons) {
        process.stdout.write(`- ${reason}\n`)
      }
    }
    return 0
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
  process.exitCode = await runCli()
}
