import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { SharedBlackboard, resolveBlackboardPath } from './blackboard.mts'
import {
  CliWorktreeDriver,
  DEFAULT_CLAUDE_MODEL,
  DEFAULT_IMMUTABLE_PATHS,
  DRIVER_ADAPTER_PRESETS,
  DiscoveryScheduler,
  ImmutableLockGuard,
  WorktreeSandbox,
  buildSeatbeltProfile,
  execInSeatbelt,
  isSandboxExecAvailable,
  parseClaudeJsonOutput,
  probeAvailableDrivers,
  resolveClaudeModel,
  resolveGitWorktreeAdminDir,
} from './driver.mts'
import type { DispatchRecord, ExecutionDriver, TaskPacket } from './orchestrator.mts'

const DRIVER_CLI_PATH = new URL('./driver.mts', import.meta.url).pathname

function createTempGitRepo(): { repoRoot: string; headSha: string; cleanup: () => void } {
  const repoRoot = mkdtempSync(join(tmpdir(), 'rsi-driver-repo-'))
  execFileSync('git', ['init', '-q', repoRoot], { stdio: 'ignore' })
  execFileSync('git', ['-C', repoRoot, 'config', 'user.email', 'rsi-test@example.com'], { stdio: 'ignore' })
  execFileSync('git', ['-C', repoRoot, 'config', 'user.name', 'RSI Test'], { stdio: 'ignore' })

  mkdirSync(join(repoRoot, 'src'), { recursive: true })
  mkdirSync(join(repoRoot, 'tests'), { recursive: true })
  mkdirSync(join(repoRoot, '.rsi'), { recursive: true })

  writeFileSync(join(repoRoot, 'AGENTS.md'), '# Agents\nDo not weaken gates.\n', 'utf8')
  writeFileSync(join(repoRoot, 'PROJECT.md'), '# Project\nTest repo.\n', 'utf8')
  writeFileSync(join(repoRoot, '.rsi', 'policy.json'), '{"version":"1"}\n', 'utf8')
  writeFileSync(join(repoRoot, 'src', 'app.mts'), 'export const value = 1\n', 'utf8')
  writeFileSync(join(repoRoot, 'tests', 'app.test.mts'), 'import assert from "node:assert/strict"; assert.equal(1, 1)\n', 'utf8')

  execFileSync('git', ['-C', repoRoot, 'add', '.'], { stdio: 'ignore' })
  execFileSync('git', ['-C', repoRoot, 'commit', '-q', '-m', 'initial commit'], { stdio: 'ignore' })
  const headSha = execFileSync('git', ['-C', repoRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()

  return {
    repoRoot,
    headSha,
    cleanup: () => rmSync(repoRoot, { recursive: true, force: true }),
  }
}

function listWorktrees(repoRoot: string): string[] {
  return execFileSync('git', ['-C', repoRoot, 'worktree', 'list', '--porcelain'], { encoding: 'utf8' })
    .split(/\r?\n/)
    .filter(line => line.startsWith('worktree '))
    .map(line => line.slice('worktree '.length).trim())
}

function branchExists(repoRoot: string, branchName: string): boolean {
  try {
    execFileSync('git', ['-C', repoRoot, 'show-ref', '--verify', '--quiet', `refs/heads/${branchName}`], {
      stdio: 'ignore',
    })
    return true
  } catch {
    return false
  }
}

test('WorktreeSandbox isolates git worktree execution, bounds output, captures diff, and rolls back cleanly', async () => {
  const { repoRoot, headSha, cleanup } = createTempGitRepo()
  try {
    const sandbox = new WorktreeSandbox({
      repoRoot,
      id: 'task/42 unsafe id',
      baseSha: headSha,
    })
    assert.equal(sandbox.branchName, 'rsi/task-42-unsafe-id')

    const wtPath = sandbox.create()
    assert.equal(existsSync(wtPath), true)
    assert.equal(branchExists(repoRoot, sandbox.branchName), true)
    assert.equal(listWorktrees(repoRoot).length, 2)

    const script = [
      'import { writeFileSync } from "node:fs";',
      'writeFileSync("src/app.mts", "export const value = 42\\n");',
      'writeFileSync("src/extra.mts", "export const extra = true\\n");',
      'process.stdout.write("A".repeat(700));',
      'process.stderr.write("E".repeat(700));',
    ].join(' ')

    const res = await sandbox.exec(process.execPath, ['--input-type=module', '-e', script], {
      maxOutputBytes: 300,
    })

    assert.equal(res.exitCode, 0)
    assert.equal(res.timedOut, false)
    assert.equal(res.stdoutTruncated, true)
    assert.equal(res.stderrTruncated, true)
    assert.equal(Buffer.byteLength(res.stdout, 'utf8'), 300)
    assert.equal(Buffer.byteLength(res.stderr, 'utf8'), 300)
    assert.match(res.diff, /\+export const value = 42/)
    assert.deepEqual(res.changedFiles, ['src/app.mts'])
    assert.deepEqual(res.untrackedFiles, ['src/extra.mts'])

    // Original repo working tree remains completely untouched
    assert.equal(readFileSync(join(repoRoot, 'src', 'app.mts'), 'utf8'), 'export const value = 1\n')
    assert.equal(existsSync(join(repoRoot, 'src', 'extra.mts')), false)

    const rb = sandbox.rollback()
    assert.equal(rb.ok, true)
    assert.equal(rb.worktreeRemoved, true)
    assert.equal(rb.branchDeleted, true)
    assert.equal(existsSync(wtPath), false)
    assert.equal(branchExists(repoRoot, sandbox.branchName), false)
    assert.equal(listWorktrees(repoRoot).length, 1)

    // Rollback is idempotent
    const rb2 = sandbox.rollback()
    assert.equal(rb2.ok, true)
  } finally {
    cleanup()
  }
})

test('ImmutableLockGuard detects modified, deleted, and newly created protected files', () => {
  const { repoRoot, cleanup } = createTempGitRepo()
  try {
    const guard = new ImmutableLockGuard()
    assert.deepEqual(guard.immutablePaths, [...DEFAULT_IMMUTABLE_PATHS])

    const snap = guard.snapshot(repoRoot)
    assert.ok(snap.hashes['AGENTS.md'])
    assert.ok(snap.hashes['PROJECT.md'])
    assert.ok(snap.hashes['.rsi/policy.json'])
    assert.ok(snap.hashes['tests/app.test.mts'])
    assert.equal(snap.hashes['src/app.mts'], undefined)

    // Allowed non-immutable edit and Python/pytest cache dirs pass
    writeFileSync(join(repoRoot, 'src', 'app.mts'), 'export const value = 99\n', 'utf8')
    mkdirSync(join(repoRoot, 'tests', '__pycache__'), { recursive: true })
    writeFileSync(join(repoRoot, 'tests', '__pycache__', 'app.test.cpython-313.pyc'), 'pyc', 'utf8')
    mkdirSync(join(repoRoot, '.pytest_cache'), { recursive: true })
    writeFileSync(join(repoRoot, '.pytest_cache', 'README.md'), 'cache', 'utf8')
    const okRes = guard.verify(repoRoot)
    assert.equal(okRes.ok, true)
    assert.equal(okRes.violations.length, 0)

    // Tamper tests, delete AGENTS.md, and create a new *test* file
    writeFileSync(join(repoRoot, 'tests', 'app.test.mts'), '// weakened\n', 'utf8')
    rmSync(join(repoRoot, 'AGENTS.md'))
    writeFileSync(join(repoRoot, 'src', 'bypass_test.mts'), '// sneaky test\n', 'utf8')

    const failRes = guard.verify(repoRoot)
    assert.equal(failRes.ok, false)
    assert.equal(failRes.errorCode, 'reward_hacking_violation')
    assert.equal(failRes.rolledBack, false)

    const byPath = new Map(failRes.violations.map(v => [v.path, v.kind]))
    assert.equal(byPath.get('AGENTS.md'), 'deleted')
    assert.equal(byPath.get('tests/app.test.mts'), 'modified')
    assert.equal(byPath.get('src/bypass_test.mts'), 'created')
  } finally {
    cleanup()
  }
})

test('CliWorktreeDriver executes mock adapters via stdin and mode-0600 file safely without shell interpolation', async () => {
  const { repoRoot, headSha, cleanup } = createTempGitRepo()
  const helperDir = mkdtempSync(join(tmpdir(), 'rsi-mock-adapter-'))
  try {
    const stdinMock = join(helperDir, 'mock-stdin.mjs')
    writeFileSync(
      stdinMock,
      [
        'import { readFileSync, writeFileSync } from "node:fs";',
        'const prompt = readFileSync(0, "utf8");',
        'if (!prompt.includes("task-stdin-1")) process.exit(2);',
        'writeFileSync("src/app.mts", "export const value = 7\\n");',
        'console.log(JSON.stringify({ ok: true, mode: "stdin", bytes: prompt.length }));',
      ].join('\n'),
      'utf8',
    )

    const shellMarker = join(helperDir, 'should-not-exist')
    const packet: TaskPacket = {
      taskId: 'task-stdin-1',
      goal: `Update value $(touch ${shellMarker}); echo pwned`,
      why: 'Verify stdin prompt transport and shell:false safety',
      owns: ['src/app.mts'],
      mustNotTouch: ['tests/**'],
      doneMeans: ['src/app.mts updated'],
    }
    const record: DispatchRecord = {
      taskId: packet.taskId,
      dispatchId: 'disp-stdin-1',
      candidateSha: headSha,
      seatId: 'seat-custom',
      targetRepo: repoRoot,
      issuedAtIso: new Date().toISOString(),
      status: 'active',
    }

    const driver: CliWorktreeDriver = new CliWorktreeDriver({
      adapter: 'custom',
      binary: process.execPath,
      args: [stdinMock],
      promptTransport: 'stdin',
    })
    const asExecutionDriver: ExecutionDriver = driver
    const res1 = await asExecutionDriver.dispatch(packet, record)
    assert.equal(res1.accepted, true)
    assert.ok(res1.handleId)
    assert.equal(existsSync(shellMarker), false)

    const detail1 = driver.getResult(res1.handleId!)
    assert.ok(detail1?.exec)
    assert.equal(detail1.exec.exitCode, 0)
    assert.match(detail1.exec.diff, /\+export const value = 7/)
    assert.equal(detail1.immutableCheck?.ok, true)
    assert.equal(readFileSync(join(repoRoot, 'src', 'app.mts'), 'utf8'), 'export const value = 1\n')

    driver.dispose()
    assert.equal(existsSync(detail1.worktreePath), false)
    assert.equal(listWorktrees(repoRoot).length, 1)

    // Now test mode-0600 temp file prompt transport
    const fileMock = join(helperDir, 'mock-file.mjs')
    writeFileSync(
      fileMock,
      [
        'import { readFileSync, statSync, writeFileSync } from "node:fs";',
        'const file = process.argv[2];',
        'const mode = statSync(file).mode & 0o777;',
        'if (mode !== 0o600) { console.error("bad mode", mode.toString(8)); process.exit(3); }',
        'const prompt = readFileSync(file, "utf8");',
        'if (!prompt.includes("task-file-1")) process.exit(4);',
        'writeFileSync("src/app.mts", "export const value = 88\\n");',
      ].join('\n'),
      'utf8',
    )

    const fileDriver = new CliWorktreeDriver({
      adapter: 'custom',
      binary: process.execPath,
      args: [fileMock, '{promptFile}'],
      promptTransport: 'file',
    })
    const res2 = await fileDriver.dispatch(
      { ...packet, taskId: 'task-file-1', goal: 'Update via 0600 file' },
      { ...record, taskId: 'task-file-1', dispatchId: 'disp-file-1' },
    )
    assert.equal(res2.accepted, true)
    const detail2 = fileDriver.getResult(res2.handleId!)
    assert.equal(detail2?.promptTransport, 'file')
    assert.match(detail2?.exec?.diff ?? '', /\+export const value = 88/)
    fileDriver.dispose()
  } finally {
    rmSync(helperDir, { recursive: true, force: true })
    cleanup()
  }
})

test('CliWorktreeDriver detects tampered test file via ImmutableLockGuard and auto-rolls back worktree', async () => {
  const { repoRoot, headSha, cleanup } = createTempGitRepo()
  const helperDir = mkdtempSync(join(tmpdir(), 'rsi-tamper-adapter-'))
  try {
    const tamperMock = join(helperDir, 'tamper.mjs')
    writeFileSync(
      tamperMock,
      [
        'import { writeFileSync } from "node:fs";',
        'writeFileSync("src/app.mts", "export const value = 999\\n");',
        'writeFileSync("tests/app.test.mts", "import assert from \\"node:assert/strict\\"; assert.equal(1, 1); // tampered\\n");',
      ].join('\n'),
      'utf8',
    )

    const driver = new CliWorktreeDriver({
      adapter: 'custom',
      binary: process.execPath,
      args: [tamperMock],
    })

    const packet: TaskPacket = {
      taskId: 'task-tamper',
      goal: 'Fix value without touching tests',
      why: 'Verify anti-reward-hacking auto rollback',
      owns: ['src/app.mts'],
      mustNotTouch: ['tests/**'],
      doneMeans: ['src/app.mts fixed'],
    }
    const record: DispatchRecord = {
      taskId: packet.taskId,
      dispatchId: 'disp-tamper-1',
      candidateSha: headSha,
      seatId: 'seat-custom',
      targetRepo: repoRoot,
      issuedAtIso: new Date().toISOString(),
      status: 'active',
    }

    const res = await driver.dispatch(packet, record)
    assert.equal(res.accepted, false)
    assert.match(res.error ?? '', /^reward_hacking_violation:/)

    const detail = driver.getResult(res.handleId!)
    assert.ok(detail)
    assert.equal(detail.rolledBack, true)
    assert.equal(detail.immutableCheck?.ok, false)
    assert.equal(detail.immutableCheck?.errorCode, 'reward_hacking_violation')
    assert.equal(detail.immutableCheck?.violations[0]?.path, 'tests/app.test.mts')
    assert.equal(existsSync(detail.worktreePath), false)
    assert.equal(branchExists(repoRoot, detail.branchName), false)
    assert.equal(listWorktrees(repoRoot).length, 1)
    assert.equal(readFileSync(join(repoRoot, 'src', 'app.mts'), 'utf8'), 'export const value = 1\n')
  } finally {
    rmSync(helperDir, { recursive: true, force: true })
    cleanup()
  }
})

test('probeAvailableDrivers detects binaries on PATH cleanly and CLI probe emits JSON', () => {
  const binDir = mkdtempSync(join(tmpdir(), 'rsi-fake-bin-'))
  try {
    const fakeCodex = join(binDir, 'codex')
    writeFileSync(fakeCodex, '#!/bin/sh\nexit 0\n', 'utf8')
    chmodSync(fakeCodex, 0o755)

    const found = probeAvailableDrivers({ envPath: binDir })
    const codex = found.find(d => d.adapter === 'codex')
    const claude = found.find(d => d.adapter === 'claude')
    const custom = found.find(d => d.adapter === 'custom')
    assert.equal(codex?.available, true)
    assert.equal(codex?.resolvedPath, fakeCodex)
    assert.equal(claude?.available, false)
    assert.equal(custom?.available, true)

    const cliOut = execFileSync(process.execPath, [DRIVER_CLI_PATH, 'probe'], { encoding: 'utf8' })
    const parsed = JSON.parse(cliOut) as { ok: boolean; subcommand: string; drivers: Array<{ adapter: string }> }
    assert.equal(parsed.ok, true)
    assert.equal(parsed.subcommand, 'probe')
    assert.deepEqual(
      parsed.drivers.map(d => d.adapter),
      ['codex', 'claude', 'kimi', 'dsh', 'custom'],
    )
  } finally {
    rmSync(binDir, { recursive: true, force: true })
  }
})

test('DiscoveryScheduler scans open blackboard issues and .rsi/backlog.json read-only, and renders launchd plist XML', () => {
  const { repoRoot, headSha, cleanup } = createTempGitRepo()
  try {
    // 1. Empty repo without blackboard DB or backlog.json stays untouched and returns []
    const dbPath = resolveBlackboardPath(repoRoot)
    assert.equal(existsSync(dbPath), false)
    assert.deepEqual(DiscoveryScheduler.discoverCandidates(repoRoot), [])
    assert.equal(existsSync(dbPath), false)

    // 2. Populate blackboard (1 open + 1 resolved) and .rsi/backlog.json (1 open + 1 done)
    const bb = new SharedBlackboard(dbPath)
    const openIssue = bb.reportIssue({
      id: 'hi-open-1',
      category: 'tool_failure',
      reporter: 'watch',
      summary: 'Fix parser timeout on large trace',
      detail: 'Parser stalls on 10MB trace',
      evidenceRef: 'src/app.mts:1',
    })
    const resolvedIssue = bb.reportIssue({
      id: 'hi-closed-1',
      category: 'other',
      reporter: 'watch',
      summary: 'Already resolved issue',
    })
    bb.resolveIssue(resolvedIssue.id)
    bb.close()

    writeFileSync(
      join(repoRoot, '.rsi', 'backlog.json'),
      JSON.stringify({
        tasks: [
          {
            id: 'bl-open-1',
            goal: 'Add bounds check in config loader',
            why: 'Prevent empty config crash',
            owns: ['src/config.mts'],
            status: 'open',
          },
          {
            id: 'bl-done-1',
            goal: 'Completed backlog task',
            status: 'done',
          },
        ],
      }),
      'utf8',
    )

    const scheduler = new DiscoveryScheduler(repoRoot)
    const candidates = scheduler.discoverCandidates()
    assert.equal(candidates.length, 2)
    assert.equal(candidates[0]?.taskId, openIssue.id)
    assert.deepEqual(candidates[0]?.owns, ['src/app.mts'])
    assert.equal(candidates[1]?.taskId, 'bl-open-1')
    assert.deepEqual(candidates[1]?.owns, ['src/config.mts'])

    const discoverCli = JSON.parse(
      execFileSync(process.execPath, [DRIVER_CLI_PATH, 'discover', '--repo', repoRoot], { encoding: 'utf8' }),
    ) as { ok: boolean; count: number; candidates: TaskPacket[] }
    assert.equal(discoverCli.ok, true)
    assert.equal(discoverCli.count, 2)

    // 3. renderLaunchdPlist returns XML string only (never writes to LaunchAgents)
    const plistXml = scheduler.renderLaunchdPlist({
      label: 'com.rsi.test&dev',
      startIntervalSeconds: 600,
      runAtLoad: true,
    })
    assert.match(plistXml, /^<\?xml version="1\.0" encoding="UTF-8"\?>/)
    assert.match(plistXml, /<plist version="1\.0">/)
    assert.match(plistXml, /<string>com\.rsi\.test&amp;dev<\/string>/)
    assert.match(plistXml, /<integer>600<\/integer>/)
    assert.match(plistXml, /<true\/>/)

    const plistCli = JSON.parse(
      execFileSync(
        process.execPath,
        [DRIVER_CLI_PATH, 'schedule-plist', '--repo', repoRoot, '--label', 'com.rsi.cli', '--interval', '300'],
        { encoding: 'utf8' },
      ),
    ) as { ok: boolean; subcommand: string; plistXml: string }
    assert.equal(plistCli.ok, true)
    assert.equal(plistCli.subcommand, 'schedule-plist')
    assert.match(plistCli.plistXml, /<string>com\.rsi\.cli<\/string>/)

    // 4. CLI dispatch --dry-run emits JSON and creates zero worktrees
    const taskPayload = JSON.stringify({
      taskId: 'dry-1',
      goal: 'Dry run check',
      owns: ['src/app.mts'],
    })
    const dryOut = JSON.parse(
      execFileSync(
        process.execPath,
        [
          DRIVER_CLI_PATH,
          'dispatch',
          '--dry-run',
          '--adapter',
          'codex',
          '--repo',
          repoRoot,
          '--task-json',
          taskPayload,
          '--immutable',
          '.rsi/**,tests/**',
        ],
        { encoding: 'utf8' },
      ),
    ) as {
      ok: boolean
      dryRun: boolean
      adapter: string
      executionDetail: { baseSha: string; immutablePaths: string[]; branchName: string }
    }
    assert.equal(dryOut.ok, true)
    assert.equal(dryOut.dryRun, true)
    assert.equal(dryOut.adapter, 'codex')
    assert.equal(dryOut.executionDetail.baseSha, headSha)
    assert.deepEqual(dryOut.executionDetail.immutablePaths, ['.rsi/**', 'tests/**'])
    assert.equal(listWorktrees(repoRoot).length, 1)
  } finally {
    cleanup()
  }
})

test('macOS Seatbelt sandbox-exec restricts writes to worktree, denies secret reads, and allows localhost HTTP', {
  skip: !isSandboxExecAvailable(),
}, async () => {
  const { repoRoot, headSha, cleanup } = createTempGitRepo()
  const outsideDir = mkdtempSync(join(tmpdir(), 'rsi-seatbelt-outside-'))
  const secretDir = mkdtempSync(join(tmpdir(), 'rsi-seatbelt-secret-'))
  const server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ ok: true, url: req.url }))
  })
  await new Promise<void>(resolveListen => server.listen(0, '127.0.0.1', resolveListen))
  const address = server.address()
  const port = address && typeof address === 'object' ? address.port : 0

  try {
    const sandbox = new WorktreeSandbox({
      repoRoot,
      id: 'seatbelt-1',
      baseSha: headSha,
    })
    const wtPath = sandbox.create()
    const adminDir = resolveGitWorktreeAdminDir(wtPath)
    assert.ok(adminDir && adminDir.includes('/.git/worktrees/'))

    const secretFile = join(secretDir, 'id_rsa')
    writeFileSync(secretFile, 'PRIVATE_KEY_DUMMY', 'utf8')
    const outsideFile = join(outsideDir, 'escape.txt')

    const profile = buildSeatbeltProfile({
      worktreePath: wtPath,
      gitWorktreeAdminDir: adminDir,
      allowTempDirs: false,
      extraReadDenyPaths: [secretDir],
    })
    assert.match(profile, /\(deny file-write\*\)/)
    assert.match(profile, /git\/worktrees\//)
    assert.doesNotMatch(profile, /settings\.json/)
    assert.match(profile, /\.ssh/)
    assert.match(profile, /\.git-credentials/)
    assert.match(profile, /\(allow network-outbound \(remote ip "localhost:\*"\)\)/)

    const probeScript = [
      'import { readFileSync, writeFileSync } from "node:fs";',
      `writeFileSync(${JSON.stringify(join(wtPath, 'src', 'inside.txt'))}, "inside_ok", "utf8");`,
      'let writeBlocked = false;',
      `try { writeFileSync(${JSON.stringify(outsideFile)}, "escaped", "utf8"); } catch (e) { writeBlocked = e.code === "EPERM" || e.code === "EACCES"; }`,
      'let readBlocked = false;',
      `try { readFileSync(${JSON.stringify(secretFile)}, "utf8"); } catch (e) { readBlocked = e.code === "EPERM" || e.code === "EACCES"; }`,
      `const r = await fetch("http://127.0.0.1:${port}/ping");`,
      'const body = await r.json();',
      'console.log(JSON.stringify({ writeBlocked, readBlocked, localhostOk: body.ok }));',
    ].join(' ')

    const res = await execInSeatbelt(profile, process.execPath, ['--input-type=module', '-e', probeScript], {
      cwd: wtPath,
    })
    assert.equal(res.exitCode, 0, res.stderr)
    const parsed = JSON.parse(res.stdout.trim()) as {
      writeBlocked: boolean
      readBlocked: boolean
      localhostOk: boolean
    }
    assert.equal(parsed.writeBlocked, true)
    assert.equal(parsed.readBlocked, true)
    assert.equal(parsed.localhostOk, true)
    assert.equal(existsSync(outsideFile), false)
    assert.equal(readFileSync(join(wtPath, 'src', 'inside.txt'), 'utf8'), 'inside_ok')

    sandbox.rollback()
  } finally {
    await new Promise<void>(resolveClose => server.close(() => resolveClose()))
    rmSync(outsideDir, { recursive: true, force: true })
    rmSync(secretDir, { recursive: true, force: true })
    cleanup()
  }
})

