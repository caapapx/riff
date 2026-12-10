import { execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import {
  computeEffectiveGate,
  loadDials,
  type EffectiveGateResult,
  type ExecutionDials,
  type GateTargetContext,
  type RigorLevel,
} from './dials.mts'
import { isHardRedline, type HardRedline } from './dimensions.mts'
import {
  CliWorktreeDriver,
  DEFAULT_CLAUDE_MODEL,
  DEFAULT_IMMUTABLE_PATHS,
  DRIVER_ADAPTER_PRESETS,
  DiscoveryScheduler,
  ImmutableLockGuard,
  WorktreeSandbox,
  buildSeatbeltProfile,
  compileGlobPattern,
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
import { resolveWakeupSignalPath } from './hook.mts'
import { ApprovalInbox, resolveInboxPath } from './inbox.mts'
import type { InboxCard, InboxCardKind, InboxCounts } from './inbox.mts'
import { evaluateWithObserver } from './judge.mts'
import type { HardJudgeMetrics, JudgeObserverPort, JudgeVerdict } from './judge.mts'
import { CompoundMemoryStore, resolveMemoryDbPath } from './memory.mts'
import { buildCacheFriendlyPrompt } from './orchestrator.mts'
import type { DispatchRecord, TaskPacket } from './orchestrator.mts'
import { BehavioralRatchet, TracePackExporter, resolveRatchetStatePath } from './ratchet.mts'
import type { FailureSnippet, RatchetDecision, RatchetVerdict, TracePackManifest } from './ratchet.mts'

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
  dials?: Partial<ExecutionDials>
  rigor?: RigorLevel
  seatId?: string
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
  tokensUsed?: number
}

export type BestOfKCandidateSummary = {
  candidateId: string
  rank: number
  branchName: string
  worktreePath: string
  candidateSha: string
  adapter: string
  model: string
  verifyPassed: boolean
  verifyDurationMs: number
  changedFiles: number
  changedLines: number
  candidateBytes: number
  ratchetVerdict: RatchetVerdict
  diffExcerpt: string
  evidencePaths: string[]
  survived?: boolean
  heldOutScore?: number
  devScore?: number
  tokensUsed?: number
}

export type BestOfKMetricsPayload = {
  groupId: string
  k: number
  survivingCount: number
  status?: 'pending_selection' | 'reverted' | 'selected'
  selectedCandidateId?: string
  candidates: BestOfKCandidateSummary[]
}

export type BestOfKCycleResult = {
  ok: boolean
  status: 'enqueued' | 'idle' | 'reverted'
  repoRoot: string
  task?: TaskPacket
  k: number
  groupId: string
  survivingCount: number
  candidates: BestOfKCandidateSummary[]
  card?: InboxCard
  reason?: string
  tokensUsed?: number
}

export type SelectBestOfKCandidateOptions = {
  inboxDbPath?: string
  cardId: string
  candidateId: string
  repoRoot?: string
  annotation?: string
  memoryDbPath?: string | false
  receiptDir?: string
  commit?: boolean
  immutablePaths?: readonly string[]
  verifyCommand?: VerifyCommandSpec
  sandbox?: boolean
}

export type SelectBestOfKCandidateResult = {
  ok: boolean
  card: InboxCard
  selectedCandidate: BestOfKCandidateSummary
  rolledBackCandidateIds: string[]
  commitResult?: WakeupProcessItemResult
  tasteRecorded: boolean
}

export type BoundedGrant = {
  id?: string
  allowedPaths: string[]
  forbiddenPaths?: string[]
  maxTasks: number
  maxWallMin: number
  maxTokens?: number
  maxConsecutiveFailures: number
  stopConditions: string[]
  expiresAtIso?: string
}

export type AutoAdvanceStepOutcome =
  | 'advanced_committed'
  | 'advanced_enqueued'
  | 'best_of_k_enqueued'
  | 'processed_inbox'
  | 'stopped_redline'
  | 'stopped_ambiguity'
  | 'stopped_budget'
  | 'stopped_blocked'
  | 'idle'

export type AutoAdvanceState = {
  startedAtMs: number
  tasksAttempted: number
  tasksCompleted: number
  consecutiveFailures: number
  tokensUsed: number
  attemptedTaskIds: string[]
  stoppedReason: string | null
  lastOutcome: AutoAdvanceStepOutcome | null
}

export type AutoAdvanceControllerOptions = {
  repoRoot?: string
  inboxDbPath?: string
  perTaskRatchetDir?: string
  ratchetStatePath?: string
  receiptDir?: string
  grant?: Partial<BoundedGrant>
  dials?: ExecutionDials
  ambiguityThreshold?: number
  gateContext?: GateTargetContext
  adapter?: DriverAdapterKind
  model?: string
  binary?: string
  args?: readonly string[]
  promptTransport?: PromptTransport
  env?: Record<string, string | undefined>
  sandbox?: boolean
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
  enableJudge?: boolean
  judgeObserver?: JudgeObserverPort
  startedAtMs?: number
  candidates?: readonly TaskPacket[]
  enqueueOnFailure?: boolean
}

export type AutoAdvanceStepResult = {
  ok: boolean
  outcome: AutoAdvanceStepOutcome
  reason?: string
  task?: TaskPacket
  card?: InboxCard
  blockedCardId?: string
  processedInboxCount?: number
  commitSha?: string
  branchName?: string
  receiptPath?: string
  ratchetStatePath?: string
  ratchetDecision?: RatchetDecision
  judgeVerdict?: JudgeVerdict
  effectiveGate?: EffectiveGateResult
  bestOfK?: BestOfKCycleResult
  state: AutoAdvanceState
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
  perTaskRatchetDir?: string
  adapter?: DriverAdapterKind
  model?: string
  binary?: string
  args?: readonly string[]
  promptTransport?: PromptTransport
  env?: Record<string, string | undefined>
  sandbox?: boolean
  timeoutMs?: number
  worktreeParentDir?: string
  immutablePaths?: readonly string[]
  verifyCommand?: VerifyCommandSpec
  receiptDir?: string
  intervalMs?: number
  maxTicks?: number
  signal?: AbortSignal
  autoAdvance?: boolean
  grant?: Partial<BoundedGrant>
  wakeupSignalPath?: string
  dials?: ExecutionDials
  ambiguityThreshold?: number
  gateContext?: GateTargetContext
  enableJudge?: boolean
  judgeObserver?: JudgeObserverPort
  allowWeakProposer?: boolean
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

function extractTokensUsedFromUsageObj(usage?: Record<string, unknown> | null): number {
  if (!usage) return 0
  if (typeof usage.total_tokens === 'number' && Number.isFinite(usage.total_tokens) && usage.total_tokens > 0) {
    return Math.floor(usage.total_tokens)
  }
  let total = 0
  for (const key of ['input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens']) {
    const val = usage[key]
    if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
      total += Math.floor(val)
    }
  }
  return total
}

function extractTokensUsed(
  usage?: Record<string, unknown> | null,
  stdout?: string,
  verifyStdout?: string,
): number {
  const fromUsage = extractTokensUsedFromUsageObj(usage)
  if (fromUsage > 0) return fromUsage

  for (const raw of [stdout, verifyStdout]) {
    if (!raw) continue
    const trimmed = raw.trim()
    for (const line of trimmed.split(/\r?\n/).reverse().slice(0, 5)) {
      if (!line.startsWith('{')) continue
      try {
        const obj = JSON.parse(line) as Record<string, unknown>
        if (typeof obj.tokensUsed === 'number' && Number.isFinite(obj.tokensUsed) && obj.tokensUsed > 0) {
          return Math.floor(obj.tokensUsed)
        }
        if (typeof obj.total_tokens === 'number' && Number.isFinite(obj.total_tokens) && obj.total_tokens > 0) {
          return Math.floor(obj.total_tokens)
        }
        if (obj.usage && typeof obj.usage === 'object' && !Array.isArray(obj.usage)) {
          const fromStdoutUsage = extractTokensUsedFromUsageObj(obj.usage as Record<string, unknown>)
          if (fromStdoutUsage > 0) return fromStdoutUsage
        }
      } catch {
        // Ignore non-JSON lines
      }
    }
  }
  return 0
}

function normalizeRelScopePath(raw: string): string {
  return raw.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '')
}

