import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  AutoAdvanceController,
  InboxWakeupDaemon,
  getAutopilotStatus,
  runAutopilotCycle,
  runBestOfKCycle,
  selectBestOfKCandidate,
} from './autopilot.mts'
import { DEFAULT_EXECUTION_DIALS, type ExecutionDials } from './dials.mts'
import { ApprovalInbox } from './inbox.mts'
import { CompoundMemoryStore } from './memory.mts'

function initTempGitRepo(prefix: string): { dir: string; mainSha: string } {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.email', 'rsi-test@example.com'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.name', 'RSI Test'], { cwd: dir, stdio: 'ignore' })
  mkdirSync(join(dir, 'src'), { recursive: true })
  mkdirSync(join(dir, 'tests'), { recursive: true })
  writeFileSync(join(dir, 'src', 'app.mjs'), 'export const version = 1\n', 'utf8')
  writeFileSync(
    join(dir, 'tests', 'app.test.mjs'),
    "import assert from 'node:assert/strict'\nimport { version } from '../src/app.mjs'\nassert.ok(version >= 1)\n",
    'utf8',
  )
  execFileSync('git', ['add', '-A'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, stdio: 'ignore' })
  const mainSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim()
  return { dir, mainSha }
}

function writeMockDriverScript(dir: string): string {
  const scriptPath = join(dir, 'mock-driver.mjs')
  const script = `
import { readFileSync, writeFileSync } from 'node:fs'

const prompt = readFileSync(0, 'utf8')
const argv = process.argv.slice(2)
const resumeIdx = argv.indexOf('--resume')
const resumeId = resumeIdx >= 0 ? argv[resumeIdx + 1] : process.env.RSI_RESUME_SESSION_ID || ''

if (process.env.MOCK_FAIL_ON_RESUME === '1' && resumeId) {
  process.stderr.write('resume session expired\\n')
  process.exit(1)
}

if (process.env.MOCK_REWORK_ANNOTATION_MARKER || process.env.RSI_HUMAN_ANNOTATION) {
  const note = process.env.RSI_HUMAN_ANNOTATION || ''
  writeFileSync('src/app.mjs', 'export const version = 2\\nexport const note = ' + JSON.stringify(note) + '\\nexport const promptSawNote = ' + JSON.stringify(prompt.includes(note)) + '\\n', 'utf8')
  process.stdout.write(JSON.stringify({
    session_id: 'sess-rework-2',
    result: 'Applied rework annotation',
    is_error: false,
    total_cost_usd: 0.01,
    num_turns: 1
  }) + '\\n')
  process.exit(0)
}

if (process.env.MOCK_TAMPER_IMMUTABLE === '1') {
  writeFileSync('tests/app.test.mjs', '// tampered\\n', 'utf8')
} else {
  writeFileSync('src/app.mjs', 'export const version = 2\\n', 'utf8')
}

process.stdout.write(JSON.stringify({
  session_id: 'sess-initial-1',
  result: 'Updated src/app.mjs',
  is_error: false,
  total_cost_usd: 0.02,
  num_turns: 2
}) + '\\n')
`
  writeFileSync(scriptPath, script, 'utf8')
  return scriptPath
}

