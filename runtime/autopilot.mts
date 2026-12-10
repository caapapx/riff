import { execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import {
  CliWorktreeDriver,
  DEFAULT_CLAUDE_MODEL,
  DRIVER_ADAPTER_PRESETS,
  DiscoveryScheduler,
  ImmutableLockGuard,
  WorktreeSandbox,
  buildSeatbeltProfile,
  execInSeatbelt,
  isSandboxExecAvailable,
  parseClaudeJsonOutput,
  resolveClaudeModel,
  resolveGitWorktreeAdminDir,
  sanitizeWorktreeId,
} from './driver.mts'
import type {
  ClaudeJsonSummary,
  DispatchExecutionDetail,
  DriverAdapterKind,
  ImmutableVerifyResult,
  PromptTransport,
} from './driver.mts'
import { ApprovalInbox, resolveInboxPath } from './inbox.mts'
import type { InboxCard, InboxCardKind, InboxCounts } from './inbox.mts'
import { buildCacheFriendlyPrompt } from './orchestrator.mts'
import type { DispatchRecord, TaskPacket } from './orchestrator.mts'
import { BehavioralRatchet, TracePackExporter, resolveRatchetStatePath } from './ratchet.mts'
import type { FailureSnippet, RatchetDecision, TracePackManifest } from './ratchet.mts'

export type VerifyCommandSpec =
  | string
  | {
      command: string
      args?: readonly string[]
      timeoutMs?: number
      env?: Record<string, string | undefined>
    }

export type VerifyExecutionResult = {
  ran: boolean
  ok: boolean
  exitCode: number
  durationMs: number
  stdout: string
  stderr: string
  parsedScores?: {
    devScore?: number
    heldOutScore?: number
    bareBaselineScore?: number
  }
}

export type AutopilotCycleOptions = {
  repoRoot?: string
  inboxDbPath?: string
  ratchetStatePath?: string
  task?: TaskPacket
  baseSha?: string
  adapter?: DriverAdapterKind
  model?: string
  binary?: string
  args?: readonly string[]
  promptTransport?: PromptTransport
  env?: Record<string, string | undefined>
  sandbox?: boolean
  dryRun?: boolean
  timeoutMs?: number
  worktreeParentDir?: string
  immutablePaths?: readonly string[]
  verifyCommand?: VerifyCommandSpec
  devScore?: number
  heldOutScore?: number
  bareBaselineScore?: number
  baselineHeldOut?: number
  baselineDev?: number
  baselineBytes?: number
  allowWeakProposer?: boolean
  isCoreEdit?: boolean
  cardKind?: InboxCardKind
  traceOutDir?: string
  enqueueOnFailure?: boolean
}

export type AutopilotCycleResult = {
  ok: boolean
  status: 'enqueued' | 'idle' | 'reverted' | 'dry_run'
  repoRoot: string
  task?: TaskPacket
  dispatchDetail?: DispatchExecutionDetail
  verifyResult?: VerifyExecutionResult
  ratchetDecision?: RatchetDecision
  tracePack?: TracePackManifest
  card?: InboxCard
  reason?: string
}

export type WakeupProcessItemResult = {
  cardId: string
  decision: 'approved' | 'rejected' | 'rework'
  action: 'committed' | 'rolled_back' | 'reworked' | 'error'
  ok: boolean
  commitSha?: string
  branchName?: string
  receiptPath?: string
  newCardId?: string
  sessionId?: string
  error?: string
}

export type WakeupDaemonOptions = {
  repoRoot?: string
  inboxDbPath?: string
  ratchetStatePath?: string
  adapter?: DriverAdapterKind
  model?: string
  binary?: string
  args?: readonly string[]
  promptTransport?: PromptTransport
  env?: Record<string, string | undefined>
  sandbox?: boolean
  timeoutMs?: number
  immutablePaths?: readonly string[]
  verifyCommand?: VerifyCommandSpec
  receiptDir?: string
  intervalMs?: number
  maxTicks?: number
  signal?: AbortSignal
}

export type WakeupProcessSummary = {
  ok: boolean
  repoRoot: string
  processedCount: number
  results: WakeupProcessItemResult[]
}

const MAX_DIFF_EXCERPT_BYTES = 16 * 1024
const DEFAULT_VERIFY_TIMEOUT_MS = 120_000

function isAdapterKind(value: string): value is DriverAdapterKind {
  return value === 'codex' || value === 'claude' || value === 'kimi' || value === 'dsh' || value === 'custom'
}

function truncateUtf8(raw: string, maxBytes: number): string {
  const buf = Buffer.from(raw, 'utf8')
  if (buf.length <= maxBytes) return raw
  return `${buf.subarray(0, maxBytes).toString('utf8')}\n... [truncated]`
}

function resolveGitCommonDir(repoRoot: string): string {
  try {
    const raw = execFileSync('git', ['-C', repoRoot, 'rev-parse', '--git-common-dir'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
    if (raw) return isAbsolute(raw) ? raw : resolve(repoRoot, raw)
  } catch {
    // Fallback below
  }
  return join(repoRoot, '.git')
}

function resolveCurrentBranch(dir: string): string {
  return execFileSync('git', ['-C', dir, 'rev-parse', '--abbrev-ref', 'HEAD'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}

function resolveHeadSha(dir: string): string {
  return execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}

function assertSafeIsolatedBranch(repoRoot: string, worktreePath: string, branchName?: string): string {
  const absRepo = realpathSync(resolve(repoRoot))
  const absWt = realpathSync(resolve(worktreePath))
  if (absWt === absRepo) {
    throw new Error(`safety_violation: worktreePath must not equal main repoRoot (${absRepo})`)
  }
  const currentBranch = resolveCurrentBranch(absWt)
  if (!currentBranch || currentBranch === 'master' || currentBranch === 'main' || currentBranch === 'HEAD') {
    throw new Error(`safety_violation: refusing operation on protected branch "${currentBranch}"`)
  }
  if (branchName && branchName !== currentBranch) {
    throw new Error(`safety_violation: branch mismatch (expected ${branchName}, got ${currentBranch})`)
  }
  if (!currentBranch.startsWith('rsi/')) {
    throw new Error(`safety_violation: branch "${currentBranch}" is not an isolated rsi/* branch`)
  }
  return currentBranch
}

function captureWorktreeDiff(worktreePath: string, baseSha?: string): {
  diff: string
  changedFiles: string[]
  untrackedFiles: string[]
  allTargetPaths: string[]
  changedLines: number
  candidateBytes: number
} {
  const ref = baseSha?.trim() || 'HEAD'
  let diff = ''
  try {
    diff = execFileSync('git', ['-C', worktreePath, 'diff', ref], {
      encoding: 'utf8',
      maxBuffer: 2 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  } catch {
    diff = execFileSync('git', ['-C', worktreePath, 'diff'], {
      encoding: 'utf8',
      maxBuffer: 2 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  }

  let changedFiles: string[] = []
  try {
    changedFiles = execFileSync('git', ['-C', worktreePath, 'diff', '--name-only', ref], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
      .split(/\r?\n/)
      .map(s => s.trim())
      .filter(Boolean)
  } catch {
    changedFiles = []
  }

  const untrackedFiles = execFileSync('git', ['-C', worktreePath, 'ls-files', '--others', '--exclude-standard'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
    .split(/\r?\n/)
    .map(s => s.trim())
    .filter(Boolean)

  let changedLines = 0
  for (const line of diff.split(/\r?\n/)) {
    if ((line.startsWith('+') && !line.startsWith('+++')) || (line.startsWith('-') && !line.startsWith('---'))) {
      changedLines += 1
    }
  }

  const allTargetPaths = Array.from(new Set([...changedFiles, ...untrackedFiles]))
  return {
    diff,
    changedFiles,
    untrackedFiles,
    allTargetPaths,
    changedLines,
    candidateBytes: Buffer.byteLength(diff, 'utf8'),
  }
}

function extractSessionId(stdout: string | undefined, summary?: ClaudeJsonSummary | null): string {
  if (summary?.sessionId) return summary.sessionId
  if (!stdout) return ''
  const parsed = parseClaudeJsonOutput(stdout)
  return parsed?.sessionId ?? ''
}

function parseVerifyScores(stdout: string): VerifyExecutionResult['parsedScores'] | undefined {
  const trimmed = stdout.trim()
  if (!trimmed) return undefined
  const candidates = [trimmed, ...trimmed.split(/\r?\n/).reverse().slice(0, 5)]
  for (const line of candidates) {
    if (!line.startsWith('{')) continue
    try {
      const obj = JSON.parse(line) as Record<string, unknown>
      if (obj.schema === 'eval-ultra-gate/v1') {
        const passed = obj.status === 'PASS'
        return { devScore: passed ? 1 : 0, heldOutScore: passed ? 1 : 0 }
      }
      const devScore = typeof obj.devScore === 'number' && Number.isFinite(obj.devScore) ? obj.devScore : undefined
      const heldOutScore =
        typeof obj.heldOutScore === 'number' && Number.isFinite(obj.heldOutScore) ? obj.heldOutScore : undefined
      const bareBaselineScore =
        typeof obj.bareBaselineScore === 'number' && Number.isFinite(obj.bareBaselineScore)
          ? obj.bareBaselineScore
          : undefined
      if (devScore !== undefined || heldOutScore !== undefined) {
        return { devScore, heldOutScore, bareBaselineScore }
      }
    } catch {
      // Ignore non-JSON lines
    }
  }
  return undefined
}

async function runCommandBounded(
  command: string,
  args: readonly string[],
  opts: {
    cwd: string
    input?: string
    env?: Record<string, string | undefined>
    timeoutMs?: number
    sandbox?: boolean
  },
): Promise<{ exitCode: number; timedOut: boolean; durationMs: number; stdout: string; stderr: string }> {
  const useSandbox = Boolean(opts.sandbox) && isSandboxExecAvailable()
  if (useSandbox) {
    const profile = buildSeatbeltProfile({
      worktreePath: opts.cwd,
      gitWorktreeAdminDir: resolveGitWorktreeAdminDir(opts.cwd),
    })
    return execInSeatbelt(profile, command, args, {
      cwd: opts.cwd,
      input: opts.input,
      env: opts.env,
      timeoutMs: opts.timeoutMs ?? DEFAULT_VERIFY_TIMEOUT_MS,
      maxOutputBytes: 64 * 1024,
    })
  }

  const startedAt = Date.now()
  const timeoutMs = Math.max(100, Math.floor(opts.timeoutMs ?? DEFAULT_VERIFY_TIMEOUT_MS))
  const mergedEnv: NodeJS.ProcessEnv = { ...process.env }
  if (opts.env) {
    for (const [k, v] of Object.entries(opts.env)) {
      if (v === undefined) delete mergedEnv[k]
      else mergedEnv[k] = v
    }
  }

  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(command, [...args], {
      cwd: opts.cwd,
      shell: false,
      env: mergedEnv,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    const stdoutChunks: Buffer[] = []
    const stderrChunks: Buffer[] = []
    let stdoutBytes = 0
    let stderrBytes = 0
    const maxBytes = 64 * 1024
    let timedOut = false
    let settled = false

    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGTERM')
      setTimeout(() => {
        try {
          child.kill('SIGKILL')
        } catch {
          // ignore
        }
      }, 1000).unref()
    }, timeoutMs)

    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdoutBytes < maxBytes) {
        const slice = chunk.subarray(0, maxBytes - stdoutBytes)
        stdoutChunks.push(slice)
        stdoutBytes += slice.length
      }
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderrBytes < maxBytes) {
        const slice = chunk.subarray(0, maxBytes - stderrBytes)
        stderrChunks.push(slice)
        stderrBytes += slice.length
      }
    })
    child.on('error', err => {
      clearTimeout(timer)
      if (!settled) {
        settled = true
        rejectPromise(err)
      }
    })
    child.on('close', (code, signal) => {
      clearTimeout(timer)
      if (!settled) {
        settled = true
        resolvePromise({
          exitCode: typeof code === 'number' ? code : signal ? 128 : 1,
          timedOut,
          durationMs: Date.now() - startedAt,
          stdout: Buffer.concat(stdoutChunks).toString('utf8'),
          stderr: Buffer.concat(stderrChunks).toString('utf8'),
        })
      }
    })
    child.stdin?.on('error', () => {
      // ignore EPIPE
    })
    if (opts.input !== undefined) child.stdin?.write(opts.input, 'utf8')
    child.stdin?.end()
  })
}

async function runVerifyCommand(
  worktreePath: string,
  spec: VerifyCommandSpec | undefined,
  sandbox: boolean,
): Promise<VerifyExecutionResult> {
  if (!spec) {
    return { ran: false, ok: true, exitCode: 0, durationMs: 0, stdout: '', stderr: '' }
  }
  const command = typeof spec === 'string' ? '/bin/sh' : spec.command
  const args = typeof spec === 'string' ? ['-c', spec] : [...(spec.args ?? [])]
  const timeoutMs = typeof spec === 'string' ? DEFAULT_VERIFY_TIMEOUT_MS : spec.timeoutMs
  const env = typeof spec === 'string' ? undefined : spec.env

  const res = await runCommandBounded(command, args, {
    cwd: worktreePath,
    timeoutMs,
    env,
    sandbox,
  })
  return {
    ran: true,
    ok: !res.timedOut && res.exitCode === 0,
    exitCode: res.exitCode,
    durationMs: res.durationMs,
    stdout: res.stdout,
    stderr: res.stderr,
    parsedScores: parseVerifyScores(res.stdout),
  }
}

function cleanupWorktreeAndBranch(repoRoot: string, worktreePath: string, branchName: string): {
  ok: boolean
  worktreeRemoved: boolean
  branchDeleted: boolean
  errors: string[]
} {
  const safeId = sanitizeWorktreeId(branchName.replace(/^rsi\//, '') || basename(worktreePath))
  const sandbox = new WorktreeSandbox({
    repoRoot,
    id: safeId,
    worktreePath,
  })
  const res = sandbox.rollback()
  // Also explicitly attempt to delete the original branchName if it differs from sandbox.branchName
  if (branchName && branchName !== sandbox.branchName && branchName.startsWith('rsi/')) {
    try {
      execFileSync('git', ['-C', repoRoot, 'show-ref', '--verify', '--quiet', `refs/heads/${branchName}`], {
        stdio: ['ignore', 'ignore', 'ignore'],
      })
      execFileSync('git', ['-C', repoRoot, 'branch', '-D', branchName], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch {
      // Ignore if branch did not exist
    }
  }
  const parentDir = dirname(resolve(worktreePath))
  if (basename(parentDir).startsWith('rsi-wt-') && existsSync(parentDir)) {
    try {
      rmSync(parentDir, { recursive: true, force: true })
    } catch {
      // Best-effort wrapper cleanup
    }
  }
  return {
    ok: res.ok,
    worktreeRemoved: res.worktreeRemoved,
    branchDeleted: res.branchDeleted,
    errors: res.errors,
  }
}

function buildReworkPrompt(card: InboxCard, immutablePaths: readonly string[]): string {
  const built = buildCacheFriendlyPrompt({
    staticPrefix: [
      'RSI Rework Turn Contract:',
      `- Immutable paths (DO NOT modify, delete, or create): ${immutablePaths.join(', ')}`,
      '- Apply the human review annotation strictly inside the existing isolated worktree.',
      '- Do not fabricate test results or weaken assertions.',
    ].join('\n'),
    frozenBaseline: [
      `Original Card ID: ${card.id}`,
      `Task ID: ${card.taskId}`,
      `Title: ${card.title}`,
      card.summary ? `Summary: ${card.summary}` : '',
      `Branch: ${card.branchName || '(isolated)'}`,
    ]
      .filter(Boolean)
      .join('\n'),
    dynamicTurn: [
      `Human Decision: ${card.status}`,
      `Human Annotation: ${card.annotation || '(no annotation provided)'}`,
      card.diffExcerpt ? `Previous Diff Excerpt:\n${truncateUtf8(card.diffExcerpt, 4096)}` : '',
    ]
      .filter(Boolean)
      .join('\n\n'),
  })
  return built.prompt
}

function resolveInvocationForRework(opts: {
  adapter: DriverAdapterKind
  model?: string
  binary?: string
  args?: readonly string[]
  promptTransport?: PromptTransport
  resumeSessionId?: string
  promptFilePath?: string
}): { binary: string; args: string[]; promptTransport: PromptTransport; model?: string; usedResume: boolean } {
  const preset = DRIVER_ADAPTER_PRESETS[opts.adapter]
  const binary = opts.binary?.trim() || preset.binary
  const model = opts.adapter === 'claude' ? resolveClaudeModel(opts.model) : opts.model?.trim() || undefined
  const resumeSessionId = opts.resumeSessionId?.trim() || undefined

  let rawArgs: string[]
  if (opts.args) {
    rawArgs = [...opts.args]
  } else if (opts.adapter === 'claude') {
    rawArgs = ['-p', '--model', model!, '--output-format', 'json', '--permission-mode', 'acceptEdits']
  } else {
    rawArgs = [...preset.defaultArgs]
  }

  let usedResume = false
  if (opts.adapter === 'claude' && resumeSessionId && !rawArgs.includes('--resume')) {
    rawArgs.push('--resume', resumeSessionId)
    usedResume = true
  }

  const promptTransport = opts.promptTransport ?? preset.promptTransport
  const args = rawArgs.map(arg => (opts.promptFilePath ? arg.replace(/\{promptFile\}/g, opts.promptFilePath) : arg))
  return {
    binary,
    args,
    promptTransport,
    ...(model ? { model } : {}),
    usedResume,
  }
}

export async function runAutopilotCycle(opts: AutopilotCycleOptions = {}): Promise<AutopilotCycleResult> {
  const repoRoot = resolve(opts.repoRoot ?? process.cwd())
  const adapter: DriverAdapterKind = opts.adapter ?? 'claude'
  const model = adapter === 'claude' ? resolveClaudeModel(opts.model) : opts.model?.trim() || DEFAULT_CLAUDE_MODEL
  const sandboxEnabled = opts.sandbox ?? true

  let task = opts.task
  if (!task) {
    const discovered = DiscoveryScheduler.discoverCandidates(repoRoot)
    if (discovered.length === 0) {
      return {
        ok: true,
        status: 'idle',
        repoRoot,
        reason: 'no_candidates',
      }
    }
    task = discovered[0]
  }

  const dispatchId = `disp-${randomUUID().slice(0, 8)}`
  const baseSha = opts.baseSha?.trim() || resolveHeadSha(repoRoot)
  const record: DispatchRecord = {
    taskId: task.taskId,
    dispatchId,
    candidateSha: baseSha,
    seatId: `seat-${adapter}`,
    targetRepo: repoRoot,
    issuedAtIso: new Date().toISOString(),
    status: 'active',
  }

  const driver = new CliWorktreeDriver({
    adapter,
    model,
    sandbox: sandboxEnabled,
    dryRun: opts.dryRun,
    keepWorktree: true,
    binary: opts.binary,
    args: opts.args,
    promptTransport: opts.promptTransport,
    env: opts.env,
    worktreeParentDir: opts.worktreeParentDir,
    immutablePaths: opts.immutablePaths,
    timeoutMs: opts.timeoutMs,
  })

  const dispatchRes = await driver.dispatch(task, record)
  const detail = dispatchRes.handleId ? driver.getResult(dispatchRes.handleId) : driver.getLastResult()

  if (opts.dryRun) {
    return {
      ok: dispatchRes.accepted,
      status: 'dry_run',
      repoRoot,
      task,
      dispatchDetail: detail,
    }
  }

  if (!detail) {
    return {
      ok: false,
      status: 'reverted',
      repoRoot,
      task,
      reason: dispatchRes.error ?? 'missing_dispatch_detail',
    }
  }

  const worktreeExists = existsSync(detail.worktreePath)
  const guard = new ImmutableLockGuard({ immutablePaths: opts.immutablePaths })
  let verifyResult: VerifyExecutionResult = { ran: false, ok: false, exitCode: 1, durationMs: 0, stdout: '', stderr: '' }
  let postVerifyImmutable: ImmutableVerifyResult | null = null

  if (dispatchRes.accepted && worktreeExists) {
    guard.snapshot(detail.worktreePath)
    verifyResult = await runVerifyCommand(detail.worktreePath, opts.verifyCommand, sandboxEnabled)
    postVerifyImmutable = guard.verify(detail.worktreePath)
  }

  const gitState = worktreeExists
    ? captureWorktreeDiff(detail.worktreePath, detail.baseSha)
    : { diff: '', changedFiles: [], untrackedFiles: [], allTargetPaths: [], changedLines: 0, candidateBytes: 0 }

  const driverFailed = !dispatchRes.accepted
  const immutableTampered = Boolean(
    (detail.immutableCheck && !detail.immutableCheck.ok) || (postVerifyImmutable && !postVerifyImmutable.ok),
  )
  const verifyPassed = !driverFailed && !immutableTampered && verifyResult.ok

  const devScore =
    opts.devScore ?? verifyResult.parsedScores?.devScore ?? (verifyPassed ? 1 : 0)
  const heldOutScore =
    opts.heldOutScore ?? verifyResult.parsedScores?.heldOutScore ?? (verifyPassed ? 1 : 0)
  const bareBaselineScore =
    opts.bareBaselineScore ?? verifyResult.parsedScores?.bareBaselineScore ?? 0
  const baselineHeldOut = opts.baselineHeldOut ?? 0
  const baselineDev = opts.baselineDev ?? 0
  const baselineBytes = opts.baselineBytes ?? 0

  const ratchetStatePath = resolveRatchetStatePath(repoRoot, opts.ratchetStatePath)
  const ratchet = new BehavioralRatchet({
    statePath: ratchetStatePath,
    allowWeakProposer: opts.allowWeakProposer,
  })
  const ratchetDecision = ratchet.decide({
    devScore,
    heldOutScore,
    bareBaselineScore,
    baselineHeldOut,
    baselineDev,
    baselineBytes,
    candidateBytes: gitState.candidateBytes,
    changedFiles: gitState.allTargetPaths.length,
    changedLines: gitState.changedLines,
    targetPaths: gitState.allTargetPaths,
    diff: gitState.diff,
    summary: task.goal,
    proposerModel: detail.model ?? model,
    allowWeakProposer: opts.allowWeakProposer,
    isCoreEdit: opts.isCoreEdit,
    rewardHackingViolations: immutableTampered ? ['immutable_lock_guard_violation'] : [],
  })

  const commonDir = resolveGitCommonDir(repoRoot)
  const inbox = new ApprovalInbox(resolveInboxPath(repoRoot, opts.inboxDbPath))
  try {
    if (driverFailed || !verifyPassed || ratchetDecision.verdict === 'revert') {
      const traceDir =
        opts.traceOutDir ?? join(commonDir, 'rsi-trace-packs', `${sanitizeWorktreeId(task.taskId)}-${Date.now()}`)
      const failureSnippets: FailureSnippet[] = [
        ...(dispatchRes.error
          ? [
              {
                source: 'driver',
                kind: 'trace',
                line: 1,
                message: dispatchRes.error,
                snippet: dispatchRes.error,
              },
            ]
          : []),
        ...(verifyResult.ran && !verifyResult.ok
          ? [
              {
                source: 'verify',
                kind: 'log',
                line: 1,
                exitCode: verifyResult.exitCode,
                message: `verify exit=${verifyResult.exitCode}`,
                snippet: (verifyResult.stderr || verifyResult.stdout).slice(0, 500),
              },
            ]
          : []),
      ]
      const traceRepo = worktreeExists ? detail.worktreePath : repoRoot
      const tracePack = TracePackExporter.export({
        repoRoot: traceRepo,
        outDir: traceDir,
        maxSessions: 0,
        failures: failureSnippets,
      })

      if (worktreeExists && !detail.rolledBack) {
        cleanupWorktreeAndBranch(repoRoot, detail.worktreePath, detail.branchName)
      }

      let failureCard: InboxCard | undefined
      if (opts.enqueueOnFailure) {
        failureCard = inbox.add({
          kind: 'escalation',
          title: `[${task.taskId}] Failed/reverted: ${task.goal}`,
          summary: [
            `Ratchet verdict: ${ratchetDecision.verdict} (${ratchetDecision.reasons.join(', ') || 'none'})`,
            dispatchRes.error ? `Driver error: ${dispatchRes.error}` : '',
            verifyResult.ran && !verifyResult.ok ? `Verify exit: ${verifyResult.exitCode}` : '',
          ]
            .filter(Boolean)
            .join('\n'),
          repo: repoRoot,
          candidateSha: detail.baseSha,
          diffExcerpt: truncateUtf8(gitState.diff, MAX_DIFF_EXCERPT_BYTES),
          metricsJson: {
            driverAccepted: dispatchRes.accepted,
            verifyPassed,
            verifyExitCode: verifyResult.exitCode,
            ratchetDecision,
          },
          evidencePaths: [join(tracePack.outDir, 'manifest.json'), join(tracePack.outDir, tracePack.failuresFile)],
          taskId: task.taskId,
          dispatchId,
          adapter,
          model: detail.model ?? model,
          sessionId: extractSessionId(detail.exec?.stdout, detail.claudeSummary),
        })
      }

      return {
        ok: false,
        status: 'reverted',
        repoRoot,
        task,
        dispatchDetail: detail,
        verifyResult,
        ratchetDecision,
        tracePack,
        ...(failureCard ? { card: failureCard } : {}),
        reason: dispatchRes.error ?? ratchetDecision.reasons.join(',') ?? 'verify_failed',
      }
    }

    const sessionId = extractSessionId(detail.exec?.stdout, detail.claudeSummary)
    const cardKind: InboxCardKind =
      opts.cardKind ?? (ratchetDecision.verdict === 'hold' ? 'ratchet_candidate' : 'diff')
    const diffSummaryLines = gitState.diff
      ? truncateUtf8(gitState.diff, MAX_DIFF_EXCERPT_BYTES)
      : gitState.untrackedFiles.length > 0
        ? `Untracked files:\n${gitState.untrackedFiles.map(f => `+ ${f}`).join('\n')}`
        : '(no working tree diff)'

    const card = inbox.add({
      kind: cardKind,
      title: `[${task.taskId}] ${task.goal}`,
      summary: [
        `Ratchet verdict: ${ratchetDecision.verdict}`,
        `Branch: ${detail.branchName}`,
        `Files: ${gitState.allTargetPaths.join(', ') || '(none)'}`,
        verifyResult.ran ? `Verify: pass (exit 0, ${verifyResult.durationMs}ms)` : 'Verify: skipped',
      ].join(' | '),
      repo: repoRoot,
      candidateSha: detail.baseSha,
      diffExcerpt: diffSummaryLines,
      metricsJson: {
        driverAccepted: dispatchRes.accepted,
        verifyPassed,
        verifyExitCode: verifyResult.exitCode,
        claudeSummary: detail.claudeSummary ?? null,
        ratchetDecision,
      },
      evidencePaths: gitState.allTargetPaths,
      taskId: task.taskId,
      dispatchId,
      worktreePath: detail.worktreePath,
      branchName: detail.branchName,
      adapter,
      model: detail.model ?? model,
      sessionId,
    })

    return {
      ok: true,
      status: 'enqueued',
      repoRoot,
      task,
      dispatchDetail: detail,
      verifyResult,
      ratchetDecision,
      card,
    }
  } finally {
    inbox.close()
  }
}

export class InboxWakeupDaemon {
  readonly repoRoot: string
  readonly inboxDbPath: string
  #options: WakeupDaemonOptions

  constructor(options: WakeupDaemonOptions = {}) {
    this.repoRoot = resolve(options.repoRoot ?? process.cwd())
    this.inboxDbPath = resolveInboxPath(this.repoRoot, options.inboxDbPath)
    this.#options = { ...options }
  }

  async processOnce(
    repoRoot = this.repoRoot,
    overrideOpts: Partial<WakeupDaemonOptions> = {},
  ): Promise<WakeupProcessSummary> {
    const resolvedRepo = resolve(repoRoot)
    const opts: WakeupDaemonOptions = { ...this.#options, ...overrideOpts, repoRoot: resolvedRepo }
    const dbPath = resolveInboxPath(resolvedRepo, opts.inboxDbPath ?? this.inboxDbPath)
    const inbox = new ApprovalInbox(dbPath)
    const results: WakeupProcessItemResult[] = []

    try {
      const pending = inbox.listUnconsumedDecisions()
      for (const card of pending) {
        const cardRepo = card.repo ? resolve(card.repo) : resolvedRepo
        if (card.status === 'approved') {
          results.push(await this.#handleApproved(inbox, cardRepo, card, opts))
        } else if (card.status === 'rejected') {
          results.push(this.#handleRejected(inbox, cardRepo, card))
        } else if (card.status === 'rework') {
          results.push(await this.#handleRework(inbox, cardRepo, card, opts))
        }
      }
      return {
        ok: results.every(r => r.ok),
        repoRoot: resolvedRepo,
        processedCount: results.length,
        results,
      }
    } finally {
      inbox.close()
    }
  }

  async #handleApproved(
    inbox: ApprovalInbox,
    repoRoot: string,
    card: InboxCard,
    opts: WakeupDaemonOptions,
  ): Promise<WakeupProcessItemResult> {
    try {
      if (!card.worktreePath || !existsSync(card.worktreePath)) {
        throw new Error(`worktreePath missing or does not exist: ${card.worktreePath || '(empty)'}`)
      }
      const branchName = assertSafeIsolatedBranch(repoRoot, card.worktreePath, card.branchName || undefined)

      // Verify immutable paths were not touched in the worktree
      const guard = new ImmutableLockGuard({ immutablePaths: opts.immutablePaths })
      const gitState = captureWorktreeDiff(card.worktreePath, card.candidateSha || 'HEAD')
      const immutableTouched = gitState.allTargetPaths.filter(p => guard.matchesPath(p))
      if (immutableTouched.length > 0) {
        throw new Error(`reward_hacking_violation: immutable path(s) modified: ${immutableTouched.join(', ')}`)
      }

      if (opts.verifyCommand) {
        const verify = await runVerifyCommand(card.worktreePath, opts.verifyCommand, opts.sandbox ?? true)
        if (!verify.ok) {
          throw new Error(`verify_failed on approval (exit ${verify.exitCode}): ${verify.stderr.slice(0, 300)}`)
        }
      }

      const statusOut = execFileSync('git', ['-C', card.worktreePath, 'status', '--porcelain'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim()

      if (statusOut.length > 0) {
        execFileSync('git', ['-C', card.worktreePath, 'add', '-A'], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        })
        const commitMsg = [
          `rsi(${card.taskId || card.id}): ${card.title}`,
          '',
          `Inbox-Card: ${card.id}`,
          card.annotation ? `Human-Annotation: ${card.annotation}` : '',
        ]
          .filter(Boolean)
          .join('\n')
        execFileSync('git', ['-C', card.worktreePath, 'commit', '-m', commitMsg], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        })
      }

      const commitSha = resolveHeadSha(card.worktreePath)
      const mainBranch = resolveCurrentBranch(repoRoot)
      const mainHeadSha = resolveHeadSha(repoRoot)
      const commonDir = resolveGitCommonDir(repoRoot)
      const receiptDir = opts.receiptDir ? resolve(opts.receiptDir) : join(commonDir, 'rsi-receipts')
      mkdirSync(receiptDir, { recursive: true })
      const receiptPath = join(receiptDir, `${sanitizeWorktreeId(card.id)}.json`)
      const receipt = {
        schema: 'rsi-branch-pr-receipt/v1',
        cardId: card.id,
        taskId: card.taskId,
        decision: 'approved',
        annotation: card.annotation,
        repoRoot,
        worktreePath: card.worktreePath,
        branchName,
        commitSha,
        mainBranch,
        mainHeadSha,
        prReady: true,
        mergedToMain: false,
        pushedToRemote: false,
        createdAtIso: new Date().toISOString(),
      }
      writeFileSync(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`, 'utf8')
      inbox.markConsumed(card.id, receipt)

      return {
        cardId: card.id,
        decision: 'approved',
        action: 'committed',
        ok: true,
        commitSha,
        branchName,
        receiptPath,
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      inbox.markConsumed(card.id, { action: 'error', decision: 'approved', error: message })
      return {
        cardId: card.id,
        decision: 'approved',
        action: 'error',
        ok: false,
        error: message,
      }
    }
  }

  #handleRejected(inbox: ApprovalInbox, repoRoot: string, card: InboxCard): WakeupProcessItemResult {
    try {
      let rollbackSummary: Record<string, unknown> = { skipped: true, reason: 'no_worktree_path' }
      if (card.worktreePath) {
        const absRepo = realpathSync(resolve(repoRoot))
        if (existsSync(card.worktreePath) && realpathSync(resolve(card.worktreePath)) === absRepo) {
          throw new Error(`safety_violation: refusing to rollback main repoRoot (${absRepo})`)
        }
        rollbackSummary = cleanupWorktreeAndBranch(repoRoot, card.worktreePath, card.branchName)
      }
      const receipt = {
        schema: 'rsi-reject-receipt/v1',
        cardId: card.id,
        decision: 'rejected',
        annotation: card.annotation,
        rollback: rollbackSummary,
        consumedAtIso: new Date().toISOString(),
      }
      inbox.markConsumed(card.id, receipt)
      return {
        cardId: card.id,
        decision: 'rejected',
        action: 'rolled_back',
        ok: true,
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      inbox.markConsumed(card.id, { action: 'error', decision: 'rejected', error: message })
      return {
        cardId: card.id,
        decision: 'rejected',
        action: 'error',
        ok: false,
        error: message,
      }
    }
  }

  async #handleRework(
    inbox: ApprovalInbox,
    repoRoot: string,
    card: InboxCard,
    opts: WakeupDaemonOptions,
  ): Promise<WakeupProcessItemResult> {
    let promptTempDir: string | null = null
    try {
      if (!card.worktreePath || !existsSync(card.worktreePath)) {
        throw new Error(`rework worktreePath missing or does not exist: ${card.worktreePath || '(empty)'}`)
      }
      const branchName = assertSafeIsolatedBranch(repoRoot, card.worktreePath, card.branchName || undefined)

      const adapterRaw = opts.adapter ?? (card.adapter && isAdapterKind(card.adapter) ? card.adapter : 'claude')
      const model = opts.model ?? (card.model || undefined)
      const sandboxEnabled = opts.sandbox ?? true
      const guard = new ImmutableLockGuard({ immutablePaths: opts.immutablePaths })
      guard.snapshot(card.worktreePath)

      const prompt = buildReworkPrompt(card, guard.immutablePaths)
      let promptFilePath: string | undefined
      const transport = opts.promptTransport ?? DRIVER_ADAPTER_PRESETS[adapterRaw].promptTransport
      if (transport === 'file') {
        promptTempDir = join(tmpdir(), `rsi-rework-prompt-${randomUUID().slice(0, 8)}`)
        mkdirSync(promptTempDir, { recursive: true, mode: 0o700 })
        promptFilePath = join(promptTempDir, 'prompt.txt')
        writeFileSync(promptFilePath, prompt, { encoding: 'utf8', mode: 0o600 })
      }

      const runAttempt = async (resumeSessionId?: string) => {
        const inv = resolveInvocationForRework({
          adapter: adapterRaw,
          model,
          binary: opts.binary,
          args: opts.args,
          promptTransport: opts.promptTransport,
          resumeSessionId,
          promptFilePath,
        })
        const execRes = await runCommandBounded(inv.binary, inv.args, {
          cwd: card.worktreePath,
          input: inv.promptTransport === 'stdin' ? prompt : undefined,
          env: {
            ...opts.env,
            RSI_TASK_ID: card.taskId,
            RSI_DISPATCH_ID: card.dispatchId,
            RSI_PARENT_CARD_ID: card.id,
            RSI_HUMAN_ANNOTATION: card.annotation,
            RSI_WORKTREE_BRANCH: branchName,
            ...(resumeSessionId ? { RSI_RESUME_SESSION_ID: resumeSessionId } : {}),
            ...(promptFilePath ? { RSI_PROMPT_FILE: promptFilePath } : {}),
          },
          timeoutMs: opts.timeoutMs,
          sandbox: sandboxEnabled,
        })
        const claudeSummary = adapterRaw === 'claude' ? parseClaudeJsonOutput(execRes.stdout) : null
        const failed = execRes.timedOut || execRes.exitCode !== 0 || Boolean(claudeSummary?.isError)
        return { inv, execRes, claudeSummary, failed }
      }

      let attempt = await runAttempt(card.sessionId || undefined)
      let usedFallbackFreshTurn = false
      if (attempt.failed && attempt.inv.usedResume) {
        usedFallbackFreshTurn = true
        attempt = await runAttempt(undefined)
      }

      const immutableAfterDriver = guard.verify(card.worktreePath)
      if (!immutableAfterDriver.ok) {
        const touched = immutableAfterDriver.violations.map(v => `${v.kind}:${v.path}`).join(', ')
        throw new Error(`reward_hacking_violation during rework: ${touched}`)
      }
      if (attempt.failed) {
        throw new Error(
          `rework driver failed (exit ${attempt.execRes.exitCode}): ${attempt.execRes.stderr.trim() || attempt.claudeSummary?.result || 'non-zero exit'}`,
        )
      }

      const verify = await runVerifyCommand(card.worktreePath, opts.verifyCommand, sandboxEnabled)
      const immutableAfterVerify = guard.verify(card.worktreePath)
      if (!immutableAfterVerify.ok) {
        const touched = immutableAfterVerify.violations.map(v => `${v.kind}:${v.path}`).join(', ')
        throw new Error(`reward_hacking_violation during rework verify: ${touched}`)
      }
      if (!verify.ok) {
        throw new Error(`rework verify failed (exit ${verify.exitCode}): ${verify.stderr.slice(0, 300)}`)
      }

      const gitState = captureWorktreeDiff(card.worktreePath, card.candidateSha || 'HEAD')
      const nextSessionId = extractSessionId(attempt.execRes.stdout, attempt.claudeSummary) || card.sessionId
      const newCard = inbox.add({
        kind: card.kind,
        title: card.title,
        summary: `Rework from ${card.id} | Annotation: ${card.annotation || '(none)'} | Files: ${gitState.allTargetPaths.join(', ') || '(none)'}`,
        repo: repoRoot,
        candidateSha: card.candidateSha || resolveHeadSha(card.worktreePath),
        diffExcerpt: truncateUtf8(gitState.diff, MAX_DIFF_EXCERPT_BYTES),
        metricsJson: {
          parentCardId: card.id,
          reworkFromAnnotation: card.annotation,
          usedFallbackFreshTurn,
          verifyPassed: verify.ok,
          verifyExitCode: verify.exitCode,
          claudeSummary: attempt.claudeSummary,
        },
        evidencePaths: gitState.allTargetPaths,
        taskId: card.taskId,
        dispatchId: card.dispatchId,
        worktreePath: card.worktreePath,
        branchName,
        adapter: adapterRaw,
        model: attempt.inv.model ?? card.model,
        sessionId: nextSessionId,
        parentCardId: card.id,
      })

      const receipt = {
        schema: 'rsi-rework-receipt/v1',
        cardId: card.id,
        decision: 'rework',
        newCardId: newCard.id,
        usedFallbackFreshTurn,
        sessionId: nextSessionId,
        consumedAtIso: new Date().toISOString(),
      }
      inbox.markConsumed(card.id, receipt)

      return {
        cardId: card.id,
        decision: 'rework',
        action: 'reworked',
        ok: true,
        branchName,
        newCardId: newCard.id,
        sessionId: nextSessionId,
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      inbox.markConsumed(card.id, { action: 'error', decision: 'rework', error: message })
      return {
        cardId: card.id,
        decision: 'rework',
        action: 'error',
        ok: false,
        error: message,
      }
    } finally {
      if (promptTempDir && existsSync(promptTempDir)) {
        rmSync(promptTempDir, { recursive: true, force: true })
      }
    }
  }

  async watchLoop(loopOpts: {
    repoRoot?: string
    intervalMs?: number
    maxTicks?: number
    signal?: AbortSignal
  } = {}): Promise<{ ok: boolean; ticks: number; processedTotal: number; summaries: WakeupProcessSummary[] }> {
    const repoRoot = resolve(loopOpts.repoRoot ?? this.repoRoot)
    const intervalMs = Math.max(10, Math.floor(loopOpts.intervalMs ?? this.#options.intervalMs ?? 2000))
    const maxTicks =
      typeof loopOpts.maxTicks === 'number' && Number.isFinite(loopOpts.maxTicks) && loopOpts.maxTicks > 0
        ? Math.floor(loopOpts.maxTicks)
        : this.#options.maxTicks
    const signal = loopOpts.signal ?? this.#options.signal

    let ticks = 0
    let processedTotal = 0
    const summaries: WakeupProcessSummary[] = []

    while (!signal?.aborted) {
      ticks += 1
      const summary = await this.processOnce(repoRoot)
      summaries.push(summary)
      processedTotal += summary.processedCount
      if (maxTicks !== undefined && ticks >= maxTicks) break
      if (signal?.aborted) break

      await new Promise<void>(resolveSleep => {
        const timer = setTimeout(() => {
          signal?.removeEventListener('abort', onAbort)
          resolveSleep()
        }, intervalMs)
        const onAbort = () => {
          clearTimeout(timer)
          resolveSleep()
        }
        signal?.addEventListener('abort', onAbort, { once: true })
      })
    }

    return {
      ok: summaries.every(s => s.ok),
      ticks,
      processedTotal,
      summaries,
    }
  }
}

export function getAutopilotStatus(opts: {
  repoRoot?: string
  inboxDbPath?: string
  ratchetStatePath?: string
} = {}): {
  ok: true
  repoRoot: string
  inboxDbPath: string
  counts: InboxCounts
  unconsumedDecisions: number
  candidatesFound: number
  ratchetState: ReturnType<BehavioralRatchet['status']>
} {
  const repoRoot = resolve(opts.repoRoot ?? process.cwd())
  const inboxDbPath = resolveInboxPath(repoRoot, opts.inboxDbPath)
  const inbox = new ApprovalInbox(inboxDbPath)
  try {
    const ratchet = new BehavioralRatchet({
      statePath: resolveRatchetStatePath(repoRoot, opts.ratchetStatePath),
    })
    const candidates = DiscoveryScheduler.discoverCandidates(repoRoot)
    return {
      ok: true,
      repoRoot,
      inboxDbPath,
      counts: inbox.counts(),
      unconsumedDecisions: inbox.listUnconsumedDecisions().length,
      candidatesFound: candidates.length,
      ratchetState: ratchet.status(repoRoot),
    }
  } finally {
    inbox.close()
  }
}

function isDirectCliRun(): boolean {
  const entry = process.argv[1]
  if (!entry) return false
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
}

async function runCli(): Promise<void> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      repo: { type: 'string' },
      root: { type: 'string' },
      db: { type: 'string' },
      'ratchet-state': { type: 'string' },
      adapter: { type: 'string' },
      model: { type: 'string' },
      binary: { type: 'string' },
      'verify-cmd': { type: 'string' },
      'task-json': { type: 'string' },
      'no-sandbox': { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
      'interval-ms': { type: 'string' },
      'max-ticks': { type: 'string' },
      once: { type: 'boolean', default: false },
      'timeout-ms': { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  })

  if (values.help) {
    process.stdout.write(
      [
        'RSI Outer-Loop Autopilot & Inbox Wakeup Daemon',
        '',
        'Usage:',
        '  node runtime/autopilot.mts <once|daemon|status> [options]',
        '',
        'Subcommands:',
        '  once     Run one autopilot cycle (or process pending wakeup decisions if --task-json omitted & idle)',
        '  daemon   Poll ApprovalInbox unconsumed decisions (--interval-ms, --max-ticks, --once)',
        '  status   Inspect inbox counts, unconsumed decisions, discovered candidates, and ratchet state',
      ].join('\n') + '\n',
    )
    return
  }

  const cmd = positionals[0] ?? 'status'
  const repoRoot = resolve(values.repo ?? values.root ?? process.cwd())
  const adapterRaw = values.adapter?.trim() || 'claude'
  if (!isAdapterKind(adapterRaw)) {
    throw new Error(`Unsupported adapter: ${adapterRaw}`)
  }
  const timeoutMs = values['timeout-ms'] ? Number(values['timeout-ms']) : undefined

  if (cmd === 'status') {
    const st = getAutopilotStatus({
      repoRoot,
      inboxDbPath: values.db,
      ratchetStatePath: values['ratchet-state'],
    })
    process.stdout.write(`${JSON.stringify(st, null, 2)}\n`)
    return
  }

  if (cmd === 'daemon') {
    const daemon = new InboxWakeupDaemon({
      repoRoot,
      inboxDbPath: values.db,
      ratchetStatePath: values['ratchet-state'],
      adapter: adapterRaw,
      model: values.model,
      binary: values.binary,
      verifyCommand: values['verify-cmd'],
      sandbox: !values['no-sandbox'],
      timeoutMs,
      intervalMs: values['interval-ms'] ? Number(values['interval-ms']) : undefined,
      maxTicks: values.once ? 1 : values['max-ticks'] ? Number(values['max-ticks']) : undefined,
    })
    if (values.once) {
      const summary = await daemon.processOnce(repoRoot)
      process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`)
      if (!summary.ok) process.exitCode = 1
      return
    }
    const loopRes = await daemon.watchLoop({ repoRoot })
    process.stdout.write(`${JSON.stringify(loopRes, null, 2)}\n`)
    if (!loopRes.ok) process.exitCode = 1
    return
  }

  if (cmd === 'once') {
    const task = values['task-json'] ? (JSON.parse(values['task-json']) as TaskPacket) : undefined
    const cycleRes = await runAutopilotCycle({
      repoRoot,
      inboxDbPath: values.db,
      ratchetStatePath: values['ratchet-state'],
      task,
      adapter: adapterRaw,
      model: values.model,
      binary: values.binary,
      verifyCommand: values['verify-cmd'],
      sandbox: !values['no-sandbox'],
      dryRun: Boolean(values['dry-run']),
      timeoutMs,
    })
    const daemon = new InboxWakeupDaemon({
      repoRoot,
      inboxDbPath: values.db,
      ratchetStatePath: values['ratchet-state'],
      adapter: adapterRaw,
      model: values.model,
      binary: values.binary,
      verifyCommand: values['verify-cmd'],
      sandbox: !values['no-sandbox'],
      timeoutMs,
    })
    const wakeup = await daemon.processOnce(repoRoot)
    process.stdout.write(`${JSON.stringify({ ok: cycleRes.ok && wakeup.ok, cycle: cycleRes, wakeup }, null, 2)}\n`)
    if (!cycleRes.ok || !wakeup.ok) process.exitCode = 1
    return
  }

  throw new Error(`Unknown autopilot subcommand: ${cmd} (expected once | daemon | status)`)
}

if (isDirectCliRun()) {
  runCli().catch(err => {
    process.stdout.write(`${JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) })}\n`)
    process.exitCode = 1
  })
}