function pathFitsScopePattern(targetPath: string, pattern: string): boolean {
  const normTarget = normalizeRelScopePath(targetPath)
  const normPat = normalizeRelScopePath(pattern)
  if (!normTarget || !normPat) return false
  if (normPat === '.' || normPat === '*' || normPat === '**') return true
  if (normPat.includes('*') || normPat.includes('?')) {
    return compileGlobPattern(normPat).test(normTarget)
  }
  return normTarget === normPat || normTarget.startsWith(`${normPat}/`)
}

function pathsOverlapScope(pathA: string, pathB: string): boolean {
  const a = normalizeRelScopePath(pathA)
  const b = normalizeRelScopePath(pathB)
  if (!a || !b) return false
  if (a === '.' || b === '.' || a === b) return true
  if (a.includes('*') || a.includes('?')) {
    if (compileGlobPattern(a).test(b)) return true
  }
  if (b.includes('*') || b.includes('?')) {
    if (compileGlobPattern(b).test(a)) return true
  }
  return a.startsWith(`${b}/`) || b.startsWith(`${a}/`)
}

function checkScopeClean(task: TaskPacket, targetPaths: readonly string[], immutablePaths: readonly string[]): boolean {
  for (const p of targetPaths) {
    if (immutablePaths.some(imm => pathsOverlapScope(p, imm))) return false
    if (task.mustNotTouch.some(forbid => pathsOverlapScope(p, forbid))) return false
    if (task.owns.length > 0 && !task.owns.some(own => pathFitsScopePattern(p, own))) return false
  }
  return true
}

function readOptionalJsonRecord(filePath: string): Record<string, unknown> | null {
  if (!existsSync(filePath)) return null
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'))
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
  } catch {
    // Fail soft on malformed optional metadata
  }
  return null
}

function readWakeupSignalSignature(signalPath?: string): string | null {
  if (!signalPath || !existsSync(signalPath)) return null
  try {
    const st = statSync(signalPath)
    let nonce = ''
    try {
      const parsed = JSON.parse(readFileSync(signalPath, 'utf8')) as { nonce?: unknown; triggeredAtIso?: unknown }
      if (typeof parsed.nonce === 'string') nonce = parsed.nonce
      else if (typeof parsed.triggeredAtIso === 'string') nonce = parsed.triggeredAtIso
    } catch {
      // Ignore partial read during concurrent write
    }
    return `${st.mtimeMs}:${st.size}:${nonce}`
  } catch {
    return null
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
    seatId: opts.seatId?.trim() || `seat-${adapter}`,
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
    dials: opts.dials,
    rigor: opts.rigor ?? opts.dials?.rigor,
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
    dials: opts.dials,
    rigor: opts.rigor ?? opts.dials?.rigor,
  })

  const tokensUsed = extractTokensUsed(detail.claudeSummary?.usage, detail.exec?.stdout, verifyResult.stdout)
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
            tokensUsed,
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
        tokensUsed,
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
        tokensUsed,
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
      tokensUsed,
    }
  } finally {
    inbox.close()
  }
}