test('E2E: discover -> dispatch -> verify -> ratchet -> inbox -> rework -> approved on isolated branch only', async () => {
  const { dir, mainSha } = initTempGitRepo('rsi-autopilot-e2e-')
  const helperDir = mkdtempSync(join(tmpdir(), 'rsi-autopilot-helper-'))
  const wtParent = join(helperDir, 'worktrees')
  const inboxDbPath = join(helperDir, 'inbox.sqlite3')
  const ratchetStatePath = join(helperDir, 'ratchet.json')
  const receiptDir = join(helperDir, 'receipts')

  try {
    const mockScript = writeMockDriverScript(helperDir)
    // Add .rsi/backlog.json so DiscoveryScheduler discovers the candidate (untracked, doesn't change main HEAD)
    mkdirSync(join(dir, '.rsi'), { recursive: true })
    writeFileSync(
      join(dir, '.rsi', 'backlog.json'),
      JSON.stringify({
        tasks: [
          {
            id: 'feat-v2',
            goal: 'Bump app version to 2',
            why: 'Test full autopilot loop',
            owns: ['src/app.mjs'],
          },
        ],
      }),
      'utf8',
    )

    // 1. Discover -> Dispatch -> Verify -> Ratchet -> Inbox
    const cycle1 = await runAutopilotCycle({
      repoRoot: dir,
      inboxDbPath,
      ratchetStatePath,
      worktreeParentDir: wtParent,
      adapter: 'claude',
      model: 'spark/spark-x2.6',
      binary: process.execPath,
      args: [mockScript],
      sandbox: false,
      verifyCommand: { command: process.execPath, args: ['tests/app.test.mjs'] },
    })

    assert.equal(cycle1.ok, true)
    assert.equal(cycle1.status, 'enqueued')
    assert.equal(cycle1.task?.taskId, 'feat-v2')
    assert.equal(cycle1.ratchetDecision?.verdict, 'keep')
    assert.ok(cycle1.card)
    assert.equal(cycle1.card.status, 'pending')
    assert.equal(cycle1.card.kind, 'diff')
    assert.equal(cycle1.card.sessionId, 'sess-initial-1')
    assert.equal(cycle1.card.adapter, 'claude')
    assert.equal(cycle1.card.model, 'spark/spark-x2.6')
    assert.ok(cycle1.card.branchName.startsWith('rsi/'))
    assert.equal(existsSync(cycle1.card.worktreePath), true)
    assert.match(cycle1.card.diffExcerpt, /version = 2/)

    // 2. Human decides REWORK with annotation -> InboxWakeupDaemon executes in existing worktree
    const inbox = new ApprovalInbox(inboxDbPath)
    inbox.decide(cycle1.card.id, {
      decision: 'rework',
      annotation: 'Include audit comment for v2',
    })
    inbox.close()

    const daemon = new InboxWakeupDaemon({
      repoRoot: dir,
      inboxDbPath,
      ratchetStatePath,
      receiptDir,
      adapter: 'claude',
      model: 'spark/spark-x2.6',
      binary: process.execPath,
      // Test fallback fresh turn when --resume exits non-zero
      args: [mockScript],
      env: { MOCK_FAIL_ON_RESUME: '1' },
      sandbox: false,
      verifyCommand: { command: process.execPath, args: ['tests/app.test.mjs'] },
    })

    const reworkSummary = await daemon.processOnce(dir)
    assert.equal(reworkSummary.ok, true)
    assert.equal(reworkSummary.processedCount, 1)
    assert.equal(reworkSummary.results[0].action, 'reworked')
    assert.equal(reworkSummary.results[0].sessionId, 'sess-rework-2')

    const inboxAfterRework = new ApprovalInbox(inboxDbPath)
    const oldCard = inboxAfterRework.get(cycle1.card.id)!
    assert.ok(oldCard.consumedAt)
    assert.equal(JSON.parse(oldCard.consumedReceiptJson).usedFallbackFreshTurn, true)

    const newCardId = reworkSummary.results[0].newCardId!
    const reworkedCard = inboxAfterRework.get(newCardId)!
    assert.equal(reworkedCard.status, 'pending')
    assert.equal(reworkedCard.parentCardId, cycle1.card.id)
    assert.equal(reworkedCard.worktreePath, cycle1.card.worktreePath)
    assert.equal(reworkedCard.branchName, cycle1.card.branchName)

    // Confirm annotation was injected into prompt & applied in existing worktree
    const updatedApp = readFileSync(join(reworkedCard.worktreePath, 'src', 'app.mjs'), 'utf8')
    assert.match(updatedApp, /Include audit comment for v2/)
    assert.match(updatedApp, /promptSawNote = true/)

    // 3. Human APPROVES reworked card -> commits ONLY on isolated rsi/* branch; main HEAD unchanged
    inboxAfterRework.decide(reworkedCard.id, { decision: 'approved', annotation: 'Ship branch' })
    inboxAfterRework.close()

    const approveSummary = await daemon.processOnce(dir, { env: {} })
    assert.equal(approveSummary.ok, true)
    assert.equal(approveSummary.processedCount, 1)
    assert.equal(approveSummary.results[0].action, 'committed')
    assert.equal(approveSummary.results[0].branchName, reworkedCard.branchName)
    assert.ok(approveSummary.results[0].commitSha)
    assert.ok(approveSummary.results[0].receiptPath && existsSync(approveSummary.results[0].receiptPath))

    const receiptJson = JSON.parse(readFileSync(approveSummary.results[0].receiptPath!, 'utf8')) as {
      prReady: boolean
      mergedToMain: boolean
      pushedToRemote: boolean
      mainHeadSha: string
      commitSha: string
    }
    assert.equal(receiptJson.prReady, true)
    assert.equal(receiptJson.mergedToMain, false)
    assert.equal(receiptJson.pushedToRemote, false)
    assert.equal(receiptJson.mainHeadSha, mainSha)
    assert.notEqual(receiptJson.commitSha, mainSha)

    // Verify main branch & main HEAD SHA on disk are completely untouched
    const currentMainBranch = execFileSync('git', ['-C', dir, 'rev-parse', '--abbrev-ref', 'HEAD'], { encoding: 'utf8' }).trim()
    const currentMainSha = execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
    assert.equal(currentMainBranch, 'main')
    assert.equal(currentMainSha, mainSha)

    // Idempotent check: second processOnce() must process 0 items
    const secondPass = await daemon.processOnce(dir)
    assert.equal(secondPass.processedCount, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
    rmSync(helperDir, { recursive: true, force: true })
  }
})

test('E2E: rejected decision rolls back worktree & branch; failing verify exports TracePack and reverts', async () => {
  const { dir, mainSha } = initTempGitRepo('rsi-autopilot-reject-')
  const helperDir = mkdtempSync(join(tmpdir(), 'rsi-autopilot-reject-helper-'))
  const wtParent = join(helperDir, 'worktrees')
  const inboxDbPath = join(helperDir, 'inbox.sqlite3')
  const ratchetStatePath = join(helperDir, 'ratchet.json')
  const traceOutDir = join(helperDir, 'trace-pack')

  try {
    const mockScript = writeMockDriverScript(helperDir)

    // 1. Enqueue card then REJECT it
    const cycleOk = await runAutopilotCycle({
      repoRoot: dir,
      inboxDbPath,
      ratchetStatePath,
      worktreeParentDir: wtParent,
      task: {
        taskId: 'reject-me',
        goal: 'Candidate to reject',
        why: 'Test rollback on reject',
        owns: ['src/app.mjs'],
        mustNotTouch: ['tests/**'],
        doneMeans: ['Pass test'],
      },
      adapter: 'custom',
      binary: process.execPath,
      args: [mockScript],
      sandbox: false,
      verifyCommand: { command: process.execPath, args: ['tests/app.test.mjs'] },
    })
    assert.equal(cycleOk.ok, true)
    assert.ok(cycleOk.card)
    const wtPath = cycleOk.card.worktreePath
    const branchName = cycleOk.card.branchName
    assert.equal(existsSync(wtPath), true)

    const inbox = new ApprovalInbox(inboxDbPath)
    inbox.decide(cycleOk.card.id, { decision: 'rejected', annotation: 'Not needed' })
    inbox.close()

    const daemon = new InboxWakeupDaemon({ repoRoot: dir, inboxDbPath })
    const loopRes = await daemon.watchLoop({ repoRoot: dir, intervalMs: 10, maxTicks: 2 })
    assert.equal(loopRes.ok, true)
    assert.equal(loopRes.ticks, 2)
    assert.equal(loopRes.processedTotal, 1)
    assert.equal(existsSync(wtPath), false)

    // Verify branch was deleted and main untouched
    const branches = execFileSync('git', ['-C', dir, 'branch', '--list', branchName], { encoding: 'utf8' }).trim()
    assert.equal(branches, '')
    assert.equal(execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), mainSha)

    // 2. Failing verification triggers TracePackExporter + worktree rollback
    const cycleFail = await runAutopilotCycle({
      repoRoot: dir,
      inboxDbPath,
      ratchetStatePath,
      worktreeParentDir: wtParent,
      traceOutDir,
      task: {
        taskId: 'fail-verify',
        goal: 'Should revert and export trace',
        why: 'Test failure path',
        owns: ['src/app.mjs'],
        mustNotTouch: ['tests/**'],
        doneMeans: ['Pass test'],
      },
      adapter: 'custom',
      binary: process.execPath,
      args: [mockScript],
      sandbox: false,
      verifyCommand: { command: process.execPath, args: ['-e', 'process.stderr.write("AssertionError: boom\\n"); process.exit(1)'] },
    })
    assert.equal(cycleFail.ok, false)
    assert.equal(cycleFail.status, 'reverted')
    assert.ok(cycleFail.tracePack)
    assert.equal(existsSync(join(traceOutDir, 'manifest.json')), true)
    assert.equal(existsSync(join(traceOutDir, 'failures.json')), true)
    assert.equal(existsSync(cycleFail.dispatchDetail!.worktreePath), false)

    // 3. Status helper + CLI smoke
    const st = getAutopilotStatus({ repoRoot: dir, inboxDbPath, ratchetStatePath })
    assert.equal(st.ok, true)
    assert.equal(st.counts.rejected, 1)
    assert.equal(st.unconsumedDecisions, 0)

    const cliOut = execFileSync(
      'node',
      ['runtime/autopilot.mts', 'status', '--repo', dir, '--db', inboxDbPath, '--ratchet-state', ratchetStatePath],
      { encoding: 'utf8' },
    )
    const cliJson = JSON.parse(cliOut) as { ok: boolean; counts: { rejected: number } }
    assert.equal(cliJson.ok, true)
    assert.equal(cliJson.counts.rejected, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
    rmSync(helperDir, { recursive: true, force: true })
  }
})

function makeTestDials(overrides: Partial<ExecutionDials> = {}): ExecutionDials {
  return {
    ...DEFAULT_EXECUTION_DIALS,
    ...overrides,
    budget: {
      ...DEFAULT_EXECUTION_DIALS.budget,
      ...(overrides.budget ?? {}),
    },
  }
}

test('AutoAdvanceController + BoundedGrant multi-task auto-advance in watchLoop with per-task ratchets', async () => {
  const { dir, mainSha } = initTempGitRepo('rsi-autoadvance-')
  const helperDir = mkdtempSync(join(tmpdir(), 'rsi-autoadvance-helper-'))
  const wtParent = join(helperDir, 'worktrees')
  const inboxDbPath = join(helperDir, 'inbox.sqlite3')
  const perTaskRatchetDir = join(helperDir, 'ratchets')
  const receiptDir = join(helperDir, 'receipts')

  try {
    mkdirSync(join(dir, 'src'), { recursive: true })
    writeFileSync(join(dir, 'src', 'a.mjs'), 'export const a = 1\n', 'utf8')
    writeFileSync(join(dir, 'src', 'b.mjs'), 'export const b = 1\n', 'utf8')
    execFileSync('git', ['add', '-A'], { cwd: dir, stdio: 'ignore' })
    execFileSync('git', ['commit', '-m', 'add module a and b'], { cwd: dir, stdio: 'ignore' })
    const updatedMainSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim()
    assert.notEqual(updatedMainSha, mainSha)

    const driverScript = join(helperDir, 'multi-task-driver.mjs')
    writeFileSync(
      driverScript,
      `
import { readFileSync, writeFileSync } from 'node:fs'
readFileSync(0, 'utf8')
const taskId = process.env.RSI_TASK_ID || ''
if (taskId === 'task-1') {
  writeFileSync('src/a.mjs', 'export const a = 2\\n', 'utf8')
} else if (taskId === 'task-2') {
  writeFileSync('src/b.mjs', 'export const b = 2\\n', 'utf8')
}
process.stdout.write(JSON.stringify({
  session_id: 'sess-' + taskId,
  result: 'completed ' + taskId,
  is_error: false,
  usage: { input_tokens: 120, output_tokens: 80 }
}) + '\\n')
`,
      'utf8',
    )

    const verifyScript = join(helperDir, 'verify-per-task.mjs')
    writeFileSync(
      verifyScript,
      `
import { readFileSync } from 'node:fs'
const a = readFileSync('src/a.mjs', 'utf8')
const b = readFileSync('src/b.mjs', 'utf8')
// task-1 yields higher heldOutScore (0.95) than task-2 (0.70); independent ratchets ensure task-2 still succeeds
if (a.includes('= 2')) {
  process.stdout.write(JSON.stringify({ devScore: 0.95, heldOutScore: 0.95 }) + '\\n')
} else if (b.includes('= 2')) {
  process.stdout.write(JSON.stringify({ devScore: 0.70, heldOutScore: 0.70 }) + '\\n')
} else {
  process.exit(1)
}
`,
      'utf8',
    )

    mkdirSync(join(dir, '.rsi'), { recursive: true })
    writeFileSync(
      join(dir, '.rsi', 'backlog.json'),
      JSON.stringify({
        tasks: [
          { id: 'task-1', goal: 'Update src/a.mjs', owns: ['src/a.mjs'] },
          { id: 'task-2', goal: 'Update src/b.mjs', owns: ['src/b.mjs'] },
          { id: 'task-3-out-of-scope', goal: 'Update docs', owns: ['docs/guide.md'] },
        ],
      }),
      'utf8',
    )

    const daemon = new InboxWakeupDaemon({
      repoRoot: dir,
      inboxDbPath,
      perTaskRatchetDir,
      receiptDir,
      worktreeParentDir: wtParent,
      adapter: 'custom',
      binary: process.execPath,
      args: [driverScript],
      sandbox: false,
      verifyCommand: { command: process.execPath, args: [verifyScript] },
    })

    // Hook-less pure timer flow (no wakeup file created)
    const loopRes = await daemon.watchLoop({
      repoRoot: dir,
      autoAdvance: true,
      dials: makeTestDials({ autonomy: 2, branching_k: 1 }),
      grant: {
        id: 'grant-1',
        allowedPaths: ['src/**'],
        maxTasks: 5,
        maxWallMin: 10,
        maxTokens: 10_000,
        maxConsecutiveFailures: 2,
        stopConditions: [],
      },
      intervalMs: 15,
      maxTicks: 3,
    })

    assert.equal(loopRes.ok, true)
    assert.equal(loopRes.ticks, 3)
    assert.ok(loopRes.autoAdvanceSteps)
    assert.equal(loopRes.autoAdvanceSteps[0].outcome, 'advanced_committed')
    assert.equal(loopRes.autoAdvanceSteps[0].task?.taskId, 'task-1')
    assert.equal(loopRes.autoAdvanceSteps[1].outcome, 'advanced_committed')
    assert.equal(loopRes.autoAdvanceSteps[1].task?.taskId, 'task-2')
    assert.equal(loopRes.autoAdvanceSteps[2].outcome, 'stopped_blocked')
    assert.equal(loopRes.autoAdvanceSteps[2].reason, 'outside_grant_allowed_paths')

    assert.equal(loopRes.autoAdvanceState?.tasksAttempted, 2)
    assert.equal(loopRes.autoAdvanceState?.tasksCompleted, 2)
    assert.equal(loopRes.autoAdvanceState?.tokensUsed, 400)
    assert.equal(loopRes.autoAdvanceState?.consecutiveFailures, 0)

    // Verify independent per-task ratchets on disk
    assert.equal(existsSync(join(perTaskRatchetDir, 'task-1.json')), true)
    assert.equal(existsSync(join(perTaskRatchetDir, 'task-2.json')), true)
    const r1 = JSON.parse(readFileSync(join(perTaskRatchetDir, 'task-1.json'), 'utf8'))
    const r2 = JSON.parse(readFileSync(join(perTaskRatchetDir, 'task-2.json'), 'utf8'))
    assert.equal(r1.baselineHeldOut, 0.95)
    assert.equal(r2.baselineHeldOut, 0.70)

    // Verify receipts & main branch untouched
    const receipt1 = JSON.parse(readFileSync(loopRes.autoAdvanceSteps[0].receiptPath!, 'utf8'))
    assert.equal(receipt1.prReady, true)
    assert.equal(receipt1.mergedToMain, false)
    assert.equal(receipt1.pushedToRemote, false)
    assert.equal(receipt1.autonomyMode, 'bounded_grant')
    assert.equal(execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), updatedMainSha)
  } finally {
    rmSync(dir, { recursive: true, force: true })
    rmSync(helperDir, { recursive: true, force: true })
  }
})

