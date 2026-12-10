import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  DEFAULT_EXECUTION_DIALS,
  DIALS_SCHEMA,
  computeEffectiveGate,
  computeHardRedlinesCap,
  loadDials,
  resetDials,
  resolveDialsPath,
  runCli,
  saveDials,
  validateExecutionDials,
} from './dials.mts'

function makeTmpDir(): string {
  return mkdtempSync(join(tmpdir(), 'rsi-dials-test-'))
}

test('DEFAULT_EXECUTION_DIALS satisfies schema, 6 dimensions, and audit token floor', () => {
  assert.equal(DEFAULT_EXECUTION_DIALS.schema, DIALS_SCHEMA)
  assert.equal(DEFAULT_EXECUTION_DIALS.autonomy, 1)
  assert.equal(DEFAULT_EXECUTION_DIALS.exploration, 0.3)
  assert.equal(DEFAULT_EXECUTION_DIALS.branching_k, 1)
  assert.equal(DEFAULT_EXECUTION_DIALS.rigor, 'standard')
  assert.equal(DEFAULT_EXECUTION_DIALS.taste_anchor, 'guided')
  assert.equal(DEFAULT_EXECUTION_DIALS.budget.max_tasks, 5)
  assert.equal(DEFAULT_EXECUTION_DIALS.budget.max_wall_min, 60)
  assert.equal(DEFAULT_EXECUTION_DIALS.budget.max_tokens, 120_000)
  assert.ok(DEFAULT_EXECUTION_DIALS.budget.max_tokens >= 4096)
  assert.equal(DEFAULT_EXECUTION_DIALS.budget.max_consecutive_failures, 2)

  const validated = validateExecutionDials(DEFAULT_EXECUTION_DIALS)
  assert.deepEqual(validated, DEFAULT_EXECUTION_DIALS)
})