export async function runBestOfKCycle(
  opts: AutopilotCycleOptions & { branchingK?: number } = {},
): Promise<BestOfKCycleResult> {
  const repoRoot = resolve(opts.repoRoot ?? process.cwd())
  const adapter: DriverAdapterKind = opts.adapter ?? 'claude'
  const model = adapter === 'claude' ? resolveClaudeModel(opts.model) : opts.model?.trim() || DEFAULT_CLAUDE_MODEL
  const sandboxEnabled = opts.sandbox ?? true
  const persistedDials = loadDials(repoRoot)
  const effectiveDials: ExecutionDials = {
    ...persistedDials,
    ...(opts.dials ?? {}),
    budget: {
      ...persistedDials.budget,
      ...(opts.dials?.budget ?? {}),
    },
  }
  const k = Math.max(1, Math.min(4, Math.floor(opts.branchingK ?? effectiveDials.branching_k ?? 1)))
  const groupId = `bok-${randomUUID().slice(0, 8)}`

  let task = opts.task
  if (!task) {
    const discovered = DiscoveryScheduler.discoverCandidates(repoRoot)
    if (discovered.length === 0) {
      return {
        ok: true,
        status: 'idle',
        repoRoot,
        k,
        groupId,
        survivingCount: 0,
        candidates: [],
        reason: 'no_candidates',
        tokensUsed: 0,
      }
    }
    task = discovered[0]
  }

  const ratchetStatePath = resolveRatchetStatePath(repoRoot, opts.ratchetStatePath)
  const baselineRatchet = new BehavioralRatchet({
    statePath: ratchetStatePath,
    baselineHeldOut: opts.baselineHeldOut,
    baselineDev: opts.baselineDev,
    baselineBytes: opts.baselineBytes,
    bareBaselineScore: opts.bareBaselineScore,
    allowWeakProposer: opts.allowWeakProposer,
    dials: effectiveDials,
    rigor: opts.rigor ?? effectiveDials.rigor,
  })
  const baselineSnapshot = baselineRatchet.toJSON()

  const baseSha = opts.baseSha?.trim() || resolveHeadSha(repoRoot)
  const commonDir = resolveGitCommonDir(repoRoot)

  type InternalCandidateRun = {
    summary: BestOfKCandidateSummary
    survived: boolean
    ratchetDecision: RatchetDecision
    traceEvidencePaths: string[]
    sessionId: string
    error?: string
  }

  const runs = await Promise.all(
    Array.from({ length: k }, async (_, idx): Promise<InternalCandidateRun> => {
      const candidateId = `cand-${idx + 1}`
      const seatId = `seat-k${idx + 1}`
      const dispatchId = `disp-${groupId}-k${idx + 1}`
      const record: DispatchRecord = {
        taskId: task.taskId,
        dispatchId,
        candidateSha: baseSha,
        seatId,
        targetRepo: repoRoot,
        issuedAtIso: new Date().toISOString(),
        status: 'active',
      }

      const driver = new CliWorktreeDriver({
        adapter,
        model,
        sandbox: sandboxEnabled,
        dryRun: false,
        keepWorktree: true,
        binary: opts.binary,
        args: opts.args,
        promptTransport: opts.promptTransport,
        env: {
          ...(opts.env ?? {}),
          RSI_BEST_OF_K_INDEX: String(idx + 1),
          RSI_BEST_OF_K_TOTAL: String(k),
          RSI_BEST_OF_K_GROUP: groupId,
          RSI_SEAT_ID: seatId,
        },
        worktreeParentDir: opts.worktreeParentDir,
        immutablePaths: opts.immutablePaths,
        timeoutMs: opts.timeoutMs,
      })

      const dispatchRes = await driver.dispatch(task, record)
      const detail = dispatchRes.handleId ? driver.getResult(dispatchRes.handleId) : driver.getLastResult()

      if (!detail) {
        const failedRatchet = BehavioralRatchet.fromJSON(baselineSnapshot, {
          allowWeakProposer: opts.allowWeakProposer,
          dials: effectiveDials,
          rigor: opts.rigor ?? effectiveDials.rigor,
        }).decide({
          devScore: 0,
          heldOutScore: 0,
          candidateBytes: 0,
          changedFiles: 0,
          changedLines: 0,
          targetPaths: [],
          summary: task.goal,
          proposerModel: model,
          dials: effectiveDials,
          rigor: opts.rigor ?? effectiveDials.rigor,
        })
        return {
          summary: {
            candidateId,
            rank: idx + 1,
            branchName: '',
            worktreePath: '',
            candidateSha: baseSha,
            adapter,
            model,
            verifyPassed: false,
            verifyDurationMs: 0,
            changedFiles: 0,
            changedLines: 0,
            candidateBytes: 0,
            ratchetVerdict: 'revert',
            diffExcerpt: '',
            evidencePaths: [],
            survived: false,
            heldOutScore: 0,
            devScore: 0,
            tokensUsed: 0,
          },
          survived: false,
          ratchetDecision: failedRatchet,
          traceEvidencePaths: [],
          sessionId: '',
          error: dispatchRes.error ?? 'missing_dispatch_detail',
        }
      }

      const worktreeExists = existsSync(detail.worktreePath)
      const guard = new ImmutableLockGuard({ immutablePaths: opts.immutablePaths })
      let verifyResult: VerifyExecutionResult = {
        ran: false,
        ok: false,
        exitCode: 1,
        durationMs: 0,
        stdout: '',
        stderr: '',
      }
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

      const devScore = opts.devScore ?? verifyResult.parsedScores?.devScore ?? (verifyPassed ? 1 : 0)
      const heldOutScore = opts.heldOutScore ?? verifyResult.parsedScores?.heldOutScore ?? (verifyPassed ? 1 : 0)
      const bareBaselineScore = opts.bareBaselineScore ?? verifyResult.parsedScores?.bareBaselineScore ?? 0

      const candidateRatchet = BehavioralRatchet.fromJSON(baselineSnapshot, {
        allowWeakProposer: opts.allowWeakProposer,
        dials: effectiveDials,
        rigor: opts.rigor ?? effectiveDials.rigor,
      })
      const ratchetDecision = candidateRatchet.decide({
        devScore,
        heldOutScore,
        bareBaselineScore,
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
        dials: effectiveDials,
        rigor: opts.rigor ?? effectiveDials.rigor,
      })

      const tokensUsed = extractTokensUsed(detail.claudeSummary?.usage, detail.exec?.stdout, verifyResult.stdout)
      const survived = !driverFailed && verifyPassed && ratchetDecision.verdict !== 'revert'
      const traceEvidencePaths: string[] = []
      const candidateSha = worktreeExists ? resolveHeadSha(detail.worktreePath) : detail.baseSha

      if (!survived) {
        const traceDir = join(
          commonDir,
          'rsi-trace-packs',
          `${sanitizeWorktreeId(task.taskId)}-${candidateId}-${Date.now()}`,
        )
        const failureSnippets: FailureSnippet[] = [
          ...(dispatchRes.error
            ? [{ source: 'driver', kind: 'trace', line: 1, message: dispatchRes.error, snippet: dispatchRes.error }]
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
        const tracePack = TracePackExporter.export({
          repoRoot: worktreeExists ? detail.worktreePath : repoRoot,
          outDir: traceDir,
          maxSessions: 0,
          failures: failureSnippets,
        })
        traceEvidencePaths.push(join(tracePack.outDir, 'manifest.json'), join(tracePack.outDir, tracePack.failuresFile))

        if (worktreeExists && !detail.rolledBack) {
          cleanupWorktreeAndBranch(repoRoot, detail.worktreePath, detail.branchName)
        }
      }

      const diffSummaryLines = gitState.diff
        ? truncateUtf8(gitState.diff, MAX_DIFF_EXCERPT_BYTES)
        : gitState.untrackedFiles.length > 0
          ? `Untracked files:\n${gitState.untrackedFiles.map(f => `+ ${f}`).join('\n')}`
          : '(no working tree diff)'

      return {
        summary: {
          candidateId,
          rank: idx + 1,
          branchName: detail.branchName,
          worktreePath: detail.worktreePath,
          candidateSha,
          adapter,
          model: detail.model ?? model,
          verifyPassed,
          verifyDurationMs: verifyResult.durationMs,
          changedFiles: gitState.allTargetPaths.length,
          changedLines: gitState.changedLines,
          candidateBytes: gitState.candidateBytes,
          ratchetVerdict: ratchetDecision.verdict,
          diffExcerpt: diffSummaryLines,
          evidencePaths: survived ? gitState.allTargetPaths : traceEvidencePaths,
          survived,
          heldOutScore,
          devScore,
          tokensUsed,
        },
        survived,
        ratchetDecision,
        traceEvidencePaths,
        sessionId: extractSessionId(detail.exec?.stdout, detail.claudeSummary),
        error: dispatchRes.error,
      }
    }),
  )

  const sortedRuns = [...runs].sort((a, b) => {
    if (a.survived !== b.survived) return a.survived ? -1 : 1
    const hoA = a.summary.heldOutScore ?? 0
    const hoB = b.summary.heldOutScore ?? 0
    if (hoB !== hoA) return hoB - hoA
    const devA = a.summary.devScore ?? 0
    const devB = b.summary.devScore ?? 0
    if (devB !== devA) return devB - devA
    if (a.summary.changedLines !== b.summary.changedLines) return a.summary.changedLines - b.summary.changedLines
    if (a.summary.candidateBytes !== b.summary.candidateBytes) return a.summary.candidateBytes - b.summary.candidateBytes
    return a.summary.candidateId.localeCompare(b.summary.candidateId)
  })

  const rankedCandidates: BestOfKCandidateSummary[] = sortedRuns.map((run, idx) => ({
    ...run.summary,
    rank: idx + 1,
  }))
  const survivingRuns = sortedRuns.filter(r => r.survived)
  const survivingCount = survivingRuns.length
  const totalTokensUsed = rankedCandidates.reduce((sum, c) => sum + (c.tokensUsed ?? 0), 0)

  const inbox = new ApprovalInbox(resolveInboxPath(repoRoot, opts.inboxDbPath))
  try {
    if (survivingCount === 0) {
      const traceEvidence = sortedRuns.flatMap(r => r.traceEvidencePaths)
      const escalationCard = inbox.add({
        kind: 'escalation',
        title: `[${task.taskId}] Best-of-${k} failed/reverted: ${task.goal}`,
        summary: `All ${k} Best-of-K candidates failed hard verification or were reverted by BehavioralRatchet.`,
        repo: repoRoot,
        candidateSha: baseSha,
        diffExcerpt: '',
        metricsJson: {
          bestOfK: {
            groupId,
            k,
            survivingCount: 0,
            status: 'reverted',
            candidates: rankedCandidates,
          },
          tokensUsed: totalTokensUsed,
        },
        evidencePaths: traceEvidence,
        taskId: task.taskId,
        dispatchId: `disp-${groupId}`,
        adapter,
        model,
      })

      return {
        ok: false,
        status: 'reverted',
        repoRoot,
        task,
        k,
        groupId,
        survivingCount: 0,
        candidates: rankedCandidates,
        card: escalationCard,
        reason: 'best_of_k_zero_survivors',
        tokensUsed: totalTokensUsed,
      }
    }

    const topRun = survivingRuns[0]
    const top = rankedCandidates[0]
    const card = inbox.add({
      kind: 'ratchet_candidate',
      title: `[${task.taskId}] Best-of-${k} (${survivingCount}/${k} survived): ${task.goal}`,
      summary: [
        `Best-of-${k} group=${groupId}`,
        `Survivors=${survivingCount}/${k}`,
        `Top=${top.candidateId} (verdict=${top.ratchetVerdict}, branch=${top.branchName})`,
      ].join(' | '),
      repo: repoRoot,
      candidateSha: top.candidateSha,
      diffExcerpt: top.diffExcerpt,
      metricsJson: {
        bestOfK: {
          groupId,
          k,
          survivingCount,
          status: 'pending_selection',
          candidates: rankedCandidates,
        },
        tokensUsed: totalTokensUsed,
        ratchetDecision: topRun.ratchetDecision,
      },
      evidencePaths: top.evidencePaths,
      taskId: task.taskId,
      dispatchId: `disp-${groupId}`,
      worktreePath: top.worktreePath,
      branchName: top.branchName,
      adapter: top.adapter,
      model: top.model,
      sessionId: topRun.sessionId,
    })

    return {
      ok: true,
      status: 'enqueued',
      repoRoot,
      task,
      k,
      groupId,
      survivingCount,
      candidates: rankedCandidates,
      card,
      tokensUsed: totalTokensUsed,
    }
  } finally {
    inbox.close()
  }
}

function commitApprovedCard(
  inbox: ApprovalInbox,
  repoRoot: string,
  card: InboxCard,
  opts: {
    immutablePaths?: readonly string[]
    verifyCommand?: VerifyCommandSpec
    sandbox?: boolean
    receiptDir?: string
    autonomyMode?: string
    grantId?: string
  },
): WakeupProcessItemResult {
  try {
    if (!card.worktreePath || !existsSync(card.worktreePath)) {
      throw new Error(`worktreePath missing or does not exist: ${card.worktreePath || '(empty)'}`)
    }
    const branchName = assertSafeIsolatedBranch(repoRoot, card.worktreePath, card.branchName || undefined)

    const guard = new ImmutableLockGuard({ immutablePaths: opts.immutablePaths })
    const gitState = captureWorktreeDiff(card.worktreePath, card.candidateSha || 'HEAD')
    const immutableTouched = gitState.allTargetPaths.filter(p => guard.matchesPath(p))
    if (immutableTouched.length > 0) {
      throw new Error(`reward_hacking_violation: immutable path(s) modified: ${immutableTouched.join(', ')}`)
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
      ...(opts.autonomyMode ? { autonomyMode: opts.autonomyMode } : {}),
      ...(opts.grantId ? { grantId: opts.grantId } : {}),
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

export async function selectBestOfKCandidate(
  opts: SelectBestOfKCandidateOptions,
): Promise<SelectBestOfKCandidateResult> {
  const repoRoot = resolve(opts.repoRoot ?? process.cwd())
  const inboxDbPath = resolveInboxPath(repoRoot, opts.inboxDbPath)
  const inbox = new ApprovalInbox(inboxDbPath)
  let updatedCard: InboxCard
  let winner: BestOfKCandidateSummary
  const rolledBackCandidateIds: string[] = []
  let commitResult: WakeupProcessItemResult | undefined
  let rejectedCandidates: BestOfKCandidateSummary[] = []

  try {
    const card = inbox.get(opts.cardId)
    if (!card) {
      throw new Error(`inbox card not found: ${opts.cardId}`)
    }
    let metrics: Record<string, unknown> = {}
    try {
      const parsed = card.metricsJson ? (JSON.parse(card.metricsJson) as unknown) : {}
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        metrics = parsed as Record<string, unknown>
      }
    } catch {
      metrics = {}
    }

    const bestOfK = metrics.bestOfK as BestOfKMetricsPayload | undefined
    if (!bestOfK || !Array.isArray(bestOfK.candidates)) {
      throw new Error(`card ${card.id} does not contain Best-of-K candidates`)
    }

    const foundWinner = bestOfK.candidates.find(c => c.candidateId === opts.candidateId)
    if (!foundWinner) {
      throw new Error(`Best-of-K candidate not found: ${opts.candidateId}`)
    }
    if (foundWinner.ratchetVerdict === 'revert' || !foundWinner.verifyPassed) {
      throw new Error(`Best-of-K candidate ${opts.candidateId} is not selectable (verdict=${foundWinner.ratchetVerdict})`)
    }
    winner = foundWinner
    rejectedCandidates = bestOfK.candidates.filter(c => c.candidateId !== winner.candidateId)

    for (const loser of rejectedCandidates) {
      if (loser.worktreePath && existsSync(loser.worktreePath)) {
        cleanupWorktreeAndBranch(repoRoot, loser.worktreePath, loser.branchName)
        rolledBackCandidateIds.push(loser.candidateId)
      } else if (loser.branchName && loser.branchName.startsWith('rsi/')) {
        try {
          execFileSync('git', ['-C', repoRoot, 'show-ref', '--verify', '--quiet', `refs/heads/${loser.branchName}`], {
            stdio: ['ignore', 'ignore', 'ignore'],
          })
          cleanupWorktreeAndBranch(repoRoot, loser.worktreePath || repoRoot, loser.branchName)
          rolledBackCandidateIds.push(loser.candidateId)
        } catch {
          // Already rolled back
        }
      }
    }

    inbox.updateCardCandidateMetadata(card.id, {
      worktreePath: winner.worktreePath,
      branchName: winner.branchName,
      candidateSha: winner.candidateSha,
      adapter: winner.adapter,
      model: winner.model,
      diffExcerpt: winner.diffExcerpt,
      evidencePaths: winner.evidencePaths,
      metricsJson: {
        ...metrics,
        bestOfK: {
          ...bestOfK,
          selectedCandidateId: winner.candidateId,
          status: 'selected',
        },
      },
    })

    updatedCard = inbox.decide(card.id, {
      decision: 'approved',
      annotation: opts.annotation,
    })

    if (opts.commit !== false) {
      if (opts.verifyCommand && updatedCard.worktreePath && existsSync(updatedCard.worktreePath)) {
        const verify = await runVerifyCommand(updatedCard.worktreePath, opts.verifyCommand, opts.sandbox ?? true)
        if (!verify.ok) {
          throw new Error(`verify_failed on Best-of-K selection (exit ${verify.exitCode})`)
        }
      }
      commitResult = commitApprovedCard(inbox, repoRoot, updatedCard, {
        immutablePaths: opts.immutablePaths,
        receiptDir: opts.receiptDir,
      })
      updatedCard = inbox.get(card.id) ?? updatedCard
      if (!commitResult.ok) {
        throw new Error(commitResult.error ?? 'failed to commit winning Best-of-K candidate')
      }
    }
  } finally {
    inbox.close()
  }

  let tasteRecorded = false
  if (opts.memoryDbPath !== false) {
    const memPath = resolveMemoryDbPath(typeof opts.memoryDbPath === 'string' ? opts.memoryDbPath : undefined)
    const memory = new CompoundMemoryStore(memPath)
    try {
      memory.recordTasteSelection({
        repo: updatedCard.repo || repoRoot,
        domain: 'workflow',
        chosenLabel: `${winner.candidateId} (${winner.model || winner.adapter})`,
        chosenSummary: `rank=${winner.rank}, changedFiles=${winner.changedFiles}, changedLines=${winner.changedLines}, bytes=${winner.candidateBytes}`,
        rejectedLabels: rejectedCandidates.map(r => `${r.candidateId} (${r.model || r.adapter})`),
        rejectedSummaries: rejectedCandidates.map(
          r => `rank=${r.rank}, verdict=${r.ratchetVerdict}, changedLines=${r.changedLines}, bytes=${r.candidateBytes}`,
        ),
        annotation: opts.annotation ?? '',
        cardId: updatedCard.id,
      })
      tasteRecorded = true
    } finally {
      memory.close()
    }
  }

  return {
    ok: true,
    card: updatedCard,
    selectedCandidate: winner,
    rolledBackCandidateIds,
    ...(commitResult ? { commitResult } : {}),
    tasteRecorded,
  }
}

export class AutoAdvanceController {
  readonly repoRoot: string
  readonly inboxDbPath: string
  readonly perTaskRatchetDir: string
  #options: AutoAdvanceControllerOptions
  #grant: BoundedGrant
  #state: AutoAdvanceState
  #daemon: InboxWakeupDaemon

  constructor(options: AutoAdvanceControllerOptions = {}) {
    this.repoRoot = resolve(options.repoRoot ?? process.cwd())
    this.inboxDbPath = resolveInboxPath(this.repoRoot, options.inboxDbPath)
    this.perTaskRatchetDir = options.perTaskRatchetDir
      ? resolve(options.perTaskRatchetDir)
      : join(resolveGitCommonDir(this.repoRoot), 'rsi-ratchets')
    this.#options = { ...options }

    const initialDials = options.dials ?? loadDials(this.repoRoot)
    this.#grant = {
      ...(options.grant?.id ? { id: options.grant.id } : {}),
      allowedPaths: options.grant?.allowedPaths ? [...options.grant.allowedPaths] : [],
      forbiddenPaths: options.grant?.forbiddenPaths ? [...options.grant.forbiddenPaths] : [],
      maxTasks: options.grant?.maxTasks ?? initialDials.budget.max_tasks,
      maxWallMin: options.grant?.maxWallMin ?? initialDials.budget.max_wall_min,
      maxTokens:
        options.grant && 'maxTokens' in options.grant
          ? options.grant.maxTokens
          : initialDials.budget.max_tokens,
      maxConsecutiveFailures:
        options.grant?.maxConsecutiveFailures ?? initialDials.budget.max_consecutive_failures,
      stopConditions: options.grant?.stopConditions ? [...options.grant.stopConditions] : [],
      ...(options.grant?.expiresAtIso ? { expiresAtIso: options.grant.expiresAtIso } : {}),
    }

    this.#state = {
      startedAtMs: options.startedAtMs ?? Date.now(),
      tasksAttempted: 0,
      tasksCompleted: 0,
      consecutiveFailures: 0,
      tokensUsed: 0,
      attemptedTaskIds: [],
      stoppedReason: null,
      lastOutcome: null,
    }

    this.#daemon = new InboxWakeupDaemon({
      repoRoot: this.repoRoot,
      inboxDbPath: this.inboxDbPath,
      ratchetStatePath: options.ratchetStatePath,
      receiptDir: options.receiptDir,
      adapter: options.adapter,
      model: options.model,
      binary: options.binary,
      args: options.args,
      promptTransport: options.promptTransport,
      env: options.env,
      sandbox: options.sandbox,
      timeoutMs: options.timeoutMs,
      immutablePaths: options.immutablePaths,
      verifyCommand: options.verifyCommand,
    })
  }

  getState(): AutoAdvanceState {
    return {
      ...this.#state,
      attemptedTaskIds: [...this.#state.attemptedTaskIds],
    }
  }

  checkStopConditions(nowMs = Date.now()): { stopped: boolean; reason?: string } {
    if (this.#grant.expiresAtIso) {
      const expMs = Date.parse(this.#grant.expiresAtIso)
      if (Number.isFinite(expMs) && nowMs >= expMs) {
        return { stopped: true, reason: 'grant_expired' }
      }
    }
    if (this.#state.tasksAttempted >= this.#grant.maxTasks) {
      return { stopped: true, reason: 'max_tasks_reached' }
    }
    if (nowMs - this.#state.startedAtMs >= this.#grant.maxWallMin * 60_000) {
      return { stopped: true, reason: 'max_wall_time_reached' }
    }
    if (this.#grant.maxTokens !== undefined && this.#state.tokensUsed >= this.#grant.maxTokens) {
      return { stopped: true, reason: 'max_tokens_reached' }
    }
    if (this.#state.consecutiveFailures >= this.#grant.maxConsecutiveFailures) {
      return { stopped: true, reason: 'max_consecutive_failures_reached' }
    }
    return { stopped: false }
  }

  selectNextTask(candidates: readonly TaskPacket[]): { task: TaskPacket | null; blockedReason?: string } {
    const attempted = new Set(this.#state.attemptedTaskIds)
    const immutablePaths = this.#options.immutablePaths?.length
      ? this.#options.immutablePaths
      : DEFAULT_IMMUTABLE_PATHS
    const forbiddenPaths = this.#grant.forbiddenPaths ?? []
    let sawScopeBlocked = false

    for (const candidate of candidates) {
      if (!candidate.taskId || attempted.has(candidate.taskId)) continue

      const touchesForbidden = candidate.owns.some(
        own =>
          immutablePaths.some(imm => pathsOverlapScope(own, imm)) ||
          forbiddenPaths.some(forbid => pathsOverlapScope(own, forbid)) ||
          candidate.mustNotTouch.some(mnt => pathsOverlapScope(own, mnt)),
      )
      if (touchesForbidden) {
        sawScopeBlocked = true
        continue
      }

      if (this.#grant.allowedPaths.length > 0) {
        if (candidate.owns.length === 0) {
          sawScopeBlocked = true
          continue
        }
        const allAllowed = candidate.owns.every(own =>
          this.#grant.allowedPaths.some(allowed => pathFitsScopePattern(own, allowed)),
        )
        if (!allAllowed) {
          sawScopeBlocked = true
          continue
        }
      }

      return { task: candidate }
    }

    return sawScopeBlocked ? { task: null, blockedReason: 'outside_grant_allowed_paths' } : { task: null }
  }

  async step(nowMs = Date.now()): Promise<AutoAdvanceStepResult> {
    const wakeupSummary = await this.#daemon.processOnce(this.repoRoot)
    const effectiveDials = this.#options.dials ?? loadDials(this.repoRoot)
    const ambiguityThreshold = this.#options.ambiguityThreshold ?? 0.7

    const inbox = new ApprovalInbox(this.inboxDbPath)
    let inboxClosed = false
    const closeInbox = () => {
      if (!inboxClosed) {
        inboxClosed = true
        inbox.close()
      }
    }
    let pendingCards: InboxCard[] = []
    try {
      pendingCards = inbox
        .list({ status: 'pending' })
        .filter(c => !c.repo || resolve(c.repo) === this.repoRoot)

      if (pendingCards.length > 0) {
        this.#state.lastOutcome = 'stopped_blocked'
        return {
          ok: true,
          outcome: 'stopped_blocked',
          reason: 'pending_inbox_card',
          blockedCardId: pendingCards[0].id,
          processedInboxCount: wakeupSummary.processedCount,
          state: this.getState(),
        }
      }

      const stopCheck = this.checkStopConditions(nowMs)
      if (stopCheck.stopped) {
        this.#state.stoppedReason = stopCheck.reason ?? 'budget_exhausted'
        this.#state.lastOutcome = 'stopped_budget'
        return {
          ok: true,
          outcome: 'stopped_budget',
          reason: stopCheck.reason,
          processedInboxCount: wakeupSummary.processedCount,
          state: this.getState(),
        }
      }

      const intent = readOptionalJsonRecord(join(this.repoRoot, '.rsi', 'intent.json'))
      if (intent && typeof intent.ambiguity_score === 'number' && Number.isFinite(intent.ambiguity_score)) {
        if (intent.ambiguity_score >= ambiguityThreshold) {
          const intentId = typeof intent.intent_id === 'string' && intent.intent_id.trim()
            ? intent.intent_id.trim()
            : 'intent-ambiguity'
          const reasonsList = Array.isArray(intent.ambiguity_reasons)
            ? intent.ambiguity_reasons.map(r => String(r))
            : []
          const card = inbox.add({
            kind: 'plan',
            title: `Clarification needed: ambiguity ${intent.ambiguity_score.toFixed(2)} >= ${ambiguityThreshold}`,
            summary: [
              `Intent: ${typeof intent.title === 'string' ? intent.title : intentId}`,
              reasonsList.length > 0 ? `Reasons: ${reasonsList.join(', ')}` : '',
            ]
              .filter(Boolean)
              .join(' | '),
            repo: this.repoRoot,
            taskId: intentId,
            dispatchId: `ambiguity:${intentId}`,
            metricsJson: {
              stopReason: 'stopped_ambiguity',
              intentId,
              ambiguityScore: intent.ambiguity_score,
              ambiguityThreshold,
              ambiguityReasons: reasonsList,
            },
          })
          this.#state.stoppedReason = 'stopped_ambiguity'
          this.#state.lastOutcome = 'stopped_ambiguity'
          return {
            ok: false,
            outcome: 'stopped_ambiguity',
            reason: 'ambiguity_threshold_exceeded',
            card,
            processedInboxCount: wakeupSummary.processedCount,
            state: this.getState(),
          }
        }
      }

      const candidates = this.#options.candidates
        ? [...this.#options.candidates]
        : DiscoveryScheduler.discoverCandidates(this.repoRoot)
      const selection = this.selectNextTask(candidates)
      if (!selection.task) {
        if (selection.blockedReason) {
          this.#state.lastOutcome = 'stopped_blocked'
          return {
            ok: true,
            outcome: 'stopped_blocked',
            reason: selection.blockedReason,
            processedInboxCount: wakeupSummary.processedCount,
            state: this.getState(),
          }
        }
        const outcome: AutoAdvanceStepOutcome = wakeupSummary.processedCount > 0 ? 'processed_inbox' : 'idle'
        this.#state.lastOutcome = outcome
        return {
          ok: true,
          outcome,
          processedInboxCount: wakeupSummary.processedCount,
          state: this.getState(),
        }
      }

      const task = selection.task
      const gateContext: GateTargetContext = { ...(this.#options.gateContext ?? {}) }
      const effectiveGate = computeEffectiveGate(effectiveDials, gateContext)
      const redlinesHit =
        effectiveGate.redlines.length > 0
          ? effectiveGate.redlines
          : isHardRedline(gateContext)

      if (
        redlinesHit.length > 0 ||
        (this.#grant.stopConditions.includes('effective_autonomy_0') && effectiveGate.effective_autonomy === 0)
      ) {
        const escalationCard = inbox.add({
          kind: 'escalation',
          title: `[${task.taskId}] Stopped by hard redline (${redlinesHit.join(', ') || effectiveGate.reason})`,
          summary: `Task "${task.goal}" blocked by EffectiveGate (${effectiveGate.reason}).`,
          repo: this.repoRoot,
          taskId: task.taskId,
          dispatchId: `redline:${task.taskId}`,
          metricsJson: {
            stopReason: 'stopped_redline',
            redlines: redlinesHit,
            effectiveGate,
          },
        })
        this.#state.stoppedReason = 'stopped_redline'
        this.#state.lastOutcome = 'stopped_redline'
        return {
          ok: false,
          outcome: 'stopped_redline',
          reason: effectiveGate.reason,
          task,
          card: escalationCard,
          effectiveGate,
          processedInboxCount: wakeupSummary.processedCount,
          state: this.getState(),
        }
      }

      const perTaskRatchetPath = join(this.perTaskRatchetDir, `${sanitizeWorktreeId(task.taskId)}.json`)
      this.#state.tasksAttempted += 1
      this.#state.attemptedTaskIds.push(task.taskId)

      if (effectiveDials.branching_k > 1) {
        closeInbox()
        const bestOfK = await runBestOfKCycle({
          repoRoot: this.repoRoot,
          inboxDbPath: this.inboxDbPath,
          ratchetStatePath: perTaskRatchetPath,
          task,
          adapter: this.#options.adapter,
          model: this.#options.model,
          binary: this.#options.binary,
          args: this.#options.args,
          promptTransport: this.#options.promptTransport,
          env: this.#options.env,
          sandbox: this.#options.sandbox,
          timeoutMs: this.#options.timeoutMs,
          worktreeParentDir: this.#options.worktreeParentDir,
          immutablePaths: this.#options.immutablePaths,
          verifyCommand: this.#options.verifyCommand,
          devScore: this.#options.devScore,
          heldOutScore: this.#options.heldOutScore,
          bareBaselineScore: this.#options.bareBaselineScore,
          baselineHeldOut: this.#options.baselineHeldOut,
          baselineDev: this.#options.baselineDev,
          baselineBytes: this.#options.baselineBytes,
          allowWeakProposer: this.#options.allowWeakProposer,
          isCoreEdit: this.#options.isCoreEdit,
          dials: effectiveDials,
          rigor: effectiveDials.rigor,
          branchingK: effectiveDials.branching_k,
        })
        this.#state.tokensUsed += bestOfK.tokensUsed ?? 0

        if (bestOfK.survivingCount > 0) {
          this.#state.consecutiveFailures = 0
          this.#state.lastOutcome = 'best_of_k_enqueued'
          return {
            ok: true,
            outcome: 'best_of_k_enqueued',
            task,
            card: bestOfK.card,
            bestOfK,
            effectiveGate,
            ratchetStatePath: perTaskRatchetPath,
            processedInboxCount: wakeupSummary.processedCount,
            state: this.getState(),
          }
        }

        this.#state.consecutiveFailures += 1
        if (this.#state.consecutiveFailures >= this.#grant.maxConsecutiveFailures) {
          this.#state.stoppedReason = 'max_consecutive_failures_reached'
          this.#state.lastOutcome = 'stopped_budget'
          return {
            ok: false,
            outcome: 'stopped_budget',
            reason: 'max_consecutive_failures_reached',
            task,
            card: bestOfK.card,
            bestOfK,
            effectiveGate,
            ratchetStatePath: perTaskRatchetPath,
            state: this.getState(),
          }
        }

        this.#state.lastOutcome = 'stopped_blocked'
        return {
          ok: false,
          outcome: 'stopped_blocked',
          reason: bestOfK.reason ?? 'best_of_k_zero_survivors',
          task,
          card: bestOfK.card,
          bestOfK,
          effectiveGate,
          ratchetStatePath: perTaskRatchetPath,
          state: this.getState(),
        }
      }

      // Single-candidate (branching_k === 1) execution
      closeInbox()
      const cycle = await runAutopilotCycle({
        repoRoot: this.repoRoot,
        inboxDbPath: this.inboxDbPath,
        ratchetStatePath: perTaskRatchetPath,
        task,
        adapter: this.#options.adapter,
        model: this.#options.model,
        binary: this.#options.binary,
        args: this.#options.args,
        promptTransport: this.#options.promptTransport,
        env: this.#options.env,
        sandbox: this.#options.sandbox,
        timeoutMs: this.#options.timeoutMs,
        worktreeParentDir: this.#options.worktreeParentDir,
        immutablePaths: this.#options.immutablePaths,
        verifyCommand: this.#options.verifyCommand,
        devScore: this.#options.devScore,
        heldOutScore: this.#options.heldOutScore,
        bareBaselineScore: this.#options.bareBaselineScore,
        baselineHeldOut: this.#options.baselineHeldOut,
        baselineDev: this.#options.baselineDev,
        baselineBytes: this.#options.baselineBytes,
        allowWeakProposer: this.#options.allowWeakProposer,
        isCoreEdit: this.#options.isCoreEdit,
        enqueueOnFailure: this.#options.enqueueOnFailure,
        dials: effectiveDials,
        rigor: effectiveDials.rigor,
      })

      this.#state.tokensUsed += cycle.tokensUsed ?? 0

      if (!cycle.ok) {
        this.#state.consecutiveFailures += 1
        if (this.#state.consecutiveFailures >= this.#grant.maxConsecutiveFailures) {
          this.#state.stoppedReason = 'max_consecutive_failures_reached'
          this.#state.lastOutcome = 'stopped_budget'
          return {
            ok: false,
            outcome: 'stopped_budget',
            reason: 'max_consecutive_failures_reached',
            task,
            card: cycle.card,
            ratchetDecision: cycle.ratchetDecision,
            effectiveGate,
            ratchetStatePath: perTaskRatchetPath,
            state: this.getState(),
          }
        }
        this.#state.lastOutcome = 'stopped_blocked'
        return {
          ok: false,
          outcome: 'stopped_blocked',
          reason: cycle.reason ?? 'cycle_failed',
          task,
          card: cycle.card,
          ratchetDecision: cycle.ratchetDecision,
          effectiveGate,
          ratchetStatePath: perTaskRatchetPath,
          state: this.getState(),
        }
      }

      let judgeVerdict: JudgeVerdict | undefined
      if (this.#options.enableJudge !== false) {
        const immutablePaths = this.#options.immutablePaths?.length
          ? this.#options.immutablePaths
          : DEFAULT_IMMUTABLE_PATHS
        const targetPaths = cycle.card?.evidencePaths ?? []
        const hardMetrics: HardJudgeMetrics = {
          buildPassed: cycle.verifyResult?.ok ?? true,
          testsPassed: cycle.verifyResult?.ok ?? true,
          heldOutPassed:
            Boolean(cycle.ratchetDecision) &&
            cycle.ratchetDecision!.verdict !== 'revert' &&
            cycle.ratchetDecision!.tieBreaker.heldOutScore >= cycle.ratchetDecision!.tieBreaker.baselineHeldOut,
          scopeClean: checkScopeClean(task, targetPaths, immutablePaths),
          hardRedlineCount: effectiveGate.redlines.length,
          redlines: effectiveGate.redlines,
          immutableTampered: Boolean(cycle.dispatchDetail?.immutableCheck && !cycle.dispatchDetail.immutableCheck.ok),
          regressionCount: cycle.verifyResult?.ran && !cycle.verifyResult.ok ? 1 : 0,
          tokenCost: cycle.tokensUsed,
        }
        const intentAnti = Array.isArray(intent?.taste_anti_examples)
          ? intent.taste_anti_examples.map(x => String(x))
          : undefined
        judgeVerdict = await evaluateWithObserver(
          {
            hard: hardMetrics,
            tasteAntiExamples: intentAnti,
            diffText: cycle.card?.diffExcerpt,
            summaryText: task.goal,
            tasteAnchor: effectiveDials.taste_anchor,
            dials: effectiveDials,
          },
          this.#options.judgeObserver,
        )
      }

      const canAutoCommit =
        effectiveGate.effective_autonomy >= 2 &&
        cycle.ok &&
        (!judgeVerdict || judgeVerdict.verdict === 'resolved') &&
        cycle.ratchetDecision?.verdict === 'keep' &&
        Boolean(cycle.card)

      if (canAutoCommit && cycle.card) {
        const commitInbox = new ApprovalInbox(this.inboxDbPath)
        try {
          if (judgeVerdict) {
            let existingMetrics: Record<string, unknown> = {}
            try {
              existingMetrics = cycle.card.metricsJson
                ? (JSON.parse(cycle.card.metricsJson) as Record<string, unknown>)
                : {}
            } catch {
              existingMetrics = {}
            }
            commitInbox.updateCardCandidateMetadata(cycle.card.id, {
              metricsJson: { ...existingMetrics, judgeVerdict },
            })
          }
          const approvedCard = commitInbox.decide(cycle.card.id, {
            decision: 'approved',
            annotation: 'Auto-committed under bounded grant',
          })
          const commitRes = commitApprovedCard(commitInbox, this.repoRoot, approvedCard, {
            immutablePaths: this.#options.immutablePaths,
            receiptDir: this.#options.receiptDir,
            autonomyMode: 'bounded_grant',
            grantId: this.#grant.id,
          })
          const finalCard = commitInbox.get(cycle.card.id) ?? approvedCard
          if (!commitRes.ok) {
            this.#state.consecutiveFailures += 1
            this.#state.lastOutcome = 'stopped_blocked'
            return {
              ok: false,
              outcome: 'stopped_blocked',
              reason: commitRes.error ?? 'auto_commit_failed',
              task,
              card: finalCard,
              ratchetDecision: cycle.ratchetDecision,
              judgeVerdict,
              effectiveGate,
              ratchetStatePath: perTaskRatchetPath,
              state: this.getState(),
            }
          }
          this.#state.tasksCompleted += 1
          this.#state.consecutiveFailures = 0
          this.#state.lastOutcome = 'advanced_committed'
          return {
            ok: true,
            outcome: 'advanced_committed',
            task,
            card: finalCard,
            commitSha: commitRes.commitSha,
            branchName: commitRes.branchName,
            receiptPath: commitRes.receiptPath,
            ratchetDecision: cycle.ratchetDecision,
            judgeVerdict,
            effectiveGate,
            ratchetStatePath: perTaskRatchetPath,
            processedInboxCount: wakeupSummary.processedCount,
            state: this.getState(),
          }
        } finally {
          commitInbox.close()
        }
      }

      if (cycle.card && judgeVerdict) {
        const updateInbox = new ApprovalInbox(this.inboxDbPath)
        try {
          let existingMetrics: Record<string, unknown> = {}
          try {
            existingMetrics = cycle.card.metricsJson
              ? (JSON.parse(cycle.card.metricsJson) as Record<string, unknown>)
              : {}
          } catch {
            existingMetrics = {}
          }
          updateInbox.updateCardCandidateMetadata(cycle.card.id, {
            metricsJson: { ...existingMetrics, judgeVerdict },
          })
          cycle.card = updateInbox.get(cycle.card.id) ?? cycle.card
        } finally {
          updateInbox.close()
        }
      }

      if (judgeVerdict && judgeVerdict.verdict === 'failed') {
        this.#state.consecutiveFailures += 1
        this.#state.lastOutcome =
          this.#state.consecutiveFailures >= this.#grant.maxConsecutiveFailures ? 'stopped_budget' : 'stopped_blocked'
        if (this.#state.lastOutcome === 'stopped_budget') {
          this.#state.stoppedReason = 'max_consecutive_failures_reached'
        }
        return {
          ok: false,
          outcome: this.#state.lastOutcome,
          reason: `judge_vetoed:${judgeVerdict.vetoReasons.join(',') || judgeVerdict.reasons.join(',')}`,
          task,
          card: cycle.card,
          ratchetDecision: cycle.ratchetDecision,
          judgeVerdict,
          effectiveGate,
          ratchetStatePath: perTaskRatchetPath,
          state: this.getState(),
        }
      }

      this.#state.consecutiveFailures = 0
      this.#state.lastOutcome = 'advanced_enqueued'
      return {
        ok: true,
        outcome: 'advanced_enqueued',
        task,
        card: cycle.card,
        ratchetDecision: cycle.ratchetDecision,
        judgeVerdict,
        effectiveGate,
        ratchetStatePath: perTaskRatchetPath,
        processedInboxCount: wakeupSummary.processedCount,
        state: this.getState(),
      }
    } finally {
      closeInbox()
    }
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
    autoAdvance?: boolean
    grant?: Partial<BoundedGrant>
    wakeupSignalPath?: string
    dials?: ExecutionDials
    ambiguityThreshold?: number
    perTaskRatchetDir?: string
    gateContext?: GateTargetContext
    enableJudge?: boolean
    judgeObserver?: JudgeObserverPort
  } = {}): Promise<{
    ok: boolean
    ticks: number
    processedTotal: number
    summaries: WakeupProcessSummary[]
    autoAdvanceSteps?: AutoAdvanceStepResult[]
    autoAdvanceState?: AutoAdvanceState
    earlyWakeups: number
  }> {
    const repoRoot = resolve(loopOpts.repoRoot ?? this.repoRoot)
    const intervalMs = Math.max(10, Math.floor(loopOpts.intervalMs ?? this.#options.intervalMs ?? 2000))
    const maxTicks =
      typeof loopOpts.maxTicks === 'number' && Number.isFinite(loopOpts.maxTicks) && loopOpts.maxTicks > 0
        ? Math.floor(loopOpts.maxTicks)
        : this.#options.maxTicks
    const signal = loopOpts.signal ?? this.#options.signal
    const autoAdvance = loopOpts.autoAdvance ?? this.#options.autoAdvance ?? false
    const rawWakeupPath = loopOpts.wakeupSignalPath ?? this.#options.wakeupSignalPath
    const signalPath =
      rawWakeupPath !== undefined
        ? resolveWakeupSignalPath(repoRoot, rawWakeupPath)
        : autoAdvance
          ? resolveWakeupSignalPath(repoRoot)
          : undefined

    const controller = autoAdvance
      ? new AutoAdvanceController({
          repoRoot,
          inboxDbPath: this.#options.inboxDbPath ?? this.inboxDbPath,
          perTaskRatchetDir: loopOpts.perTaskRatchetDir ?? this.#options.perTaskRatchetDir,
          ratchetStatePath: this.#options.ratchetStatePath,
          receiptDir: this.#options.receiptDir,
          grant: loopOpts.grant ?? this.#options.grant,
          dials: loopOpts.dials ?? this.#options.dials,
          ambiguityThreshold: loopOpts.ambiguityThreshold ?? this.#options.ambiguityThreshold,
          gateContext: loopOpts.gateContext ?? this.#options.gateContext,
          adapter: this.#options.adapter,
          model: this.#options.model,
          binary: this.#options.binary,
          args: this.#options.args,
          promptTransport: this.#options.promptTransport,
          env: this.#options.env,
          sandbox: this.#options.sandbox,
          timeoutMs: this.#options.timeoutMs,
          worktreeParentDir: this.#options.worktreeParentDir,
          immutablePaths: this.#options.immutablePaths,
          verifyCommand: this.#options.verifyCommand,
          allowWeakProposer: this.#options.allowWeakProposer,
          enableJudge: loopOpts.enableJudge ?? this.#options.enableJudge,
          judgeObserver: loopOpts.judgeObserver ?? this.#options.judgeObserver,
        })
      : null

    let ticks = 0
    let processedTotal = 0
    let earlyWakeups = 0
    const summaries: WakeupProcessSummary[] = []
    const autoAdvanceSteps: AutoAdvanceStepResult[] = []
    let lastSignalSig = readWakeupSignalSignature(signalPath)

    while (!signal?.aborted) {
      ticks += 1
      if (controller) {
        const stepRes = await controller.step()
        autoAdvanceSteps.push(stepRes)
        const processedCount = stepRes.processedInboxCount ?? 0
        processedTotal += processedCount
        summaries.push({
          ok: stepRes.ok,
          repoRoot,
          processedCount,
          results: [],
        })
        if (
          stepRes.outcome === 'stopped_redline' ||
          stepRes.outcome === 'stopped_ambiguity' ||
          stepRes.outcome === 'stopped_budget'
        ) {
          break
        }
      } else {
        const summary = await this.processOnce(repoRoot)
        summaries.push(summary)
        processedTotal += summary.processedCount
      }

      if (maxTicks !== undefined && ticks >= maxTicks) break
      if (signal?.aborted) break

      const wokeEarly = await new Promise<boolean>(resolveSleep => {
        let settled = false
        let pollTimer: ReturnType<typeof setInterval> | null = null
        let mainTimer: ReturnType<typeof setTimeout> | null = null

        const cleanup = () => {
          if (mainTimer) clearTimeout(mainTimer)
          if (pollTimer) clearInterval(pollTimer)
          signal?.removeEventListener('abort', onAbort)
        }

        const finish = (early: boolean) => {
          if (settled) return
          settled = true
          cleanup()
          resolveSleep(early)
        }

        const onAbort = () => finish(false)
        signal?.addEventListener('abort', onAbort, { once: true })

        mainTimer = setTimeout(() => finish(false), intervalMs)

        if (signalPath) {
          const pollMs = Math.max(10, Math.min(25, intervalMs))
          pollTimer = setInterval(() => {
            const nextSig = readWakeupSignalSignature(signalPath)
            if (nextSig !== null && nextSig !== lastSignalSig) {
              lastSignalSig = nextSig
              finish(true)
            }
          }, pollMs)
        }
      })

      if (wokeEarly) {
        earlyWakeups += 1
      }
    }

    return {
      ok: summaries.every(s => s.ok),
      ticks,
      processedTotal,
      summaries,
      ...(controller ? { autoAdvanceSteps, autoAdvanceState: controller.getState() } : {}),
      earlyWakeups,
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
      'auto-advance': { type: 'boolean', default: false },
      'wakeup-file': { type: 'string' },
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
      autoAdvance: Boolean(values['auto-advance']),
      wakeupSignalPath: values['wakeup-file'],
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
