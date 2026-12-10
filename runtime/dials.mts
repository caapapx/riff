import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import {
  BLAST_RADII,
  CHANGE_KINDS,
  DELIVERY_ACTIONS,
  ENVIRONMENT_ROLES,
  REVERSIBILITY_LEVELS,
  assertChoice,
  isHardRedline,
  type BlastRadius,
  type HardRedline,
  type HardRedlineContext,
} from './dimensions.mts'

export const DIALS_SCHEMA = 'rsi-dials/v1' as const

export const DIALLABLE_AUTONOMY_LEVELS = [0, 1, 2, 3] as const
export type AutonomyLevel = (typeof DIALLABLE_AUTONOMY_LEVELS)[number]
// 0: advisor, 1: step_approval, 2: bounded_autonomy, 3: e2e_managed

export const AUTONOMY_LEVEL_LABELS: Record<AutonomyLevel, string> = {
  0: 'advisor',
  1: 'step_approval',
  2: 'bounded_autonomy',
  3: 'e2e_managed',
}

export const RIGOR_LEVELS = ['prototype', 'standard', 'production'] as const
export type RigorLevel = (typeof RIGOR_LEVELS)[number]

export const TASTE_ANCHOR_MODES = ['free', 'guided', 'pixel_locked'] as const
export type TasteAnchorMode = (typeof TASTE_ANCHOR_MODES)[number]

export type DialsBudget = {
  max_tasks: number
  max_wall_min: number
  max_tokens: number
  max_consecutive_failures: number
}

export type ExecutionDials = {
  schema: 'rsi-dials/v1'
  autonomy: AutonomyLevel
  exploration: number // finite in [0.0, 1.0]
  branching_k: 1 | 2 | 3 | 4 // integer in [1, 4]
  rigor: RigorLevel
  taste_anchor: TasteAnchorMode
  budget: DialsBudget
  updated_at: string
}

export type ExecutionDialsPatch = Partial<Omit<ExecutionDials, 'budget'>> & {
  budget?: Partial<DialsBudget>
}

export type GateTargetContext = HardRedlineContext & {
  blastRadius?: BlastRadius
}

export type EffectiveGateResult = {
  effective_autonomy: AutonomyLevel
  requested_autonomy: AutonomyLevel
  hard_redline_cap: AutonomyLevel
  clamped: boolean
  redlines: HardRedline[]
  reason: string
}

export const DEFAULT_EXECUTION_DIALS: ExecutionDials = {
  schema: DIALS_SCHEMA,
  autonomy: 1,
  exploration: 0.3,
  branching_k: 1,
  rigor: 'standard',
  taste_anchor: 'guided',
  budget: {
    max_tasks: 5,
    max_wall_min: 60,
    max_tokens: 120_000,
    max_consecutive_failures: 2,
  },
  updated_at: '1970-01-01T00:00:00.000Z',
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function cloneDials(dials: ExecutionDials): ExecutionDials {
  return {
    schema: dials.schema,
    autonomy: dials.autonomy,
    exploration: dials.exploration,
    branching_k: dials.branching_k,
    rigor: dials.rigor,
    taste_anchor: dials.taste_anchor,
    budget: { ...dials.budget },
    updated_at: dials.updated_at,
  }
}

function assertPositiveInt(value: unknown, fieldName: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new Error(`Invalid ${fieldName}: expected integer >= 1, got ${String(value)}`)
  }
  return value
}

function assertPositiveFiniteNumber(value: unknown, fieldName: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new Error(`Invalid ${fieldName}: expected finite number > 0, got ${String(value)}`)
  }
  return value
}

function assertAutonomyLevel(value: unknown): AutonomyLevel {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 3) {
    throw new Error(`Invalid autonomy: expected integer in [0, 1, 2, 3], got ${String(value)}`)
  }
  return value as AutonomyLevel
}

function assertExploration(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
    throw new Error(`Invalid exploration: expected finite number in [0.0, 1.0], got ${String(value)}`)
  }
  return Math.round(value * 1000) / 1000
}

