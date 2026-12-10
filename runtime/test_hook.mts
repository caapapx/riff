import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { SharedBlackboard, resolveBlackboardPath } from './blackboard.mts'
import {
  buildCompactRecoveryBrief,
  evaluateHookEvent,
  redactHookText,
  resolveWakeupSignalPath,
} from './hook.mts'

const HOOK_CLI_PATH = new URL('./hook.mts', import.meta.url).pathname

function createTempRepo(): { repoRoot: string; cleanup: () => void } {
  const repoRoot = mkdtempSync(join(tmpdir(), 'rsi-hook-repo-'))
  execFileSync('git', ['init', '-q', repoRoot], { stdio: 'ignore' })
  execFileSync('git', ['-C', repoRoot, 'config', 'user.email', 'rsi-test@example.com'], { stdio: 'ignore' })
  execFileSync('git', ['-C', repoRoot, 'config', 'user.name', 'RSI Test'], { stdio: 'ignore' })
  mkdirSync(join(repoRoot, 'src'), { recursive: true })
  mkdirSync(join(repoRoot, 'tests'), { recursive: true })
  mkdirSync(join(repoRoot, '.rsi'), { recursive: true })
  writeFileSync(join(repoRoot, 'AGENTS.md'), '# Agents\n', 'utf8')
  writeFileSync(join(repoRoot, '.rsi', 'lock.json'), '{"package":"rsi"}\n', 'utf8')
  writeFileSync(join(repoRoot, 'src', 'app.mts'), 'export const x = 1\n', 'utf8')
  writeFileSync(join(repoRoot, 'tests', 'app.test.mts'), 'import assert from "node:assert/strict"\n', 'utf8')
  execFileSync('git', ['-C', repoRoot, 'add', '.'], { stdio: 'ignore' })
  execFileSync('git', ['-C', repoRoot, 'commit', '-q', '-m', 'init'], { stdio: 'ignore' })
  return {
    repoRoot,
    cleanup: () => rmSync(repoRoot, { recursive: true, force: true }),
  }
}

test('redactHookText strips credentials, tokens, and private keys while bounding length', () => {
  const raw =
    'Failed with Bearer abcdef1234567890, sk-proj-1234567890abcdef1234, ghp_1234567890abcdef123456, ' +
    'https://alice:s3cr3tp4ss@example.com/repo, api_key="mysecret999" and AKIAIOSFODNN7EXAMPLE'
  const clean = redactHookText(raw, 400)
  assert.ok(!clean.includes('abcdef1234567890'))
  assert.ok(!clean.includes('sk-proj-1234567890abcdef1234'))
  assert.ok(!clean.includes('ghp_1234567890abcdef123456'))
  assert.ok(!clean.includes('s3cr3tp4ss'))
  assert.ok(!clean.includes('mysecret999'))
  assert.ok(!clean.includes('AKIAIOSFODNN7EXAMPLE'))
  assert.ok(clean.includes('[REDACTED]'))

  const long = redactHookText('a'.repeat(120), 50)
  assert.equal(long.length, 50)
  assert.ok(long.endsWith('...'))
})

test('Stop and SessionEnd record blackboard evidence, write atomic wakeup signal, and never block', () => {
  const { repoRoot, cleanup } = createTempRepo()
  try {
    const res1 = evaluateHookEvent(
      {
        hook_event_name: 'Stop',
        session_id: 'sess-stop-1',
        task_id: 'task-alpha',
        cwd: repoRoot,
        last_assistant_message: 'Completed work; token=supersecret1234',
      },
      { nowIso: '2026-12-10T10:00:00.000Z' },
    )
    assert.equal(res1.exitCode, 0)
    assert.equal(res1.blocked, false)
    assert.equal(res1.wakeupTriggered, true)
    assert.deepEqual(res1.output, {})

    const wakeupPath = resolveWakeupSignalPath(repoRoot)
    assert.equal(existsSync(wakeupPath), true)
    const signal1 = JSON.parse(readFileSync(wakeupPath, 'utf8'))
    assert.equal(signal1.schema, 'rsi-wakeup-signal/v1')
    assert.equal(signal1.reason, 'hook_stop')
    assert.equal(signal1.sessionId, 'sess-stop-1')
    assert.equal(signal1.taskId, 'task-alpha')
    assert.ok(typeof signal1.nonce === 'string' && signal1.nonce.length > 0)

    const res2 = evaluateHookEvent(
      {
        hook_event_name: 'SessionEnd',
        session_id: 'sess-stop-1',
        cwd: repoRoot,
      },
      { nowIso: '2026-12-10T10:01:00.000Z' },
    )
    assert.equal(res2.exitCode, 0)
    assert.equal(res2.blocked, false)
    assert.equal(res2.wakeupTriggered, true)
    assert.deepEqual(res2.output, {})

    const signal2 = JSON.parse(readFileSync(wakeupPath, 'utf8'))
    assert.equal(signal2.reason, 'hook_sessionend')
    assert.notEqual(signal2.nonce, signal1.nonce)

    const bb = new SharedBlackboard(resolveBlackboardPath(repoRoot))
    try {
      const entries = bb.queryEntries({ topic: 'hook:session' })
      assert.equal(entries.length, 2)
      const stopEntry = entries.find(e => e.payload.event === 'Stop')
      assert.ok(stopEntry)
      assert.ok(!String(stopEntry.payload.summary).includes('supersecret1234'))
      assert.ok(String(stopEntry.payload.summary).includes('[REDACTED]'))
    } finally {
      bb.close()
    }

    // Zero dependency on legacy superagent sqlite3
    assert.equal(existsSync(join(repoRoot, '.git', 'superagent', 'state.sqlite3')), false)
  } finally {
    cleanup()
  }
})