test('AutoAdvanceController stop conditions: redline, high ambiguity, dedup, budget & failure caps', async () => {
  const { dir } = initTempGitRepo('rsi-autoadvance-stops-')
  const helperDir = mkdtempSync(join(tmpdir(), 'rsi-autoadvance-stops-helper-'))
  const wtParent = join(helperDir, 'worktrees')

  try {
    mkdirSync(join(dir, '.rsi'), { recursive: true })
    const candidates = [
      {
        taskId: 't-1',
        goal: 'Edit app',
        why: 'test',
        owns: ['src/app.mjs'],
        mustNotTouch: ['tests/**'],
        doneMeans: ['pass'],
      },
      {
        taskId: 't-2',
        goal: 'Edit app again',
        why: 'test',
        owns: ['src/app.mjs'],
        mustNotTouch: ['tests/**'],
        doneMeans: ['pass'],
      },
    ]

    // 1. High ambiguity_score stops and deduplicates escalation card across ticks
    writeFileSync(
      join(dir, '.rsi', 'intent.json'),
      JSON.stringify({
        schema: 'rsi-intent/v1',
        intent_id: 'int-ambig',
        title: 'Vague request',
        ambiguity_score: 0.85,
        ambiguity_reasons: ['prompt_too_brief'],
      }),
      'utf8',
    )

    const inboxAmb = join(helperDir, 'inbox-amb.sqlite3')
    const ctrlAmb = new AutoAdvanceController({
      repoRoot: dir,
      inboxDbPath: inboxAmb,
      candidates,
      dials: makeTestDials({ autonomy: 2 }),
      ambiguityThreshold: 0.7,
    })
    const amb1 = await ctrlAmb.step()
    assert.equal(amb1.ok, false)
    assert.equal(amb1.outcome, 'stopped_ambiguity')
    assert.ok(amb1.card)

    const amb2 = await ctrlAmb.step()
    assert.equal(amb2.outcome, 'stopped_blocked')
    const inboxCheckAmb = new ApprovalInbox(inboxAmb)
    assert.equal(inboxCheckAmb.counts().pending, 1)
    inboxCheckAmb.close()

    // Clear intent ambiguity for subsequent tests
    rmSync(join(dir, '.rsi', 'intent.json'))

    // 2. Hard redline stops and deduplicates escalation card
    const inboxRed = join(helperDir, 'inbox-red.sqlite3')
    const ctrlRed = new AutoAdvanceController({
      repoRoot: dir,
      inboxDbPath: inboxRed,
      candidates,
      dials: makeTestDials({ autonomy: 3 }),
      gateContext: { environmentRole: 'prod' },
    })
    const red1 = await ctrlRed.step()
    assert.equal(red1.ok, false)
    assert.equal(red1.outcome, 'stopped_redline')
    assert.ok(red1.card)
    assert.equal(red1.card.kind, 'escalation')

    const red2 = await ctrlRed.step()
    assert.equal(red2.outcome, 'stopped_blocked')
    const inboxCheckRed = new ApprovalInbox(inboxRed)
    assert.equal(inboxCheckRed.counts().pending, 1)
    inboxCheckRed.close()

    // 3. maxTokens budget stop after first task consumes tokens
    const driverScript = join(helperDir, 'token-driver.mjs')
    writeFileSync(
      driverScript,
      `
import { readFileSync, writeFileSync } from 'node:fs'
readFileSync(0, 'utf8')
writeFileSync('src/app.mjs', 'export const version = 2\\n', 'utf8')
process.stdout.write(JSON.stringify({
  session_id: 'sess-tok',
  result: 'ok',
  is_error: false,
  usage: { total_tokens: 250 }
}) + '\\n')
`,
      'utf8',
    )

    const inboxTok = join(helperDir, 'inbox-tok.sqlite3')
    const ctrlTok = new AutoAdvanceController({
      repoRoot: dir,
      inboxDbPath: inboxTok,
      perTaskRatchetDir: join(helperDir, 'ratchets-tok'),
      receiptDir: join(helperDir, 'receipts-tok'),
      worktreeParentDir: wtParent,
      candidates,
      adapter: 'custom',
      binary: process.execPath,
      args: [driverScript],
      sandbox: false,
      verifyCommand: { command: process.execPath, args: ['tests/app.test.mjs'] },
      dials: makeTestDials({ autonomy: 2 }),
      grant: { allowedPaths: ['src/**'], maxTasks: 5, maxWallMin: 10, maxTokens: 200, maxConsecutiveFailures: 2 },
    })
    const tok1 = await ctrlTok.step()
    assert.equal(tok1.outcome, 'advanced_committed')
    assert.equal(tok1.state.tokensUsed, 250)

    const tok2 = await ctrlTok.step()
    assert.equal(tok2.outcome, 'stopped_budget')
    assert.equal(tok2.reason, 'max_tokens_reached')

    // 4. maxTasks budget stop & maxConsecutiveFailures stop
    const ctrlFail = new AutoAdvanceController({
      repoRoot: dir,
      inboxDbPath: join(helperDir, 'inbox-fail.sqlite3'),
      perTaskRatchetDir: join(helperDir, 'ratchets-fail'),
      worktreeParentDir: wtParent,
      candidates,
      adapter: 'custom',
      binary: process.execPath,
      args: [driverScript],
      sandbox: false,
      verifyCommand: { command: process.execPath, args: ['-e', 'process.exit(1)'] },
      dials: makeTestDials({ autonomy: 2 }),
      grant: { allowedPaths: ['src/**'], maxTasks: 5, maxWallMin: 10, maxTokens: 10_000, maxConsecutiveFailures: 2 },
    })
    const fail1 = await ctrlFail.step()
    assert.equal(fail1.ok, false)
    assert.equal(fail1.outcome, 'stopped_blocked')
    assert.equal(fail1.state.consecutiveFailures, 1)

    const fail2 = await ctrlFail.step()
    assert.equal(fail2.ok, false)
    assert.equal(fail2.outcome, 'stopped_budget')
    assert.equal(fail2.reason, 'max_consecutive_failures_reached')
    assert.equal(fail2.state.consecutiveFailures, 2)
  } finally {
    rmSync(dir, { recursive: true, force: true })
    rmSync(helperDir, { recursive: true, force: true })
  }
})