test('resolveDialsPath, loadDials, saveDials (partial budget merge + atomic write), and resetDials', () => {
  const dir = makeTmpDir()
  try {
    const defaultPath = resolveDialsPath(dir)
    assert.equal(defaultPath, join(dir, '.rsi', 'dials.json'))
    assert.equal(resolveDialsPath(dir, 'custom/dials.json'), join(dir, 'custom', 'dials.json'))

    // loadDials does not create file when absent and returns an isolated clone
    const loaded = loadDials(dir)
    assert.equal(existsSync(defaultPath), false)
    loaded.budget.max_tasks = 99
    assert.equal(DEFAULT_EXECUTION_DIALS.budget.max_tasks, 5)

    // saveDials merges partial fields & partial budget atomically
    const saved = saveDials(dir, {
      autonomy: 3,
      exploration: 0.75,
      branching_k: 4,
      rigor: 'production',
      taste_anchor: 'pixel_locked',
      budget: { max_tasks: 12 },
    })
    assert.equal(existsSync(defaultPath), true)
    assert.equal(saved.autonomy, 3)
    assert.equal(saved.exploration, 0.75)
    assert.equal(saved.branching_k, 4)
    assert.equal(saved.rigor, 'production')
    assert.equal(saved.taste_anchor, 'pixel_locked')
    assert.equal(saved.budget.max_tasks, 12)
    assert.equal(saved.budget.max_wall_min, 60)
    assert.equal(saved.budget.max_tokens, 120_000)
    assert.equal(saved.budget.max_consecutive_failures, 2)

    // No stray .tmp files left behind
    const rsiEntries = readdirSync(join(dir, '.rsi'))
    assert.deepEqual(rsiEntries, ['dials.json'])

    // Subsequent loadDials reads persisted file
    const reloaded = loadDials(dir)
    assert.deepEqual(reloaded, saved)

    // resetDials restores defaults
    const reset = resetDials(dir)
    assert.equal(reset.autonomy, DEFAULT_EXECUTION_DIALS.autonomy)
    assert.equal(reset.branching_k, DEFAULT_EXECUTION_DIALS.branching_k)
    assert.equal(reset.budget.max_tasks, DEFAULT_EXECUTION_DIALS.budget.max_tasks)
    assert.equal(JSON.parse(readFileSync(defaultPath, 'utf8')).autonomy, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('validateExecutionDials strictly rejects out-of-range and malformed inputs', () => {
  assert.throws(() => validateExecutionDials(null), /expected JSON object/)
  assert.throws(
    () => validateExecutionDials({ ...DEFAULT_EXECUTION_DIALS, schema: 'bad' }),
    /Invalid ExecutionDials\.schema/,
  )
  assert.throws(
    () => validateExecutionDials({ ...DEFAULT_EXECUTION_DIALS, autonomy: 4 }),
    /Invalid autonomy/,
  )
  assert.throws(
    () => validateExecutionDials({ ...DEFAULT_EXECUTION_DIALS, autonomy: -1 }),
    /Invalid autonomy/,
  )
  assert.throws(
    () => validateExecutionDials({ ...DEFAULT_EXECUTION_DIALS, exploration: 1.1 }),
    /Invalid exploration/,
  )
  assert.throws(
    () => validateExecutionDials({ ...DEFAULT_EXECUTION_DIALS, exploration: Number.NaN }),
    /Invalid exploration/,
  )
  assert.throws(
    () => validateExecutionDials({ ...DEFAULT_EXECUTION_DIALS, branching_k: 5 }),
    /Invalid branching_k/,
  )
  assert.throws(
    () => validateExecutionDials({ ...DEFAULT_EXECUTION_DIALS, branching_k: 0 }),
    /Invalid branching_k/,
  )
  assert.throws(
    () => validateExecutionDials({ ...DEFAULT_EXECUTION_DIALS, rigor: 'yolo' }),
    /Invalid rigor/,
  )
  assert.throws(
    () => validateExecutionDials({ ...DEFAULT_EXECUTION_DIALS, taste_anchor: 'strict' }),
    /Invalid taste_anchor/,
  )
  assert.throws(
    () =>
      validateExecutionDials({
        ...DEFAULT_EXECUTION_DIALS,
        budget: { ...DEFAULT_EXECUTION_DIALS.budget, max_tasks: 0 },
      }),
    /Invalid budget\.max_tasks/,
  )
  assert.throws(
    () =>
      validateExecutionDials({
        ...DEFAULT_EXECUTION_DIALS,
        budget: { ...DEFAULT_EXECUTION_DIALS.budget, max_wall_min: -5 },
      }),
    /Invalid budget\.max_wall_min/,
  )
  assert.throws(
    () =>
      validateExecutionDials({
        ...DEFAULT_EXECUTION_DIALS,
        budget: { ...DEFAULT_EXECUTION_DIALS.budget, max_tokens: 0 },
      }),
    /Invalid budget\.max_tokens/,
  )
  assert.throws(
    () =>
      validateExecutionDials({
        ...DEFAULT_EXECUTION_DIALS,
        budget: { ...DEFAULT_EXECUTION_DIALS.budget, max_consecutive_failures: 1.5 },
      }),
    /Invalid budget\.max_consecutive_failures/,
  )
  assert.throws(
    () => validateExecutionDials({ ...DEFAULT_EXECUTION_DIALS, updated_at: 'not-a-date' }),
    /Invalid ExecutionDials\.updated_at/,
  )

  const dir = makeTmpDir()
  try {
    const badPath = resolveDialsPath(dir)
    saveDials(dir, { autonomy: 2 })
    writeFileSync(badPath, '{"schema":"rsi-dials/v1","autonomy":99}', 'utf8')
    assert.throws(() => loadDials(dir), /Invalid autonomy/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('computeHardRedlinesCap and computeEffectiveGate clamp autonomy accurately', () => {
  const maxDials = { ...DEFAULT_EXECUTION_DIALS, autonomy: 3 as const }

  // 1. Hard redlines clamp to 0
  const prodGate = computeEffectiveGate(maxDials, {
    environmentRole: 'prod',
    changeKind: 'fix',
    reversibility: 'git_revert_only',
    blastRadius: 'single_module',
  })
  assert.equal(prodGate.effective_autonomy, 0)
  assert.equal(prodGate.hard_redline_cap, 0)
  assert.equal(prodGate.clamped, true)
  assert.ok(prodGate.redlines.includes('prod_release'))
  assert.equal(prodGate.reason, 'hard_redline')

  const secCap = computeHardRedlinesCap({ changeKind: 'security_auth', environmentRole: 'local' })
  assert.equal(secCap.maxAutonomy, 0)
  assert.ok(secCap.redlines.includes('acl_bypass'))

  const dirtyCap = computeHardRedlinesCap({ touchesForeignDirtyFiles: true })
  assert.equal(dirtyCap.maxAutonomy, 0)
  assert.ok(dirtyCap.redlines.includes('foreign_dirty_write'))

  // 2. High blast / stateful_migration clamps to 1
  const migrationGate = computeEffectiveGate(maxDials, {
    environmentRole: 'staging',
    reversibility: 'stateful_migration',
    blastRadius: 'single_module',
  })
  assert.equal(migrationGate.effective_autonomy, 1)
  assert.equal(migrationGate.clamped, true)
  assert.equal(migrationGate.reason, 'high_blast_or_migration')

  const infraGate = computeEffectiveGate(maxDials, {
    environmentRole: 'local',
    reversibility: 'git_revert_only',
    blastRadius: 'control_plane_infra',
  })
  assert.equal(infraGate.effective_autonomy, 1)
  assert.equal(infraGate.clamped, true)

  const pubApiGate = computeEffectiveGate(maxDials, {
    blastRadius: 'public_api',
  })
  assert.equal(pubApiGate.effective_autonomy, 1)

  // 3. Cross-module / schema_api clamps to 2
  const crossGate = computeEffectiveGate(maxDials, {
    environmentRole: 'local',
    changeKind: 'feature',
    reversibility: 'git_revert_only',
    blastRadius: 'cross_module',
  })
  assert.equal(crossGate.effective_autonomy, 2)
  assert.equal(crossGate.clamped, true)
  assert.equal(crossGate.reason, 'cross_module_or_schema_cap')

  const schemaGate = computeEffectiveGate(maxDials, {
    changeKind: 'schema_api',
    blastRadius: 'single_module',
  })
  assert.equal(schemaGate.effective_autonomy, 2)
  assert.equal(schemaGate.clamped, true)

  // 4. Safe local single-module stays uncapped at 3
  const safeGate = computeEffectiveGate(maxDials, {
    environmentRole: 'local',
    changeKind: 'fix',
    reversibility: 'git_revert_only',
    blastRadius: 'single_module',
  })
  assert.equal(safeGate.effective_autonomy, 3)
  assert.equal(safeGate.clamped, false)
  assert.equal(safeGate.reason, 'uncapped')

  // 5. Lower requested autonomy is never raised by a higher cap
  const advisorDials = { ...DEFAULT_EXECUTION_DIALS, autonomy: 0 as const }
  const advisorGate = computeEffectiveGate(advisorDials, {
    environmentRole: 'local',
    changeKind: 'fix',
    blastRadius: 'single_module',
  })
  assert.equal(advisorGate.effective_autonomy, 0)
  assert.equal(advisorGate.hard_redline_cap, 3)
  assert.equal(advisorGate.clamped, false)
})

test('CLI supports get, set, reset, and gate subcommands', () => {
  const dir = makeTmpDir()
  try {
    const getBefore = JSON.parse(
      execFileSync(process.execPath, ['runtime/dials.mts', 'get', '--root', dir, '--json'], {
        encoding: 'utf8',
      }),
    ) as { ok: boolean; persisted: boolean; dials: { autonomy: number } }
    assert.equal(getBefore.ok, true)
    assert.equal(getBefore.persisted, false)
    assert.equal(getBefore.dials.autonomy, 1)

    const setRes = JSON.parse(
      execFileSync(
        process.execPath,
        [
          'runtime/dials.mts',
          'set',
          '--root',
          dir,
          '--autonomy',
          '3',
          '--exploration',
          '0.6',
          '--branching-k',
          '3',
          '--rigor',
          'production',
          '--taste-anchor',
          'pixel_locked',
          '--max-tasks',
          '8',
          '--max-tokens',
          '200000',
          '--json',
        ],
        { encoding: 'utf8' },
      ),
    ) as { ok: boolean; dials: { autonomy: number; branching_k: number; budget: { max_tokens: number } } }
    assert.equal(setRes.ok, true)
    assert.equal(setRes.dials.autonomy, 3)
    assert.equal(setRes.dials.branching_k, 3)
    assert.equal(setRes.dials.budget.max_tokens, 200_000)

    const gateRes = JSON.parse(
      execFileSync(
        process.execPath,
        [
          'runtime/dials.mts',
          'gate',
          '--root',
          dir,
          '--blast-radius',
          'cross_module',
          '--env-role',
          'local',
          '--json',
        ],
        { encoding: 'utf8' },
      ),
    ) as { ok: boolean; gate: { effective_autonomy: number; clamped: boolean } }
    assert.equal(gateRes.ok, true)
    assert.equal(gateRes.gate.effective_autonomy, 2)
    assert.equal(gateRes.gate.clamped, true)

    const resetRes = JSON.parse(
      execFileSync(process.execPath, ['runtime/dials.mts', 'reset', '--root', dir, '--json'], {
        encoding: 'utf8',
      }),
    ) as { ok: boolean; dials: { autonomy: number; branching_k: number } }
    assert.equal(resetRes.ok, true)
    assert.equal(resetRes.dials.autonomy, 1)
    assert.equal(resetRes.dials.branching_k, 1)

    // Invalid command exits non-zero (2) via runCli
    assert.equal(runCli(['unknown', '--root', dir, '--json']), 2)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