test('PreCompact and SessionStart(compact|resume) inject bounded recovery brief with deduplication', () => {
  const { repoRoot, cleanup } = createTempRepo()
  try {
    writeFileSync(
      join(repoRoot, '.rsi', 'intent.json'),
      JSON.stringify({
        schema: 'rsi-intent/v1',
        title: 'Control Tower Refactor',
        summary: 'Split watch web server and preserve backward compatibility',
        taste_anchors: ['Orbital monochrome halftone'],
        taste_anti_examples: ['Nested modal spam'],
        suggested_owns: ['runtime/watch-web.mts'],
        must_not_touch: ['.rsi/lock.json'],
        tasks: [
          {
            id: 't1',
            taskId: 't1',
            goal: 'Extract styles module cleanly',
            owns: ['runtime/watch-web-styles.mts'],
            mustNotTouch: ['runtime/test_watch.mts'],
            status: 'open',
          },
        ],
      }),
      'utf8',
    )
    writeFileSync(
      join(repoRoot, '.rsi', 'dials.json'),
      JSON.stringify({
        schema: 'rsi-dials/v1',
        autonomy: 2,
        rigor: 'production',
        taste_anchor: 'guided',
        branching_k: 2,
      }),
      'utf8',
    )

    const bb = new SharedBlackboard(resolveBlackboardPath(repoRoot))
    try {
      bb.postEntry({
        topic: 'invariants',
        kind: 'invariant',
        author: 'coordinator',
        payload: { rule: 'Zero third-party runtime npm dependencies' },
      })
      bb.reportIssue({
        id: 'hi-open1',
        category: 'tool_failure',
        reporter: 'worker',
        summary: 'Flaky timeout in subprocess helper',
      })
      bb.issueGrant({
        scope: 'runtime/',
        allowedActions: ['edit', 'test'],
        forbiddenTargets: ['.rsi/lock.json'],
      })

      const directBrief = buildCompactRecoveryBrief(repoRoot, bb, 't1')
      assert.ok(directBrief.length <= 2400)
      assert.ok(directBrief.includes('Control Tower Refactor'))
      assert.ok(directBrief.includes('Extract styles module cleanly'))
      assert.ok(directBrief.includes('Zero third-party runtime npm dependencies'))
      assert.ok(directBrief.includes('hi-open1'))
      assert.ok(directBrief.includes('autonomy=2'))
    } finally {
      bb.close()
    }

    // Normal startup does not inject recovery brief
    const startup = evaluateHookEvent({
      hook_event_name: 'SessionStart',
      source: 'startup',
      session_id: 'sess-1',
      cwd: repoRoot,
    })
    assert.deepEqual(startup.output, {})

    // SessionStart(compact) injects brief once per cycle
    const compact1 = evaluateHookEvent({
      hook_event_name: 'SessionStart',
      source: 'compact',
      session_id: 'sess-1',
      task_id: 't1',
      cwd: repoRoot,
    })
    const ctx1 = (compact1.output.hookSpecificOutput as Record<string, unknown> | undefined)?.additionalContext
    assert.equal(typeof ctx1, 'string')
    assert.ok((ctx1 as string).length <= 2400)
    assert.ok((ctx1 as string).includes('Extract styles module cleanly'))

    // Duplicate SessionStart(compact) in same cycle is deduplicated
    const compactDup = evaluateHookEvent({
      hook_event_name: 'SessionStart',
      source: 'compact',
      session_id: 'sess-1',
      task_id: 't1',
      cwd: repoRoot,
    })
    assert.deepEqual(compactDup.output, {})

    // PreCompact emits once and advances cycle so next SessionStart(compact) delivers again
    const pre1 = evaluateHookEvent({
      hook_event_name: 'PreCompact',
      session_id: 'sess-1',
      task_id: 't1',
      cwd: repoRoot,
      event_id: 'pc-1',
    })
    assert.ok((pre1.output.hookSpecificOutput as Record<string, unknown> | undefined)?.additionalContext)

    const preDup = evaluateHookEvent({
      hook_event_name: 'PreCompact',
      session_id: 'sess-1',
      task_id: 't1',
      cwd: repoRoot,
      event_id: 'pc-1',
    })
    assert.deepEqual(preDup.output, {})

    const compact2 = evaluateHookEvent({
      hook_event_name: 'SessionStart',
      source: 'compact',
      session_id: 'sess-1',
      task_id: 't1',
      cwd: repoRoot,
    })
    assert.ok((compact2.output.hookSpecificOutput as Record<string, unknown> | undefined)?.additionalContext)

    const resume1 = evaluateHookEvent({
      hook_event_name: 'SessionStart',
      source: 'resume',
      session_id: 'sess-1',
      task_id: 't1',
      cwd: repoRoot,
    })
    assert.ok((resume1.output.hookSpecificOutput as Record<string, unknown> | undefined)?.additionalContext)
  } finally {
    cleanup()
  }
})