function assertBranchingK(value: unknown): 1 | 2 | 3 | 4 {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 4) {
    throw new Error(`Invalid branching_k: expected integer in [1, 2, 3, 4], got ${String(value)}`)
  }
  return value as 1 | 2 | 3 | 4
}

export function resolveDialsPath(repoRoot = '.', explicitPath?: string): string {
  if (explicitPath && explicitPath.trim()) {
    return resolve(repoRoot, explicitPath.trim())
  }
  return resolve(repoRoot, '.rsi', 'dials.json')
}

export function validateExecutionDials(raw: unknown): ExecutionDials {
  if (!isPlainRecord(raw)) {
    throw new Error('Invalid ExecutionDials: expected JSON object')
  }
  if (raw.schema !== DIALS_SCHEMA) {
    throw new Error(`Invalid ExecutionDials.schema: expected "${DIALS_SCHEMA}", got ${String(raw.schema)}`)
  }

  const autonomy = assertAutonomyLevel(raw.autonomy)
  const exploration = assertExploration(raw.exploration)
  const branchingK = assertBranchingK(raw.branching_k)
  const rigor = assertChoice(raw.rigor, RIGOR_LEVELS, 'rigor')
  const tasteAnchor = assertChoice(raw.taste_anchor, TASTE_ANCHOR_MODES, 'taste_anchor')

  if (!isPlainRecord(raw.budget)) {
    throw new Error('Invalid ExecutionDials.budget: expected object')
  }
  const budget: DialsBudget = {
    max_tasks: assertPositiveInt(raw.budget.max_tasks, 'budget.max_tasks'),
    max_wall_min: assertPositiveFiniteNumber(raw.budget.max_wall_min, 'budget.max_wall_min'),
    max_tokens: assertPositiveInt(raw.budget.max_tokens, 'budget.max_tokens'),
    max_consecutive_failures: assertPositiveInt(
      raw.budget.max_consecutive_failures,
      'budget.max_consecutive_failures',
    ),
  }

  const rawUpdatedAt = typeof raw.updated_at === 'string' ? raw.updated_at.trim() : ''
  const parsedMs = rawUpdatedAt ? Date.parse(rawUpdatedAt) : NaN
  if (!rawUpdatedAt || Number.isNaN(parsedMs)) {
    throw new Error('Invalid ExecutionDials.updated_at: expected valid ISO-8601 timestamp')
  }

  return {
    schema: DIALS_SCHEMA,
    autonomy,
    exploration,
    branching_k: branchingK,
    rigor,
    taste_anchor: tasteAnchor,
    budget,
    updated_at: new Date(parsedMs).toISOString(),
  }
}

export function loadDials(repoRoot = '.', explicitPath?: string): ExecutionDials {
  const filePath = resolveDialsPath(repoRoot, explicitPath)
  if (!existsSync(filePath)) {
    return cloneDials(DEFAULT_EXECUTION_DIALS)
  }
  const rawText = readFileSync(filePath, 'utf8')
  const parsed = JSON.parse(rawText) as unknown
  return validateExecutionDials(parsed)
}

