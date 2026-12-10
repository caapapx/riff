import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { InboxWakeupDaemon, getAutopilotStatus, runAutopilotCycle } from './autopilot.mts'
import { ApprovalInbox } from './inbox.mts'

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