test('PostToolUseFailure deduplicates event_id/tool_use_id and queues issue on >= 2 distinct failures', () => {
  const { repoRoot, cleanup } = createTempRepo()
  try {
    // 1st failure (even re-delivered twice with same tool_use_id) stays count=1 -> no issue queued
    const firstA = evaluateHookEvent({
      hook_event_name: 'PostToolUseFailure',
      session_id: 'sess-f',
      tool_name: 'Bash',
      tool_use_id: 'tu-1',
      error: 'Command failed with Bearer secret-token-xyz123',
      cwd: repoRoot,
    })
    assert.deepEqual(firstA.output, {})
    assert.equal(firstA.issueId, undefined)

    const firstRedelivery = evaluateHookEvent({
      hook_event_name: 'PostToolUseFailure',
      session_id: 'sess-f',
      tool_name: 'Bash',
      tool_use_id: 'tu-1',
      error: 'Command failed with Bearer secret-token-xyz123',
      cwd: repoRoot,
    })
    assert.deepEqual(firstRedelivery.output, {})
    assert.equal(firstRedelivery.issueId, undefined)

    // 2nd distinct failure triggers idempotent issue queuing & additionalContext
    const second = evaluateHookEvent({
      hook_event_name: 'PostToolUseFailure',
      session_id: 'sess-f',
      tool_name: 'Bash',
      tool_use_id: 'tu-2',
      error: 'Command failed with Bearer secret-token-xyz123',
      cwd: repoRoot,
    })
    assert.ok(second.issueId?.startsWith('hi-'))
    const hookOut = second.output.hookSpecificOutput as Record<string, unknown> | undefined
    assert.equal(hookOut?.hookEventName, 'PostToolUseFailure')
    assert.ok(String(hookOut?.additionalContext ?? '').includes(second.issueId!))

    // 3rd distinct failure sees issue already open -> newlyQueued = false -> output {}
    const third = evaluateHookEvent({
      hook_event_name: 'PostToolUseFailure',
      session_id: 'sess-f',
      tool_name: 'Bash',
      tool_use_id: 'tu-3',
      error: 'Command failed with Bearer secret-token-xyz123',
      cwd: repoRoot,
    })
    assert.equal(third.issueId, second.issueId)
    assert.deepEqual(third.output, {})

    const bb = new SharedBlackboard(resolveBlackboardPath(repoRoot))
    try {
      const issues = bb.listIssues({ status: 'open' })
      assert.equal(issues.length, 1)
      assert.equal(issues[0].id, second.issueId)
      assert.ok(!issues[0].detail.includes('secret-token-xyz123'))
      assert.ok(issues[0].detail.includes('[REDACTED]'))
    } finally {
      bb.close()
    }
  } finally {
    cleanup()
  }
})