test('InboxWakeupDaemon.watchLoop wakes early when wakeupSignalPath changes', async () => {
  const { dir } = initTempGitRepo('rsi-wakeup-early-')
  const helperDir = mkdtempSync(join(tmpdir(), 'rsi-wakeup-early-helper-'))
  const inboxDbPath = join(helperDir, 'inbox.sqlite3')
  const signalPath = join(helperDir, 'rsi-wakeup.json')

  try {
    writeFileSync(signalPath, JSON.stringify({ nonce: 'init-0' }), 'utf8')
    const daemon = new InboxWakeupDaemon({ repoRoot: dir, inboxDbPath })

    const triggerTimer = setTimeout(() => {
      writeFileSync(signalPath, JSON.stringify({ nonce: 'wake-1', triggeredAtIso: new Date().toISOString() }), 'utf8')
    }, 60)

    const startedAt = Date.now()
    const res = await daemon.watchLoop({
      repoRoot: dir,
      intervalMs: 4000,
      maxTicks: 2,
      wakeupSignalPath: signalPath,
    })
    clearTimeout(triggerTimer)
    const elapsedMs = Date.now() - startedAt

    assert.equal(res.ok, true)
    assert.equal(res.ticks, 2)
    assert.ok(res.earlyWakeups >= 1)
    assert.ok(elapsedMs < 2000, `expected early wakeup well below 4000ms interval, took ${elapsedMs}ms`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
    rmSync(helperDir, { recursive: true, force: true })
  }
})

test('Best-of-K runs concurrent worktrees against shared baseline, selects winner, rolls back losers, records taste', async () => {
  const { dir, mainSha } = initTempGitRepo('rsi-best-of-k-')
  const helperDir = mkdtempSync(join(tmpdir(), 'rsi-best-of-k-helper-'))
  const wtParent = join(helperDir, 'worktrees')
  const inboxDbPath = join(helperDir, 'inbox.sqlite3')
  const ratchetStatePath = join(helperDir, 'ratchet-shared.json')
  const memoryDbPath = join(helperDir, 'memory.sqlite3')
  const receiptDir = join(helperDir, 'receipts')

  try {
    const bokDriver = join(helperDir, 'bok-driver.mjs')
    writeFileSync(
      bokDriver,
      `
import { readFileSync, writeFileSync } from 'node:fs'
readFileSync(0, 'utf8')
const idx = process.env.RSI_BEST_OF_K_INDEX || '1'
if (idx === '1') {
  writeFileSync('src/app.mjs', 'export const version = 2\\n// verbose candidate 1\\n', 'utf8')
} else if (idx === '2') {
  writeFileSync('src/app.mjs', 'export const version = 2\\n// clean winner 2\\n', 'utf8')
} else {
  writeFileSync('src/app.mjs', 'export const version = 0\\n// broken candidate 3\\n', 'utf8')
}
process.stdout.write(JSON.stringify({
  session_id: 'sess-k' + idx,
  result: 'candidate ' + idx,
  is_error: false,
  usage: { total_tokens: 100 }
}) + '\\n')
`,
      'utf8',
    )

    const bokVerify = join(helperDir, 'bok-verify.mjs')
    writeFileSync(
      bokVerify,
      `
import { readFileSync } from 'node:fs'
const app = readFileSync('src/app.mjs', 'utf8')
if (app.includes('version = 0')) {
  process.stderr.write('AssertionError: version must be >= 1\\n')
  process.exit(1)
}
if (app.includes('winner 2')) {
  process.stdout.write(JSON.stringify({ devScore: 0.96, heldOutScore: 0.96 }) + '\\n')
} else {
  process.stdout.write(JSON.stringify({ devScore: 0.82, heldOutScore: 0.82 }) + '\\n')
}
`,
      'utf8',
    )

    // Pre-seed baselineHeldOut = 0.70 on shared ratchetStatePath
    writeFileSync(
      ratchetStatePath,
      JSON.stringify({
        schema: 'rsi-ratchet-state/v1',
        round: 0,
        baselineHeldOut: 0.70,
        baselineDev: 0.70,
        baselineBytes: 1000,
        bareBaselineScore: 0.40,
        budget: {
          initialMaxChangedFiles: 8,
          initialMaxChangedLines: 400,
          minChangedFiles: 1,
          minChangedLines: 20,
          annealFactor: 0.75,
        },
        rejectedFingerprints: [],
        history: [],
        updatedAtIso: new Date().toISOString(),
      }),
      'utf8',
    )

    const task = {
      taskId: 'bok-task-1',
      goal: 'Explore 3 implementations for app v2',
      why: 'Test Best-of-K concurrent exploration',
      owns: ['src/app.mjs'],
      mustNotTouch: ['tests/**'],
      doneMeans: ['tests pass'],
    }

    const bokRes = await runBestOfKCycle({
      repoRoot: dir,
      inboxDbPath,
      ratchetStatePath,
      worktreeParentDir: wtParent,
      task,
      branchingK: 3,
      adapter: 'custom',
      binary: process.execPath,
      args: [bokDriver],
      sandbox: false,
      verifyCommand: { command: process.execPath, args: [bokVerify] },
    })

    assert.equal(bokRes.ok, true)
    assert.equal(bokRes.status, 'enqueued')
    assert.equal(bokRes.k, 3)
    assert.equal(bokRes.survivingCount, 2)
    assert.ok(bokRes.card)
    assert.equal(bokRes.card.kind, 'ratchet_candidate')

    const cand1 = bokRes.candidates.find(c => c.candidateId === 'cand-1')!
    const cand2 = bokRes.candidates.find(c => c.candidateId === 'cand-2')!
    const cand3 = bokRes.candidates.find(c => c.candidateId === 'cand-3')!
    assert.equal(cand2.rank, 1)
    assert.equal(cand2.ratchetVerdict, 'keep')
    assert.equal(cand1.ratchetVerdict, 'keep')
    assert.equal(cand3.ratchetVerdict, 'revert')
    assert.equal(existsSync(cand1.worktreePath), true)
    assert.equal(existsSync(cand2.worktreePath), true)
    // Failed candidate 3 must have been automatically cleaned up
    assert.equal(existsSync(cand3.worktreePath), false)

    // Select winner cand-2 -> rolls back cand-1, commits cand-2 on isolated rsi/* branch, records taste
    const selectRes = await selectBestOfKCandidate({
      inboxDbPath,
      cardId: bokRes.card.id,
      candidateId: 'cand-2',
      repoRoot: dir,
      annotation: 'Prefer concise winner 2',
      memoryDbPath,
      receiptDir,
    })

    assert.equal(selectRes.ok, true)
    assert.equal(selectRes.selectedCandidate.candidateId, 'cand-2')
    assert.ok(selectRes.rolledBackCandidateIds.includes('cand-1'))
    assert.equal(existsSync(cand1.worktreePath), false)
    assert.equal(selectRes.commitResult?.action, 'committed')
    assert.ok(selectRes.commitResult?.receiptPath && existsSync(selectRes.commitResult.receiptPath))
    assert.equal(selectRes.card.status, 'approved')
    assert.ok(selectRes.card.consumedAt)
    assert.equal(selectRes.card.branchName, cand2.branchName)
    assert.equal(JSON.parse(selectRes.card.metricsJson).bestOfK.selectedCandidateId, 'cand-2')
    assert.equal(selectRes.tasteRecorded, true)

    // Verify taste preference persisted in CompoundMemoryStore
    const mem = new CompoundMemoryStore(memoryDbPath)
    try {
      const recalled = mem.recallTaste({ repo: dir })
      assert.ok(recalled.items.length >= 1)
      assert.ok(recalled.anchors.some(a => a.includes('cand-2')))
      assert.ok(recalled.antiExamples.some(a => a.includes('cand-1')))
    } finally {
      mem.close()
    }

    // Verify zero-survivor cleanup + escalation card
    const zeroRes = await runBestOfKCycle({
      repoRoot: dir,
      inboxDbPath,
      ratchetStatePath,
      worktreeParentDir: wtParent,
      task: { ...task, taskId: 'bok-task-zero' },
      branchingK: 2,
      adapter: 'custom',
      binary: process.execPath,
      args: [bokDriver],
      sandbox: false,
      verifyCommand: { command: process.execPath, args: ['-e', 'process.exit(1)'] },
    })
    assert.equal(zeroRes.ok, false)
    assert.equal(zeroRes.status, 'reverted')
    assert.equal(zeroRes.survivingCount, 0)
    assert.ok(zeroRes.card)
    assert.equal(zeroRes.card.kind, 'escalation')
    assert.equal(JSON.parse(zeroRes.card.metricsJson).bestOfK.status, 'reverted')
    for (const c of zeroRes.candidates) {
      assert.equal(existsSync(c.worktreePath), false)
    }

    // Main branch remains untouched
    assert.equal(execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), mainSha)
  } finally {
    rmSync(dir, { recursive: true, force: true })
    rmSync(helperDir, { recursive: true, force: true })
  }
})