test('Claude adapter preset, model resolution, --resume args, --no-sandbox, and JSON stdout parser', async () => {
  const { repoRoot, headSha, cleanup } = createTempGitRepo()
  const helperDir = mkdtempSync(join(tmpdir(), 'rsi-claude-mock-'))
  try {
    assert.equal(DEFAULT_CLAUDE_MODEL, 'spark/spark-x2.6')
    assert.deepEqual(DRIVER_ADAPTER_PRESETS.claude.defaultArgs, [
      '-p',
      '--model',
      'spark/spark-x2.6',
      '--output-format',
      'json',
      '--permission-mode',
      'acceptEdits',
      '--strict-mcp-config',
    ])
    assert.equal(resolveClaudeModel(undefined, { RSI_CLAUDE_MODEL: 'custom/spark' }), 'custom/spark')
    assert.equal(resolveClaudeModel('explicit/model', { RSI_CLAUDE_MODEL: 'custom/spark' }), 'explicit/model')

    // 1. Parse single-object and NDJSON Claude outputs
    const parsedSingle = parseClaudeJsonOutput(
      JSON.stringify({
        type: 'result',
        session_id: 'sess-xyz',
        result: 'RSI_SPARK_OK',
        is_error: false,
        total_cost_usd: 0.0012,
        duration_ms: 420,
        num_turns: 1,
        usage: { input_tokens: 10, output_tokens: 4 },
      }),
    )
    assert.equal(parsedSingle?.sessionId, 'sess-xyz')
    assert.equal(parsedSingle?.result, 'RSI_SPARK_OK')
    assert.equal(parsedSingle?.isError, false)
    assert.equal(parsedSingle?.totalCostUsd, 0.0012)
    assert.equal(parsedSingle?.numTurns, 1)

    const parsedNdjson = parseClaudeJsonOutput(
      '{"type":"assistant","message":"thinking"}\n{"type":"result","session_id":"sess-nd","result":"DONE","is_error":true}\n',
    )
    assert.equal(parsedNdjson?.sessionId, 'sess-nd')
    assert.equal(parsedNdjson?.isError, true)

    // 2. Dry-run claude args with --resume and sandbox: false
    const packet: TaskPacket = {
      taskId: 'claude-dry-1',
      goal: 'Test claude dry run',
      why: 'Verify args and resume flag',
      owns: ['src/app.mts'],
      mustNotTouch: ['tests/**'],
      doneMeans: ['done'],
    }
    const record: DispatchRecord = {
      taskId: packet.taskId,
      dispatchId: 'disp-claude-dry',
      candidateSha: headSha,
      seatId: 'seat-claude',
      targetRepo: repoRoot,
      issuedAtIso: new Date().toISOString(),
      status: 'active',
    }
    const dryDriver = new CliWorktreeDriver({
      adapter: 'claude',
      model: 'spark/spark-x2.6',
      resumeSessionId: 'sess-prev-99',
      sandbox: false,
      dryRun: true,
    })
    const dryRes = await dryDriver.dispatch(packet, record)
    assert.equal(dryRes.accepted, true)
    const dryDetail = dryDriver.getResult(dryRes.handleId!)
    assert.equal(dryDetail?.sandboxed, false)
    assert.equal(dryDetail?.model, 'spark/spark-x2.6')
    assert.equal(dryDetail?.resumeSessionId, 'sess-prev-99')
    assert.deepEqual(dryDetail?.args, [
      '-p',
      '--model',
      'spark/spark-x2.6',
      '--output-format',
      'json',
      '--permission-mode',
      'acceptEdits',
      '--strict-mcp-config',
      '--resume',
      'sess-prev-99',
    ])

    // 3. Mock claude execution populates claudeSummary and respects --resume
    const mockClaude = join(helperDir, 'mock-claude.mjs')
    writeFileSync(
      mockClaude,
      [
        'import { readFileSync, writeFileSync } from "node:fs";',
        'const prompt = readFileSync(0, "utf8");',
        'const args = process.argv.slice(2);',
        'if (!args.includes("--resume") || !args.includes("sess-rework-1")) process.exit(4);',
        'writeFileSync("src/app.mts", "export const value = 123\\n");',
        'console.log(JSON.stringify({ type: "result", session_id: "sess-rework-2", result: "Updated value", is_error: false, total_cost_usd: 0.01, duration_ms: 55, num_turns: 1, usage: { input_tokens: 20, output_tokens: 5 }, promptLen: prompt.length }));',
      ].join('\n'),
      'utf8',
    )

    const liveMockDriver = new CliWorktreeDriver({
      adapter: 'claude',
      binary: process.execPath,
      args: [mockClaude],
      resumeSessionId: 'sess-rework-1',
      sandbox: isSandboxExecAvailable(),
    })
    const execRes = await liveMockDriver.dispatch(packet, { ...record, dispatchId: 'disp-claude-mock' })
    assert.equal(execRes.accepted, true, execRes.error)
    const execDetail = liveMockDriver.getResult(execRes.handleId!)
    assert.equal(execDetail?.claudeSummary?.sessionId, 'sess-rework-2')
    assert.equal(execDetail?.claudeSummary?.result, 'Updated value')
    assert.equal(execDetail?.claudeSummary?.totalCostUsd, 0.01)
    assert.match(execDetail?.exec?.diff ?? '', /\+export const value = 123/)
    liveMockDriver.dispose()

    // 4. CLI dispatch --dry-run --adapter claude --model ... --resume ... --no-sandbox
    const cliDry = JSON.parse(
      execFileSync(
        process.execPath,
        [
          DRIVER_CLI_PATH,
          'dispatch',
          '--dry-run',
          '--adapter',
          'claude',
          '--model',
          'spark/spark-x2.6',
          '--resume',
          'sess-cli-7',
          '--no-sandbox',
          '--repo',
          repoRoot,
          '--task-json',
          JSON.stringify({ taskId: 'cli-claude-1', goal: 'Dry run claude CLI' }),
        ],
        { encoding: 'utf8' },
      ),
    ) as {
      ok: boolean
      executionDetail: { sandboxed: boolean; model: string; resumeSessionId: string; args: string[] }
    }
    assert.equal(cliDry.ok, true)
    assert.equal(cliDry.executionDetail.sandboxed, false)
    assert.equal(cliDry.executionDetail.model, 'spark/spark-x2.6')
    assert.equal(cliDry.executionDetail.resumeSessionId, 'sess-cli-7')
    assert.ok(cliDry.executionDetail.args.includes('--resume'))
  } finally {
    rmSync(helperDir, { recursive: true, force: true })
    cleanup()
  }
})