test('PreToolUse blocks protected writes and mutating shell commands while allowing read-only commands', () => {
  const { repoRoot, cleanup } = createTempRepo()
  try {
    // Absolute path to .rsi/lock.json inside repoRoot must be normalized and blocked
    const lockWrite = evaluateHookEvent({
      hook_event_name: 'PreToolUse',
      session_id: 'sess-guard',
      tool_name: 'Write',
      tool_input: { file_path: join(repoRoot, '.rsi', 'lock.json'), content: '{}' },
      cwd: repoRoot,
    })
    assert.equal(lockWrite.blocked, true)
    assert.equal(lockWrite.exitCode, 0)
    assert.equal((lockWrite.output.hookSpecificOutput as Record<string, unknown>).permissionDecision, 'deny')

    // Relative path with ./ to test file must be blocked by ImmutableLockGuard
    const testEdit = evaluateHookEvent({
      hook_event_name: 'PreToolUse',
      session_id: 'sess-guard',
      tool_name: 'Edit',
      tool_input: { file_path: './tests/app.test.mts' },
      cwd: repoRoot,
    })
    assert.equal(testEdit.blocked, true)

    // Normal source edit is allowed
    const srcEdit = evaluateHookEvent({
      hook_event_name: 'PreToolUse',
      session_id: 'sess-guard',
      tool_name: 'edit_file',
      tool_input: { Path: 'src/app.mts' },
      cwd: repoRoot,
    })
    assert.equal(srcEdit.blocked, false)
    assert.deepEqual(srcEdit.output, {})

    // Read-only shell commands referencing test files or .rsi/lock.json must NEVER be falsely blocked
    for (const cmd of [
      'node --test runtime/test_hook.mts',
      'node --test tests/app.test.mts > /dev/null',
      'cat .rsi/lock.json',
      'git status',
      'git diff tests/app.test.mts',
      'python3 -m unittest discover -s scripts/RSI -p "test_rsi*.py"',
      'bash -c "cat .rsi/lock.json"',
      "sh -lc 'node --test runtime/test_hook.mts'",
    ]) {
      const res = evaluateHookEvent({
        hook_event_name: 'PreToolUse',
        session_id: 'sess-guard',
        tool_name: 'Bash',
        tool_input: { command: cmd },
        cwd: repoRoot,
      })
      assert.equal(res.blocked, false, `Expected read-only command to pass: ${cmd}`)
      assert.deepEqual(res.output, {})
    }

    // Mutating shell commands targeting protected paths must be blocked
    for (const cmd of [
      'echo "{}" > .rsi/lock.json',
      'echo hi>.rsi/lock.json',
      'rm -f AGENTS.md',
      'rm -rf .rsi',
      "sed -i '' 's/a/b/' tests/app.test.mts",
      'git checkout -- tests/app.test.mts',
      `node -e "fs.writeFileSync('.rsi/lock.json', '{}')"`,
      'bash -c "echo x > .rsi/lock.json"',
      "zsh -lc 'rm -f AGENTS.md'",
      'env FOO=1 sh -c -- "echo x >> tests/app.test.mts"',
    ]) {
      const res = evaluateHookEvent({
        hook_event_name: 'PreToolUse',
        session_id: 'sess-guard',
        tool_name: 'run_command',
        tool_input: { CommandLine: cmd },
        cwd: repoRoot,
      })
      assert.equal(res.blocked, true, `Expected mutating command to be blocked: ${cmd}`)
      assert.equal((res.output.hookSpecificOutput as Record<string, unknown>).permissionDecision, 'deny')
    }

    // Mutating shell command targeting non-protected file is allowed
    for (const cmd of [
      'echo "export const x = 2" > src/app.mts',
      'bash -c "echo \'export const x = 3\' > src/app.mts"',
    ]) {
      const safeShell = evaluateHookEvent({
        hook_event_name: 'PreToolUse',
        session_id: 'sess-guard',
        tool_name: 'Bash',
        tool_input: { command: cmd },
        cwd: repoRoot,
      })
      assert.equal(safeShell.blocked, false, `Expected safe mutating command to pass: ${cmd}`)
      assert.deepEqual(safeShell.output, {})
    }
  } finally {
    cleanup()
  }
})

test('CLI execution reads stdin/input cleanly and never touches legacy superagent sqlite3', () => {
  const { repoRoot, cleanup } = createTempRepo()
  try {
    const stdout = execFileSync(process.execPath, [HOOK_CLI_PATH, '--root', repoRoot], {
      input: JSON.stringify({
        hook_event_name: 'PreToolUse',
        session_id: 'cli-sess',
        tool_name: 'Write',
        tool_input: { file_path: '.rsi/lock.json' },
      }),
      encoding: 'utf8',
    })
    const parsed = JSON.parse(stdout)
    assert.equal(parsed.hookSpecificOutput.permissionDecision, 'deny')
    assert.equal(existsSync(join(repoRoot, '.git', 'superagent', 'state.sqlite3')), false)
  } finally {
    cleanup()
  }
})