function writeJsonAtomic(filePath: string, payload: unknown): void {
  const dir = dirname(filePath)
  mkdirSync(dir, { recursive: true })
  const tmpPath = join(dir, `.dials.${process.pid}.${randomUUID().slice(0, 8)}.tmp`)
  try {
    writeFileSync(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
    renameSync(tmpPath, filePath)
  } catch (err) {
    try {
      if (existsSync(tmpPath)) unlinkSync(tmpPath)
    } catch {
      // Best-effort temp cleanup
    }
    throw err
  }
}

export function saveDials(
  repoRoot: string,
  patch: ExecutionDialsPatch,
  explicitPath?: string,
): ExecutionDials {
  const filePath = resolveDialsPath(repoRoot, explicitPath)
  const base = existsSync(filePath) ? loadDials(repoRoot, explicitPath) : cloneDials(DEFAULT_EXECUTION_DIALS)

  if (patch.budget !== undefined && !isPlainRecord(patch.budget)) {
    throw new Error('Invalid ExecutionDials.budget: expected object')
  }

  const mergedBudget = {
    ...base.budget,
    ...(patch.budget ?? {}),
  }

  const candidate = {
    ...base,
    ...patch,
    schema: patch.schema ?? DIALS_SCHEMA,
    budget: mergedBudget,
    updated_at: patch.updated_at ?? new Date().toISOString(),
  }

  const validated = validateExecutionDials(candidate)
  writeJsonAtomic(filePath, validated)
  return cloneDials(validated)
}

export function resetDials(repoRoot = '.', explicitPath?: string): ExecutionDials {
  const filePath = resolveDialsPath(repoRoot, explicitPath)
  const resetValue: ExecutionDials = {
    ...cloneDials(DEFAULT_EXECUTION_DIALS),
    updated_at: new Date().toISOString(),
  }
  const validated = validateExecutionDials(resetValue)
  writeJsonAtomic(filePath, validated)
  return cloneDials(validated)
}

export function computeHardRedlinesCap(ctx: GateTargetContext): {
  maxAutonomy: AutonomyLevel
  redlines: HardRedline[]
  reason: string
} {
  const redlines = isHardRedline(ctx)
  if (redlines.length > 0) {
    return {
      maxAutonomy: 0,
      redlines,
      reason: 'hard_redline',
    }
  }

  if (
    ctx.reversibility === 'stateful_migration' ||
    ctx.blastRadius === 'control_plane_infra' ||
    ctx.blastRadius === 'public_api'
  ) {
    return {
      maxAutonomy: 1,
      redlines: [],
      reason: 'high_blast_or_migration',
    }
  }

  if (ctx.blastRadius === 'cross_module' || ctx.changeKind === 'schema_api') {
    return {
      maxAutonomy: 2,
      redlines: [],
      reason: 'cross_module_or_schema_cap',
    }
  }

  return {
    maxAutonomy: 3,
    redlines: [],
    reason: 'uncapped',
  }
}

export function computeEffectiveGate(userDials: ExecutionDials, ctx: GateTargetContext): EffectiveGateResult {
  const validatedDials = validateExecutionDials(userDials)
  const cap = computeHardRedlinesCap(ctx)
  const effectiveAutonomy = Math.min(validatedDials.autonomy, cap.maxAutonomy) as AutonomyLevel
  return {
    effective_autonomy: effectiveAutonomy,
    requested_autonomy: validatedDials.autonomy,
    hard_redline_cap: cap.maxAutonomy,
    clamped: effectiveAutonomy < validatedDials.autonomy,
    redlines: cap.redlines,
    reason: cap.reason,
  }
}

function parseFiniteArg(raw: string, name: string): number {
  const n = Number(raw)
  if (!Number.isFinite(n)) {
    throw new Error(`Invalid --${name}: expected finite number, got ${raw}`)
  }
  return n
}

function cliUsage(): string {
  return [
    'Usage: rsi dials <command> [options]',
    '',
    'Commands:',
    '  get       Read current .rsi/dials.json (or defaults when absent)',
    '  set       Update one or more of the 6 execution dials atomically',
    '  reset     Reset .rsi/dials.json back to DEFAULT_EXECUTION_DIALS',
    '  gate      Compute EffectiveGate against HardRedlines and blast radius',
    '',
    'Dial Options (for set):',
    '  --autonomy <0|1|2|3>',
    '  --exploration <0.0..1.0>',
    '  --branching-k <1|2|3|4>',
    '  --rigor <prototype|standard|production>',
    '  --taste-anchor <free|guided|pixel_locked>',
    '  --max-tasks <int>=1',
    '  --max-wall-min <num>>0',
    '  --max-tokens <int>=1',
    '  --max-consecutive-failures <int>=1',
    '',
    'Gate Context Options (for gate):',
    `  --change-kind <${CHANGE_KINDS.join('|')}>`,
    `  --blast-radius <${BLAST_RADII.join('|')}>`,
    `  --reversibility <${REVERSIBILITY_LEVELS.join('|')}>`,
    `  --env-role <${ENVIRONMENT_ROLES.join('|')}>`,
    `  --action <${DELIVERY_ACTIONS.join('|')}>`,
    '  --destructive-migration',
    '  --acl-bypass',
    '  --foreign-dirty',
    '  --failing-checks',
    '',
    'Common Options:',
    '  --root DIR    Repository root (default: .)',
    '  --file PATH   Explicit dials.json path',
    '  --json        Emit machine-readable JSON output',
    '  -h, --help    Show help',
  ].join('\n')
}

export function runCli(argv: string[] = process.argv.slice(2)): number {
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      root: { type: 'string' },
      file: { type: 'string' },
      json: { type: 'boolean' },
      autonomy: { type: 'string' },
      exploration: { type: 'string' },
      'branching-k': { type: 'string' },
      rigor: { type: 'string' },
      'taste-anchor': { type: 'string' },
      'max-tasks': { type: 'string' },
      'max-wall-min': { type: 'string' },
      'max-tokens': { type: 'string' },
      'max-consecutive-failures': { type: 'string' },
      'change-kind': { type: 'string' },
      'blast-radius': { type: 'string' },
      reversibility: { type: 'string' },
      'env-role': { type: 'string' },
      action: { type: 'string' },
      'destructive-migration': { type: 'boolean' },
      'acl-bypass': { type: 'boolean' },
      'foreign-dirty': { type: 'boolean' },
      'failing-checks': { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  })

  if (values.help || positionals.length === 0) {
    process.stdout.write(`${cliUsage()}\n`)
    return 0
  }

  const command = positionals[0]
  const root = values.root ?? '.'
  const filePath = resolveDialsPath(root, values.file)

  const emitJson = (payload: unknown) => {
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`)
  }

  try {
    if (command === 'get') {
      const dials = loadDials(root, values.file)
      if (values.json) {
        emitJson({ ok: true, path: filePath, persisted: existsSync(filePath), dials })
      } else {
        process.stdout.write(
          [
            `ExecutionDials (${filePath}${existsSync(filePath) ? '' : ' [default]'})`,
            `  autonomy=${dials.autonomy} (${AUTONOMY_LEVEL_LABELS[dials.autonomy]})`,
            `  exploration=${dials.exploration} branching_k=${dials.branching_k}`,
            `  rigor=${dials.rigor} taste_anchor=${dials.taste_anchor}`,
            `  budget: max_tasks=${dials.budget.max_tasks} max_wall_min=${dials.budget.max_wall_min} max_tokens=${dials.budget.max_tokens} max_consecutive_failures=${dials.budget.max_consecutive_failures}`,
          ].join('\n') + '\n',
        )
      }
      return 0
    }

    if (command === 'set') {
      const patch: ExecutionDialsPatch = {}
      const budgetPatch: Partial<DialsBudget> = {}
      let hasChange = false

      if (values.autonomy !== undefined) {
        patch.autonomy = assertAutonomyLevel(parseFiniteArg(values.autonomy, 'autonomy'))
        hasChange = true
      }
      if (values.exploration !== undefined) {
        patch.exploration = assertExploration(parseFiniteArg(values.exploration, 'exploration'))
        hasChange = true
      }
      if (values['branching-k'] !== undefined) {
        patch.branching_k = assertBranchingK(parseFiniteArg(values['branching-k'], 'branching-k'))
        hasChange = true
      }
      if (values.rigor !== undefined) {
        patch.rigor = assertChoice(values.rigor, RIGOR_LEVELS, 'rigor')
        hasChange = true
      }
      if (values['taste-anchor'] !== undefined) {
        patch.taste_anchor = assertChoice(values['taste-anchor'], TASTE_ANCHOR_MODES, 'taste-anchor')
        hasChange = true
      }
      if (values['max-tasks'] !== undefined) {
        budgetPatch.max_tasks = assertPositiveInt(parseFiniteArg(values['max-tasks'], 'max-tasks'), 'max-tasks')
        hasChange = true
      }
      if (values['max-wall-min'] !== undefined) {
        budgetPatch.max_wall_min = assertPositiveFiniteNumber(
          parseFiniteArg(values['max-wall-min'], 'max-wall-min'),
          'max-wall-min',
        )
        hasChange = true
      }
      if (values['max-tokens'] !== undefined) {
        budgetPatch.max_tokens = assertPositiveInt(parseFiniteArg(values['max-tokens'], 'max-tokens'), 'max-tokens')
        hasChange = true
      }
      if (values['max-consecutive-failures'] !== undefined) {
        budgetPatch.max_consecutive_failures = assertPositiveInt(
          parseFiniteArg(values['max-consecutive-failures'], 'max-consecutive-failures'),
          'max-consecutive-failures',
        )
        hasChange = true
      }

      if (!hasChange) {
        throw new Error('set requires at least one dial option (e.g. --autonomy 2 --branching-k 3)')
      }
      if (Object.keys(budgetPatch).length > 0) {
        patch.budget = budgetPatch
      }

      const dials = saveDials(root, patch, values.file)
      if (values.json) {
        emitJson({ ok: true, path: filePath, dials })
      } else {
        process.stdout.write(
          `Saved ${filePath}: autonomy=${dials.autonomy} exploration=${dials.exploration} branching_k=${dials.branching_k} rigor=${dials.rigor} taste_anchor=${dials.taste_anchor}\n`,
        )
      }
      return 0
    }

    if (command === 'reset') {
      const dials = resetDials(root, values.file)
      if (values.json) {
        emitJson({ ok: true, path: filePath, dials })
      } else {
        process.stdout.write(`Reset ${filePath} to defaults (autonomy=${dials.autonomy}, rigor=${dials.rigor})\n`)
      }
      return 0
    }

    if (command === 'gate') {
      const dials = loadDials(root, values.file)
      const ctx: GateTargetContext = {
        ...(values['change-kind'] !== undefined
          ? { changeKind: assertChoice(values['change-kind'], CHANGE_KINDS, 'change-kind') }
          : {}),
        ...(values['blast-radius'] !== undefined
          ? { blastRadius: assertChoice(values['blast-radius'], BLAST_RADII, 'blast-radius') }
          : {}),
        ...(values.reversibility !== undefined
          ? { reversibility: assertChoice(values.reversibility, REVERSIBILITY_LEVELS, 'reversibility') }
          : {}),
        ...(values['env-role'] !== undefined
          ? { environmentRole: assertChoice(values['env-role'], ENVIRONMENT_ROLES, 'env-role') }
          : {}),
        ...(values.action !== undefined
          ? { action: assertChoice(values.action, DELIVERY_ACTIONS, 'action') }
          : {}),
        ...(values['destructive-migration'] ? { destructiveMigration: true } : {}),
        ...(values['acl-bypass'] ? { aclBypassRequested: true } : {}),
        ...(values['foreign-dirty'] ? { touchesForeignDirtyFiles: true } : {}),
        ...(values['failing-checks'] ? { failingRequiredChecks: true } : {}),
      }
      const gate = computeEffectiveGate(dials, ctx)
      if (values.json) {
        emitJson({ ok: true, path: filePath, dials, context: ctx, gate })
      } else {
        process.stdout.write(
          `EffectiveGate: requested=${gate.requested_autonomy} cap=${gate.hard_redline_cap} effective=${gate.effective_autonomy} clamped=${gate.clamped} reason=${gate.reason}${gate.redlines.length ? ` redlines=[${gate.redlines.join(',')}]` : ''}\n`,
        )
      }
      return 0
    }

    throw new Error(`Unknown command: ${command}`)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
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
