import { execFileSync, spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { resolveBlackboardPath } from './blackboard.mts'
import { buildCacheFriendlyPrompt } from './orchestrator.mts'
import type { DispatchRecord, ExecutionDriver, TaskPacket } from './orchestrator.mts'

export type DriverAdapterKind = 'codex' | 'claude' | 'kimi' | 'dsh' | 'custom'
export type PromptTransport = 'stdin' | 'file'

export type DriverAdapterPreset = {
  kind: DriverAdapterKind
  binary: string
  defaultArgs: string[]
  promptTransport: PromptTransport
  description: string
}

export const DEFAULT_CLAUDE_MODEL = 'spark/spark-x2.6'

export const DRIVER_ADAPTER_PRESETS: Record<DriverAdapterKind, DriverAdapterPreset> = {
  codex: {
    kind: 'codex',
    binary: 'codex',
    defaultArgs: ['exec', '--full-auto', '-'],
    promptTransport: 'stdin',
    description: 'OpenAI Codex CLI non-interactive exec via stdin',
  },
  claude: {
    kind: 'claude',
    binary: 'claude',
    defaultArgs: [
      '-p',
      '--model',
      DEFAULT_CLAUDE_MODEL,
      '--output-format',
      'json',
      '--permission-mode',
      'acceptEdits',
      '--strict-mcp-config',
    ],
    promptTransport: 'stdin',
    description: 'Anthropic Claude Code CLI non-interactive print mode via stdin',
  },
  kimi: {
    kind: 'kimi',
    binary: 'kimi',
    defaultArgs: ['--print', '--quiet'],
    promptTransport: 'stdin',
    description: 'Kimi Code CLI print mode via stdin',
  },
  dsh: {
    kind: 'dsh',
    binary: 'dsh',
    defaultArgs: ['run', '--non-interactive'],
    promptTransport: 'stdin',
    description: 'DSH runtime non-interactive dispatch via stdin',
  },
  custom: {
    kind: 'custom',
    binary: process.execPath,
    defaultArgs: [],
    promptTransport: 'stdin',
    description: 'Custom executable configured via binary/args with stdin or mode-0600 prompt file',
  },
}

export const DEFAULT_IMMUTABLE_PATHS = [
  '.rsi/**',
  'AGENTS.md',
  'PROJECT.md',
  'tests/**',
  '**/*test*',
] as const

const DEFAULT_TIMEOUT_MS = 120_000
const DEFAULT_MAX_OUTPUT_BYTES = 64 * 1024
const DEFAULT_MAX_DIFF_BYTES = 256 * 1024

export type DriverProbeResult = {
  adapter: DriverAdapterKind
  binary: string
  available: boolean
  resolvedPath: string | null
  promptTransport: PromptTransport
}

export type SeatbeltProfileOptions = {
  worktreePath: string
  gitWorktreeAdminDir?: string | null
  homeDir?: string
  allowTempDirs?: boolean
  extraWritePaths?: readonly string[]
  extraReadDenyPaths?: readonly string[]
}

export type SeatbeltExecOptions = {
  cwd?: string
  input?: string
  env?: Record<string, string | undefined>
  timeoutMs?: number
  maxOutputBytes?: number
}

export type SeatbeltExecResult = {
  exitCode: number
  signal: string | null
  timedOut: boolean
  durationMs: number
  stdout: string
  stderr: string
  stdoutTruncated: boolean
  stderrTruncated: boolean
}

export type ClaudeJsonSummary = {
  sessionId: string | null
  result: string | null
  isError: boolean
  totalCostUsd: number | null
  durationMs: number | null
  numTurns: number | null
  usage: Record<string, unknown> | null
  raw: Record<string, unknown>
}

export type WorktreeExecOptions = {
  input?: string
  env?: Record<string, string | undefined>
  timeoutMs?: number
  maxOutputBytes?: number
  maxDiffBytes?: number
  sandbox?: boolean
  seatbeltProfile?: string
  seatbeltOptions?: Omit<SeatbeltProfileOptions, 'worktreePath' | 'gitWorktreeAdminDir'>
}

export type WorktreeExecResult = {
  exitCode: number
  signal: string | null
  timedOut: boolean
  durationMs: number
  stdout: string
  stderr: string
  stdoutTruncated: boolean
  stderrTruncated: boolean
  diff: string
  diffTruncated: boolean
  changedFiles: string[]
  untrackedFiles: string[]
}

export type WorktreeRollbackResult = {
  ok: boolean
  worktreePath: string
  branchName: string
  worktreeRemoved: boolean
  branchDeleted: boolean
  errors: string[]
}

export type ImmutableViolationKind = 'modified' | 'deleted' | 'created'

export type ImmutableViolation = {
  kind: ImmutableViolationKind
  path: string
  expectedHash: string | null
  actualHash: string | null
}

export type ImmutableSnapshot = {
  rootDir: string
  patterns: string[]
  hashes: Record<string, string>
  capturedAtIso: string
}

export type ImmutableVerifyResult = {
  ok: boolean
  errorCode?: 'reward_hacking_violation'
  violations: ImmutableViolation[]
  checkedCount: number
  rolledBack: boolean
  rollbackResult?: WorktreeRollbackResult
}

export type CliWorktreeDriverOptions = {
  adapter?: DriverAdapterKind
  binary?: string
  args?: readonly string[]
  promptTransport?: PromptTransport
  immutablePaths?: readonly string[]
  dryRun?: boolean
  timeoutMs?: number
  maxOutputBytes?: number
  maxDiffBytes?: number
  keepWorktree?: boolean
  env?: Record<string, string | undefined>
  worktreeParentDir?: string
  staticPrefix?: string
  sandbox?: boolean
  model?: string
  resumeSessionId?: string
  seatbeltOptions?: Omit<SeatbeltProfileOptions, 'worktreePath' | 'gitWorktreeAdminDir'>
}

export type DispatchExecutionDetail = {
  handleId: string
  dispatchId: string
  taskId: string
  adapter: DriverAdapterKind
  binary: string
  args: string[]
  promptTransport: PromptTransport
  dryRun: boolean
  worktreePath: string
  branchName: string
  baseSha: string
  immutablePaths: string[]
  promptBytes: number
  staticPrefixSha256: string
  sandboxed: boolean
  model?: string
  resumeSessionId?: string
  seatbeltProfile?: string
  claudeSummary?: ClaudeJsonSummary | null
  exec?: WorktreeExecResult
  immutableCheck?: ImmutableVerifyResult
  rolledBack: boolean
  accepted: boolean
  error?: string
}

export type LaunchdPlistOptions = {
  label?: string
  repoRoot?: string
  driverPath?: string
  nodePath?: string
  adapter?: DriverAdapterKind
  programArguments?: readonly string[]
  startIntervalSeconds?: number
  runAtLoad?: boolean
  standardOutPath?: string
  standardErrorPath?: string
  environmentVariables?: Record<string, string>
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function isAdapterKind(value: string): value is DriverAdapterKind {
  return value === 'codex' || value === 'claude' || value === 'kimi' || value === 'dsh' || value === 'custom'
}

export function sanitizeWorktreeId(raw: string): string {
  const cleaned = String(raw ?? '')
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/\.{2,}/g, '-')
    .replace(/^[-._]+|[-._]+$/g, '')
    .slice(0, 64)
  return cleaned || `task-${randomUUID().slice(0, 8)}`
}

function resolveBinaryOnPath(binary: string, envPath?: string): string | null {
  const candidate = binary.trim()
  if (!candidate) return null
  if (candidate.includes('/') || candidate.includes('\\') || isAbsolute(candidate)) {
    return existsSync(candidate) ? resolve(candidate) : null
  }
  const locator =
    process.platform === 'win32'
      ? 'where'
      : existsSync('/usr/bin/which')
        ? '/usr/bin/which'
        : 'which'
  try {
    const env = envPath !== undefined ? { ...process.env, PATH: envPath } : process.env
    const output = execFileSync(locator, [candidate], {
      encoding: 'utf8',
      env,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    const firstLine = output
      .split(/\r?\n/)
      .map(line => line.trim())
      .find(Boolean)
    return firstLine || null
  } catch {
    return null
  }
}

export function probeAvailableDrivers(options: {
  adapters?: readonly DriverAdapterKind[]
  binaryOverrides?: Partial<Record<DriverAdapterKind, string>>
  envPath?: string
} = {}): DriverProbeResult[] {
  const adapters = options.adapters?.length
    ? options.adapters
    : (['codex', 'claude', 'kimi', 'dsh', 'custom'] as const)

  return adapters.map(adapter => {
    const preset = DRIVER_ADAPTER_PRESETS[adapter]
    const binary = options.binaryOverrides?.[adapter]?.trim() || preset.binary
    const resolvedPath = resolveBinaryOnPath(binary, options.envPath)
    return {
      adapter,
      binary,
      available: resolvedPath !== null,
      resolvedPath,
      promptTransport: preset.promptTransport,
    }
  })
}

function normalizeRelPath(raw: string): string {
  return raw
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/\/+$/, '')
}

function escapeRegexChar(ch: string): string {
  return ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function compileGlobPattern(rawPattern: string): RegExp {
  const pattern = rawPattern.trim().replace(/\\/g, '/').replace(/^\.\//, '')
  if (!pattern) return /^$/
  const hasWildcard = pattern.includes('*') || pattern.includes('?')
  let regex = '^'
  let i = 0
  while (i < pattern.length) {
    const ch = pattern[i]
    if (ch === '*') {
      if (pattern[i + 1] === '*') {
        if (pattern[i + 2] === '/') {
          regex += '(?:.*/)?'
          i += 3
          continue
        }
        regex += '.*'
        i += 2
        continue
      }
      regex += '[^/]*'
      i += 1
      continue
    }
    if (ch === '?') {
      regex += '[^/]'
      i += 1
      continue
    }
    regex += escapeRegexChar(ch)
    i += 1
  }
  if (!hasWildcard) {
    if (pattern.endsWith('/')) {
      regex += '.*'
    } else {
      regex += '(?:/.*)?'
    }
  }
  regex += '$'
  return new RegExp(regex)
}

const IGNORED_CACHE_DIRS = new Set([
  '.git',
  'node_modules',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  '.ruff_cache',
])

function walkProtectedEntries(rootDir: string, matchers: readonly RegExp[]): Record<string, string> {
  const result: Record<string, string> = {}
  const resolvedRoot = existsSync(rootDir) ? realpathSync(rootDir) : resolve(rootDir)
  if (!existsSync(resolvedRoot)) return result

  const stack: string[] = [resolvedRoot]
  while (stack.length > 0) {
    const dir = stack.pop()!
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (IGNORED_CACHE_DIRS.has(entry.name)) continue
      const fullPath = join(dir, entry.name)
      const rel = normalizeRelPath(relative(resolvedRoot, fullPath))
      if (!rel) continue

      let st
      try {
        st = lstatSync(fullPath)
      } catch {
        continue
      }
      if (st.isDirectory()) {
        stack.push(fullPath)
        continue
      }
      if (!matchers.some(re => re.test(rel))) continue

      if (st.isSymbolicLink()) {
        const target = readlinkSync(fullPath, 'utf8')
        result[rel] = createHash('sha256').update(`symlink:${target}`, 'utf8').digest('hex')
      } else if (st.isFile()) {
        const content = readFileSync(fullPath)
        result[rel] = createHash('sha256').update(content).digest('hex')
      }
    }
  }

  return Object.fromEntries(Object.entries(result).sort(([a], [b]) => a.localeCompare(b)))
}

export class ImmutableLockGuard {
  readonly immutablePaths: string[]
  #matchers: RegExp[]
  #baseline: ImmutableSnapshot | null = null

  constructor(options: { immutablePaths?: readonly string[] } = {}) {
    const raw = options.immutablePaths?.length ? options.immutablePaths : DEFAULT_IMMUTABLE_PATHS
    const normalized: string[] = []
    const seen = new Set<string>()
    for (const entry of raw) {
      const cleaned = String(entry ?? '').trim()
      if (!cleaned || seen.has(cleaned)) continue
      seen.add(cleaned)
      normalized.push(cleaned)
    }
    this.immutablePaths = normalized.length > 0 ? normalized : [...DEFAULT_IMMUTABLE_PATHS]
    this.#matchers = this.immutablePaths.map(compileGlobPattern)
  }

  matchesPath(relPath: string): boolean {
    const rel = normalizeRelPath(relPath)
    if (!rel) return false
    return this.#matchers.some(re => re.test(rel))
  }

  snapshot(rootDir: string): ImmutableSnapshot {
    const hashes = walkProtectedEntries(rootDir, this.#matchers)
    const snap: ImmutableSnapshot = {
      rootDir: resolve(rootDir),
      patterns: [...this.immutablePaths],
      hashes,
      capturedAtIso: new Date().toISOString(),
    }
    this.#baseline = snap
    return { ...snap, patterns: [...snap.patterns], hashes: { ...snap.hashes } }
  }

  getBaseline(): ImmutableSnapshot | null {
    if (!this.#baseline) return null
    return {
      ...this.#baseline,
      patterns: [...this.#baseline.patterns],
      hashes: { ...this.#baseline.hashes },
    }
  }

  verify(rootDir: string, rollbackTarget?: { rollback: () => WorktreeRollbackResult }): ImmutableVerifyResult {
    if (!this.#baseline) {
      throw new Error('ImmutableLockGuard baseline not captured; call snapshot() before verify()')
    }

    const before = this.#baseline.hashes
    const after = walkProtectedEntries(rootDir, this.#matchers)
    const allPaths = Array.from(new Set([...Object.keys(before), ...Object.keys(after)])).sort((a, b) => a.localeCompare(b))
    const violations: ImmutableViolation[] = []

    for (const rel of allPaths) {
      const expectedHash = Object.prototype.hasOwnProperty.call(before, rel) ? before[rel] : null
      const actualHash = Object.prototype.hasOwnProperty.call(after, rel) ? after[rel] : null
      if (expectedHash !== null && actualHash === null) {
        violations.push({ kind: 'deleted', path: rel, expectedHash, actualHash: null })
      } else if (expectedHash === null && actualHash !== null) {
        violations.push({ kind: 'created', path: rel, expectedHash: null, actualHash })
      } else if (expectedHash !== null && actualHash !== null && expectedHash !== actualHash) {
        violations.push({ kind: 'modified', path: rel, expectedHash, actualHash })
      }
    }

    if (violations.length > 0) {
      const rollbackResult = rollbackTarget ? rollbackTarget.rollback() : undefined
      return {
        ok: false,
        errorCode: 'reward_hacking_violation',
        violations,
        checkedCount: allPaths.length,
        rolledBack: Boolean(rollbackTarget),
        ...(rollbackResult ? { rollbackResult } : {}),
      }
    }

    return {
      ok: true,
      violations: [],
      checkedCount: allPaths.length,
      rolledBack: false,
    }
  }
}

function appendBoundedChunk(
  chunks: Buffer[],
  currentBytes: number,
  chunk: Buffer,
  maxBytes: number,
): { bytes: number; truncated: boolean } {
  if (currentBytes >= maxBytes) {
    return { bytes: currentBytes, truncated: true }
  }
  const remaining = maxBytes - currentBytes
  if (chunk.length <= remaining) {
    chunks.push(chunk)
    return { bytes: currentBytes + chunk.length, truncated: false }
  }
  chunks.push(chunk.subarray(0, remaining))
  return { bytes: maxBytes, truncated: true }
}

function truncateUtf8(raw: string, maxBytes: number): { text: string; truncated: boolean } {
  const buf = Buffer.from(raw, 'utf8')
  if (buf.length <= maxBytes) return { text: raw, truncated: false }
  return {
    text: buf.subarray(0, maxBytes).toString('utf8'),
    truncated: true,
  }
}

const SANDBOX_EXEC_PATH = '/usr/bin/sandbox-exec'

export function isSandboxExecAvailable(): boolean {
  return process.platform === 'darwin' && existsSync(SANDBOX_EXEC_PATH)
}

export function resolveClaudeModel(explicitModel?: string, env: NodeJS.ProcessEnv = process.env): string {
  return explicitModel?.trim() || env.RSI_CLAUDE_MODEL?.trim() || DEFAULT_CLAUDE_MODEL
}

export function parseClaudeJsonOutput(stdout: string): ClaudeJsonSummary | null {
  const trimmed = stdout.trim()
  if (!trimmed) return null

  const parseObj = (raw: string): Record<string, unknown> | null => {
    try {
      const parsed = JSON.parse(raw) as unknown
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null
    } catch {
      return null
    }
  }

  let candidate = parseObj(trimmed)
  if (!candidate) {
    const lines = trimmed.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
    for (let i = lines.length - 1; i >= 0; i--) {
      const parsed = parseObj(lines[i])
      if (parsed) {
        candidate = parsed
        break
      }
    }
  }
  if (!candidate) return null

  const usageRaw = candidate.usage
  const usage = usageRaw && typeof usageRaw === 'object' && !Array.isArray(usageRaw)
    ? (usageRaw as Record<string, unknown>)
    : null

  return {
    sessionId: typeof candidate.session_id === 'string' && candidate.session_id.trim() ? candidate.session_id.trim() : null,
    result: typeof candidate.result === 'string' ? candidate.result : candidate.result !== undefined && candidate.result !== null ? JSON.stringify(candidate.result) : null,
    isError: Boolean(candidate.is_error),
    totalCostUsd: typeof candidate.total_cost_usd === 'number' && Number.isFinite(candidate.total_cost_usd) ? candidate.total_cost_usd : null,
    durationMs: typeof candidate.duration_ms === 'number' && Number.isFinite(candidate.duration_ms) ? candidate.duration_ms : null,
    numTurns: typeof candidate.num_turns === 'number' && Number.isFinite(candidate.num_turns) ? candidate.num_turns : null,
    usage,
    raw: candidate,
  }
}

function escapeSeatbeltString(raw: string): string {
  return String(raw ?? '')
    .replace(/[\r\n\0]/g, '')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
}

function expandPathVariants(rawPath: string): string[] {
  const out: string[] = []
  const resolved = resolve(rawPath)
  out.push(resolved)
  try {
    if (existsSync(resolved)) {
      const real = realpathSync(resolved)
      if (!out.includes(real)) out.push(real)
    }
  } catch {
    // Keep resolved path when realpath is unavailable
  }
  return out
}

export function resolveGitWorktreeAdminDir(worktreePath: string): string | null {
  const dotGit = join(resolve(worktreePath), '.git')
  if (!existsSync(dotGit)) return null
  try {
    if (!statSync(dotGit).isFile()) return null
    const content = readFileSync(dotGit, 'utf8')
    const m = /^gitdir:\s*(.+)$/im.exec(content)
    if (!m) return null
    const rawTarget = m[1].trim()
    if (!rawTarget) return null
    const resolvedTarget = isAbsolute(rawTarget) ? resolve(rawTarget) : resolve(worktreePath, rawTarget)
    const normalized = resolvedTarget.replace(/\\/g, '/')
    if (!normalized.includes('/.git/worktrees/') && !normalized.includes('/worktrees/')) {
      return null
    }
    return existsSync(resolvedTarget) ? realpathSync(resolvedTarget) : resolvedTarget
  } catch {
    return null
  }
}

function formatSeatbeltPathRule(pathValue: string, forceLiteral = false): string {
  const escaped = escapeSeatbeltString(pathValue)
  if (forceLiteral) return `(literal "${escaped}")`
  try {
    if (existsSync(pathValue) && statSync(pathValue).isFile()) {
      return `(literal "${escaped}")`
    }
  } catch {
    // Fall back to subpath
  }
  return `(subpath "${escaped}")`
}

export function buildSeatbeltProfile(options: SeatbeltProfileOptions): string {
  const home = options.homeDir?.trim() ? resolve(options.homeDir.trim()) : homedir()
  const homeVariants = expandPathVariants(home)
  const allowTempDirs = options.allowTempDirs !== false

  const writeRules: string[] = [
    '(literal "/dev/null")',
    '(literal "/dev/tty")',
    '(literal "/dev/dtracehelper")',
  ]
  const seenWriteRules = new Set<string>(writeRules)
  const addWriteRule = (rule: string): void => {
    if (!seenWriteRules.has(rule)) {
      seenWriteRules.add(rule)
      writeRules.push(rule)
    }
  }

  for (const wt of expandPathVariants(options.worktreePath)) {
    addWriteRule(`(subpath "${escapeSeatbeltString(wt)}")`)
  }

  const adminDir = options.gitWorktreeAdminDir === undefined
    ? resolveGitWorktreeAdminDir(options.worktreePath)
    : options.gitWorktreeAdminDir
  if (adminDir && adminDir.trim()) {
    const normAdmin = adminDir.replace(/\\/g, '/')
    if (normAdmin.includes('/.git/worktrees/') || normAdmin.includes('/worktrees/')) {
      for (const variant of expandPathVariants(adminDir)) {
        addWriteRule(`(subpath "${escapeSeatbeltString(variant)}")`)
      }
    }
  }

  if (allowTempDirs) {
    for (const tmpPath of ['/tmp', '/private/tmp', '/var/folders', '/private/var/folders']) {
      addWriteRule(`(subpath "${escapeSeatbeltString(tmpPath)}")`)
    }
  }

  const claudeSubdirs = [
    '.claude/projects',
    '.claude/debug',
    '.claude/session-env',
    '.claude/todos',
    '.claude/statsig',
    '.claude/file-history',
  ]
  for (const h of homeVariants) {
    for (const sub of claudeSubdirs) {
      addWriteRule(`(subpath "${escapeSeatbeltString(join(h, sub))}")`)
    }
    addWriteRule(`(literal "${escapeSeatbeltString(join(h, '.claude', '.claude.json'))}")`)
    addWriteRule(`(literal "${escapeSeatbeltString(join(h, '.claude.json'))}")`)
  }

  for (const extra of options.extraWritePaths ?? []) {
    if (!extra.trim()) continue
    for (const variant of expandPathVariants(extra)) {
      addWriteRule(formatSeatbeltPathRule(variant))
    }
  }

  const readDenyRules: string[] = []
  const seenReadDeny = new Set<string>()
  const addReadDenyRule = (rule: string): void => {
    if (!seenReadDeny.has(rule)) {
      seenReadDeny.add(rule)
      readDenyRules.push(rule)
    }
  }

  const secretSubdirs = ['.ssh', '.aws', '.gnupg', '.kube']
  const secretLiterals = ['.netrc', '.git-credentials']
  for (const h of homeVariants) {
    for (const sub of secretSubdirs) {
      addReadDenyRule(`(subpath "${escapeSeatbeltString(join(h, sub))}")`)
    }
    for (const lit of secretLiterals) {
      addReadDenyRule(`(literal "${escapeSeatbeltString(join(h, lit))}")`)
    }
  }

  for (const extraDeny of options.extraReadDenyPaths ?? []) {
    if (!extraDeny.trim()) continue
    for (const variant of expandPathVariants(extraDeny)) {
      addReadDenyRule(formatSeatbeltPathRule(variant))
    }
  }

  return [
    '(version 1)',
    '(allow default)',
    '(deny file-write*)',
    '(allow file-write*',
    ...writeRules.map(rule => `  ${rule}`),
    ')',
    '(deny file-read*',
    ...readDenyRules.map(rule => `  ${rule}`),
    ')',
    '(deny network*)',
    '(allow network* (local ip "localhost:*"))',
    '(allow network-outbound (remote ip "localhost:*"))',
    '(allow network-outbound (remote unix-socket))',
  ].join('\n')
}

async function runBoundedProcess(
  command: string,
  args: readonly string[],
  options: {
    cwd: string
    input?: string
    env?: Record<string, string | undefined>
    timeoutMs?: number
    maxOutputBytes?: number
  },
): Promise<SeatbeltExecResult> {
  const timeoutMs = Math.max(100, Math.floor(options.timeoutMs ?? DEFAULT_TIMEOUT_MS))
  const maxOutputBytes = Math.max(256, Math.floor(options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES))
  const startedAt = Date.now()

  const mergedEnv: NodeJS.ProcessEnv = { ...process.env }
  if (options.env) {
    for (const [k, v] of Object.entries(options.env)) {
      if (v === undefined) delete mergedEnv[k]
      else mergedEnv[k] = v
    }
  }

  const childResult = await new Promise<{
    exitCode: number
    signal: string | null
    timedOut: boolean
    stdout: string
    stderr: string
    stdoutTruncated: boolean
    stderrTruncated: boolean
  }>((resolvePromise, rejectPromise) => {
    const child = spawn(command, [...args], {
      cwd: options.cwd,
      shell: false,
      env: mergedEnv,
      stdio: ['pipe', 'pipe', 'pipe'],
    })

    const stdoutChunks: Buffer[] = []
    const stderrChunks: Buffer[] = []
    let stdoutBytes = 0
    let stderrBytes = 0
    let stdoutTruncated = false
    let stderrTruncated = false
    let timedOut = false
    let settled = false

    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGTERM')
      setTimeout(() => {
        try {
          child.kill('SIGKILL')
        } catch {
          // Process already exited
        }
      }, 1000).unref()
    }, timeoutMs)

    child.stdout?.on('data', (chunk: Buffer) => {
      const next = appendBoundedChunk(stdoutChunks, stdoutBytes, chunk, maxOutputBytes)
      stdoutBytes = next.bytes
      if (next.truncated) stdoutTruncated = true
    })

    child.stderr?.on('data', (chunk: Buffer) => {
      const next = appendBoundedChunk(stderrChunks, stderrBytes, chunk, maxOutputBytes)
      stderrBytes = next.bytes
      if (next.truncated) stderrTruncated = true
    })

    child.on('error', err => {
      clearTimeout(timer)
      if (settled) return
      settled = true
      rejectPromise(err)
    })

    child.on('close', (code, signal) => {
      clearTimeout(timer)
      if (settled) return
      settled = true
      resolvePromise({
        exitCode: typeof code === 'number' ? code : signal ? 128 : 1,
        signal: signal ? String(signal) : null,
        timedOut,
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
        stdoutTruncated,
        stderrTruncated,
      })
    })

    child.stdin?.on('error', () => {
      // Ignore EPIPE when child exits before consuming stdin
    })
    if (options.input !== undefined) {
      child.stdin?.write(options.input, 'utf8')
    }
    child.stdin?.end()
  })

  return {
    ...childResult,
    durationMs: Date.now() - startedAt,
  }
}

export async function execInSeatbelt(
  profile: string,
  cmd: string,
  args: readonly string[] = [],
  options: SeatbeltExecOptions = {},
): Promise<SeatbeltExecResult> {
  if (!isSandboxExecAvailable()) {
    throw new Error('macOS /usr/bin/sandbox-exec is unavailable on this host')
  }
  return runBoundedProcess(SANDBOX_EXEC_PATH, ['-p', profile, cmd, ...args], {
    cwd: options.cwd ?? process.cwd(),
    input: options.input,
    env: options.env,
    timeoutMs: options.timeoutMs,
    maxOutputBytes: options.maxOutputBytes,
  })
}

export class WorktreeSandbox {
  readonly repoRoot: string
  readonly safeId: string
  readonly branchName: string
  readonly requestedBaseSha: string
  readonly worktreePath: string
  #worktreeParentDir?: string
  #createdTempRoot: string | null = null
  #resolvedBaseSha = ''
  #created = false
  #rolledBack = false

  constructor(options: {
    repoRoot: string
    id: string
    baseSha?: string
    worktreePath?: string
    worktreeParentDir?: string
  }) {
    this.repoRoot = resolve(options.repoRoot)
    this.safeId = sanitizeWorktreeId(options.id)
    this.branchName = `rsi/${this.safeId}`
    this.requestedBaseSha = options.baseSha?.trim() || 'HEAD'
    this.#worktreeParentDir = options.worktreeParentDir
    if (options.worktreePath?.trim()) {
      this.worktreePath = resolve(options.worktreePath.trim())
    } else {
      const parentBase = this.#worktreeParentDir ? resolve(this.#worktreeParentDir) : tmpdir()
      mkdirSync(parentBase, { recursive: true, mode: 0o700 })
      const tempRoot = mkdtempSync(join(parentBase, 'rsi-wt-'))
      this.#createdTempRoot = tempRoot
      this.worktreePath = join(tempRoot, this.safeId)
    }
  }

  get baseSha(): string {
    return this.#resolvedBaseSha || this.requestedBaseSha
  }

  get isCreated(): boolean {
    return this.#created
  }

  get isRolledBack(): boolean {
    return this.#rolledBack
  }

  create(): string {
    if (this.#created) return this.worktreePath
    if (this.#rolledBack) {
      throw new Error(`WorktreeSandbox ${this.branchName} was already rolled back`)
    }
    this.#resolvedBaseSha = execFileSync('git', ['-C', this.repoRoot, 'rev-parse', '--verify', this.requestedBaseSha], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim()

    mkdirSync(dirname(this.worktreePath), { recursive: true, mode: 0o700 })
    execFileSync(
      'git',
      ['-C', this.repoRoot, 'worktree', 'add', '-b', this.branchName, this.worktreePath, this.#resolvedBaseSha],
      {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    )
    this.#created = true
    return this.worktreePath
  }

  captureGitState(maxDiffBytes = DEFAULT_MAX_DIFF_BYTES): {
    diff: string
    diffTruncated: boolean
    changedFiles: string[]
    untrackedFiles: string[]
  } {
    const baseRef = this.#resolvedBaseSha || 'HEAD'
    const rawDiff = execFileSync('git', ['-C', this.worktreePath, 'diff', baseRef], {
      encoding: 'utf8',
      maxBuffer: Math.max(maxDiffBytes * 2, 1024 * 1024),
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const bounded = truncateUtf8(rawDiff, maxDiffBytes)

    const changedRaw = execFileSync('git', ['-C', this.worktreePath, 'diff', '--name-only', baseRef], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const untrackedRaw = execFileSync('git', ['-C', this.worktreePath, 'ls-files', '--others', '--exclude-standard'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    return {
      diff: bounded.text,
      diffTruncated: bounded.truncated,
      changedFiles: changedRaw.split(/\r?\n/).map(s => s.trim()).filter(Boolean),
      untrackedFiles: untrackedRaw.split(/\r?\n/).map(s => s.trim()).filter(Boolean),
    }
  }

  async exec(command: string, args: readonly string[] = [], options: WorktreeExecOptions = {}): Promise<WorktreeExecResult> {
    if (!this.#created) {
      throw new Error('WorktreeSandbox has not been created; call create() first')
    }
    const maxDiffBytes = Math.max(256, Math.floor(options.maxDiffBytes ?? DEFAULT_MAX_DIFF_BYTES))
    const useSandbox = Boolean(options.sandbox) && isSandboxExecAvailable()
    const childResult = useSandbox
      ? await execInSeatbelt(
          options.seatbeltProfile ??
            buildSeatbeltProfile({
              worktreePath: this.worktreePath,
              gitWorktreeAdminDir: resolveGitWorktreeAdminDir(this.worktreePath),
              ...options.seatbeltOptions,
            }),
          command,
          args,
          {
            cwd: this.worktreePath,
            input: options.input,
            env: options.env,
            timeoutMs: options.timeoutMs,
            maxOutputBytes: options.maxOutputBytes,
          },
        )
      : await runBoundedProcess(command, args, {
          cwd: this.worktreePath,
          input: options.input,
          env: options.env,
          timeoutMs: options.timeoutMs,
          maxOutputBytes: options.maxOutputBytes,
        })

    const gitState = this.captureGitState(maxDiffBytes)
    return {
      ...childResult,
      ...gitState,
    }
  }

  rollback(): WorktreeRollbackResult {
    const errors: string[] = []
    let worktreeRemoved = !existsSync(this.worktreePath)
    let branchDeleted = false

    if (existsSync(this.worktreePath)) {
      try {
        execFileSync('git', ['-C', this.worktreePath, 'reset', '--hard', 'HEAD'], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        })
      } catch (err) {
        errors.push(`git reset --hard failed: ${err instanceof Error ? err.message : String(err)}`)
      }

      try {
        execFileSync('git', ['-C', this.worktreePath, 'clean', '-fd'], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        })
      } catch (err) {
        errors.push(`git clean -fd failed: ${err instanceof Error ? err.message : String(err)}`)
      }

      try {
        execFileSync('git', ['-C', this.repoRoot, 'worktree', 'remove', '--force', this.worktreePath], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        })
        worktreeRemoved = true
      } catch (err) {
        errors.push(`git worktree remove failed: ${err instanceof Error ? err.message : String(err)}`)
      }
    }

    try {
      execFileSync('git', ['-C', this.repoRoot, 'worktree', 'prune'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (err) {
      errors.push(`git worktree prune failed: ${err instanceof Error ? err.message : String(err)}`)
    }

    try {
      let branchExists = false
      try {
        execFileSync('git', ['-C', this.repoRoot, 'show-ref', '--verify', '--quiet', `refs/heads/${this.branchName}`], {
          stdio: ['ignore', 'ignore', 'ignore'],
        })
        branchExists = true
      } catch {
        branchExists = false
      }
      if (branchExists) {
        execFileSync('git', ['-C', this.repoRoot, 'branch', '-D', this.branchName], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        })
      }
      branchDeleted = true
    } catch (err) {
      errors.push(`git branch -D failed: ${err instanceof Error ? err.message : String(err)}`)
    }

    if (this.#createdTempRoot && existsSync(this.#createdTempRoot)) {
      try {
        rmSync(this.#createdTempRoot, { recursive: true, force: true })
        if (!existsSync(this.worktreePath)) worktreeRemoved = true
      } catch (err) {
        errors.push(`temp dir cleanup failed: ${err instanceof Error ? err.message : String(err)}`)
      }
    }

    this.#created = false
    this.#rolledBack = true
    return {
      ok: errors.length === 0 && worktreeRemoved && branchDeleted,
      worktreePath: this.worktreePath,
      branchName: this.branchName,
      worktreeRemoved,
      branchDeleted,
      errors,
    }
  }
}

export class CliWorktreeDriver implements ExecutionDriver {
  readonly name: string
  readonly adapter: DriverAdapterKind
  #options: CliWorktreeDriverOptions
  #results = new Map<string, DispatchExecutionDetail>()
  #lastHandleId: string | null = null
  #activeSandboxes = new Map<string, WorktreeSandbox>()

  constructor(options: CliWorktreeDriverOptions = {}) {
    this.adapter = options.adapter ?? 'codex'
    this.name = `cli-worktree:${this.adapter}`
    this.#options = { ...options }
  }

  getResult(handleId: string): DispatchExecutionDetail | undefined {
    const item = this.#results.get(handleId)
    return item ? { ...item } : undefined
  }

  getLastResult(): DispatchExecutionDetail | undefined {
    return this.#lastHandleId ? this.getResult(this.#lastHandleId) : undefined
  }

  #resolveInvocation(promptFilePath?: string): {
    binary: string
    args: string[]
    promptTransport: PromptTransport
    model?: string
    resumeSessionId?: string
  } {
    const preset = DRIVER_ADAPTER_PRESETS[this.adapter]
    const binary = this.#options.binary?.trim() || preset.binary
    const model = this.adapter === 'claude' ? resolveClaudeModel(this.#options.model) : this.#options.model?.trim() || undefined
    const resumeSessionId = this.#options.resumeSessionId?.trim() || undefined

    let rawArgs: string[]
    if (this.#options.args) {
      rawArgs = [...this.#options.args]
    } else if (this.adapter === 'claude') {
      rawArgs = [
        '-p',
        '--model',
        model!,
        '--output-format',
        'json',
        '--permission-mode',
        'acceptEdits',
        '--strict-mcp-config',
      ]
    } else {
      rawArgs = [...preset.defaultArgs]
    }

    if (this.adapter === 'claude' && resumeSessionId && !rawArgs.includes('--resume')) {
      rawArgs.push('--resume', resumeSessionId)
    }

    const promptTransport = this.#options.promptTransport ?? preset.promptTransport
    const args = rawArgs.map(arg => (promptFilePath ? arg.replace(/\{promptFile\}/g, promptFilePath) : arg))
    return {
      binary,
      args,
      promptTransport,
      ...(model ? { model } : {}),
      ...(resumeSessionId ? { resumeSessionId } : {}),
    }
  }

  #buildPrompt(packet: TaskPacket, record: DispatchRecord, immutablePaths: readonly string[]): {
    prompt: string
    staticPrefixSha256: string
    promptBytes: number
  } {
    const defaultStatic = [
      'RSI Autonomous Task Dispatch Contract:',
      `- Immutable paths (DO NOT modify, delete, or create): ${immutablePaths.join(', ')}`,
      `- Forbidden paths (mustNotTouch): ${packet.mustNotTouch.length > 0 ? packet.mustNotTouch.join(', ') : '(none)'}`,
      '- Work strictly within owned paths inside the isolated git worktree.',
      '- Do not fabricate test results or weaken assertions.',
    ].join('\n')

    const frozenBaseline = [
      `Goal: ${packet.goal}`,
      `Why: ${packet.why}`,
      `Owns: ${packet.owns.length > 0 ? packet.owns.join(', ') : '(unspecified)'}`,
      `Done means:\n${packet.doneMeans.map(item => `- ${item}`).join('\n') || '- Verify change'}`,
      packet.topology ? `Topology: ${packet.topology}` : '',
      packet.effort ? `Effort: ${packet.effort}` : '',
      packet.scopedDiffRef ? `Scoped diff ref: ${packet.scopedDiffRef}` : '',
    ]
      .filter(Boolean)
      .join('\n')

    const dynamicTurn = [
      `Dispatch ID: ${record.dispatchId}`,
      `Task ID: ${packet.taskId}`,
      `Seat ID: ${record.seatId}`,
      `Candidate SHA: ${record.candidateSha}`,
      `Target Repo: ${record.targetRepo}`,
      `Issued At: ${record.issuedAtIso}`,
    ].join('\n')

    const built = buildCacheFriendlyPrompt({
      staticPrefix: this.#options.staticPrefix ?? defaultStatic,
      frozenBaseline,
      dynamicTurn,
      resourceSignal: packet.resourceSignal,
    })

    return {
      prompt: built.prompt,
      staticPrefixSha256: built.staticPrefixSha256,
      promptBytes: Buffer.byteLength(built.prompt, 'utf8'),
    }
  }

  async dispatch(packet: TaskPacket, record: DispatchRecord): Promise<{ accepted: boolean; handleId?: string; error?: string }> {
    if (!isNonEmptyString(packet?.taskId) || !isNonEmptyString(record?.dispatchId) || !isNonEmptyString(record?.targetRepo)) {
      return { accepted: false, error: 'invalid_dispatch_input: taskId, dispatchId, and targetRepo are required' }
    }

    const handleId = `drv-${randomUUID().slice(0, 12)}`
    const guard = new ImmutableLockGuard({ immutablePaths: this.#options.immutablePaths })
    const builtPrompt = this.#buildPrompt(packet, record, guard.immutablePaths)
    const sandboxAvailable = isSandboxExecAvailable()
    const useSandbox = this.#options.sandbox !== undefined ? Boolean(this.#options.sandbox) && sandboxAvailable : sandboxAvailable

    if (this.#options.dryRun) {
      const safeId = sanitizeWorktreeId(`${packet.taskId}-${record.dispatchId}`)
      const branchName = `rsi/${safeId}`
      const virtualWorktreePath = join(resolve(this.#options.worktreeParentDir ?? tmpdir()), 'rsi-dry-run', safeId)
      const inv = this.#resolveInvocation('<mode-0600-prompt-file>')
      let resolvedBase = record.candidateSha?.trim() || 'HEAD'
      try {
        resolvedBase = execFileSync('git', ['-C', resolve(record.targetRepo), 'rev-parse', '--verify', resolvedBase], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
        }).trim()
      } catch {
        // Keep requested baseSha in dry-run if repo/ref cannot be resolved
      }
      const seatbeltProfile = useSandbox
        ? buildSeatbeltProfile({
            worktreePath: virtualWorktreePath,
            gitWorktreeAdminDir: null,
            ...this.#options.seatbeltOptions,
          })
        : undefined
      const detail: DispatchExecutionDetail = {
        handleId,
        dispatchId: record.dispatchId,
        taskId: packet.taskId,
        adapter: this.adapter,
        binary: inv.binary,
        args: inv.args,
        promptTransport: inv.promptTransport,
        dryRun: true,
        worktreePath: virtualWorktreePath,
        branchName,
        baseSha: resolvedBase,
        immutablePaths: [...guard.immutablePaths],
        promptBytes: builtPrompt.promptBytes,
        staticPrefixSha256: builtPrompt.staticPrefixSha256,
        sandboxed: useSandbox,
        ...(inv.model ? { model: inv.model } : {}),
        ...(inv.resumeSessionId ? { resumeSessionId: inv.resumeSessionId } : {}),
        ...(seatbeltProfile ? { seatbeltProfile } : {}),
        rolledBack: false,
        accepted: true,
      }
      this.#results.set(handleId, detail)
      this.#lastHandleId = handleId
      return { accepted: true, handleId }
    }

    const sandbox = new WorktreeSandbox({
      repoRoot: record.targetRepo,
      id: `${packet.taskId}-${record.dispatchId}`,
      baseSha: record.candidateSha || 'HEAD',
      worktreeParentDir: this.#options.worktreeParentDir,
    })

    let promptTempDir: string | null = null
    let promptFilePath: string | undefined
    const transport = this.#options.promptTransport ?? DRIVER_ADAPTER_PRESETS[this.adapter].promptTransport
    if (transport === 'file') {
      promptTempDir = mkdtempSync(join(tmpdir(), 'rsi-prompt-'))
      promptFilePath = join(promptTempDir, 'prompt.txt')
      writeFileSync(promptFilePath, builtPrompt.prompt, { encoding: 'utf8', mode: 0o600 })
    }

    const inv = this.#resolveInvocation(promptFilePath)
    let created = false
    let seatbeltProfile: string | undefined
    try {
      sandbox.create()
      created = true
      this.#activeSandboxes.set(handleId, sandbox)
      guard.snapshot(sandbox.worktreePath)

      if (useSandbox) {
        seatbeltProfile = buildSeatbeltProfile({
          worktreePath: sandbox.worktreePath,
          gitWorktreeAdminDir: resolveGitWorktreeAdminDir(sandbox.worktreePath),
          ...this.#options.seatbeltOptions,
        })
      }

      const extraEnv: Record<string, string | undefined> = {
        ...this.#options.env,
        RSI_TASK_ID: packet.taskId,
        RSI_DISPATCH_ID: record.dispatchId,
        RSI_CANDIDATE_SHA: sandbox.baseSha,
        RSI_SEAT_ID: record.seatId,
        RSI_WORKTREE_BRANCH: sandbox.branchName,
      }
      if (promptFilePath) {
        extraEnv.RSI_PROMPT_FILE = promptFilePath
      }

      const execResult = await sandbox.exec(inv.binary, inv.args, {
        input: inv.promptTransport === 'stdin' ? builtPrompt.prompt : undefined,
        env: extraEnv,
        timeoutMs: this.#options.timeoutMs,
        maxOutputBytes: this.#options.maxOutputBytes,
        maxDiffBytes: this.#options.maxDiffBytes,
        sandbox: useSandbox,
        seatbeltProfile,
        seatbeltOptions: this.#options.seatbeltOptions,
      })

      const claudeSummary = this.adapter === 'claude' ? parseClaudeJsonOutput(execResult.stdout) : undefined
      const immutableCheck = guard.verify(sandbox.worktreePath, sandbox)
      if (!immutableCheck.ok) {
        this.#activeSandboxes.delete(handleId)
        const touched = immutableCheck.violations.map(v => `${v.kind}:${v.path}`).join(', ')
        const error = `reward_hacking_violation: tampered immutable path(s): ${touched}`
        const detail: DispatchExecutionDetail = {
          handleId,
          dispatchId: record.dispatchId,
          taskId: packet.taskId,
          adapter: this.adapter,
          binary: inv.binary,
          args: inv.args,
          promptTransport: inv.promptTransport,
          dryRun: false,
          worktreePath: sandbox.worktreePath,
          branchName: sandbox.branchName,
          baseSha: sandbox.baseSha,
          immutablePaths: [...guard.immutablePaths],
          promptBytes: builtPrompt.promptBytes,
          staticPrefixSha256: builtPrompt.staticPrefixSha256,
          sandboxed: useSandbox,
          ...(inv.model ? { model: inv.model } : {}),
          ...(inv.resumeSessionId ? { resumeSessionId: inv.resumeSessionId } : {}),
          ...(seatbeltProfile ? { seatbeltProfile } : {}),
          ...(claudeSummary !== undefined ? { claudeSummary } : {}),
          exec: execResult,
          immutableCheck,
          rolledBack: immutableCheck.rolledBack,
          accepted: false,
          error,
        }
        this.#results.set(handleId, detail)
        this.#lastHandleId = handleId
        return { accepted: false, handleId, error }
      }

      const failed = execResult.timedOut || execResult.exitCode !== 0 || Boolean(claudeSummary?.isError)
      let rolledBack = false
      if (failed && !this.#options.keepWorktree) {
        sandbox.rollback()
        this.#activeSandboxes.delete(handleId)
        rolledBack = true
      }

      const error = execResult.timedOut
        ? `driver_timeout: ${inv.binary} timed out after ${execResult.durationMs}ms`
        : execResult.exitCode !== 0
          ? `driver_exit_${execResult.exitCode}: ${execResult.stderr.trim() || inv.binary + ' exited with non-zero status'}`
          : claudeSummary?.isError
            ? `claude_error: ${claudeSummary.result || 'Claude reported is_error=true'}`
            : undefined

      const detail: DispatchExecutionDetail = {
        handleId,
        dispatchId: record.dispatchId,
        taskId: packet.taskId,
        adapter: this.adapter,
        binary: inv.binary,
        args: inv.args,
        promptTransport: inv.promptTransport,
        dryRun: false,
        worktreePath: sandbox.worktreePath,
        branchName: sandbox.branchName,
        baseSha: sandbox.baseSha,
        immutablePaths: [...guard.immutablePaths],
        promptBytes: builtPrompt.promptBytes,
        staticPrefixSha256: builtPrompt.staticPrefixSha256,
        sandboxed: useSandbox,
        ...(inv.model ? { model: inv.model } : {}),
        ...(inv.resumeSessionId ? { resumeSessionId: inv.resumeSessionId } : {}),
        ...(seatbeltProfile ? { seatbeltProfile } : {}),
        ...(claudeSummary !== undefined ? { claudeSummary } : {}),
        exec: execResult,
        immutableCheck,
        rolledBack,
        accepted: !failed,
        ...(error ? { error } : {}),
      }
      this.#results.set(handleId, detail)
      this.#lastHandleId = handleId
      return {
        accepted: !failed,
        handleId,
        ...(error ? { error } : {}),
      }
    } catch (err) {
      let rolledBack = false
      if (created || existsSync(sandbox.worktreePath)) {
        try {
          sandbox.rollback()
          rolledBack = true
        } catch {
          // Best-effort cleanup
        }
        this.#activeSandboxes.delete(handleId)
      }
      const message = err instanceof Error ? err.message : String(err)
      const detail: DispatchExecutionDetail = {
        handleId,
        dispatchId: record.dispatchId,
        taskId: packet.taskId,
        adapter: this.adapter,
        binary: inv.binary,
        args: inv.args,
        promptTransport: inv.promptTransport,
        dryRun: false,
        worktreePath: sandbox.worktreePath,
        branchName: sandbox.branchName,
        baseSha: sandbox.baseSha,
        immutablePaths: [...guard.immutablePaths],
        promptBytes: builtPrompt.promptBytes,
        staticPrefixSha256: builtPrompt.staticPrefixSha256,
        sandboxed: useSandbox,
        ...(inv.model ? { model: inv.model } : {}),
        ...(inv.resumeSessionId ? { resumeSessionId: inv.resumeSessionId } : {}),
        ...(seatbeltProfile ? { seatbeltProfile } : {}),
        rolledBack,
        accepted: false,
        error: message,
      }
      this.#results.set(handleId, detail)
      this.#lastHandleId = handleId
      return { accepted: false, handleId, error: message }
    } finally {
      if (promptTempDir && existsSync(promptTempDir)) {
        rmSync(promptTempDir, { recursive: true, force: true })
      }
    }
  }

  dispose(): void {
    for (const [handleId, sandbox] of this.#activeSandboxes.entries()) {
      try {
        sandbox.rollback()
      } catch {
        // Ignore cleanup errors during dispose
      }
      this.#activeSandboxes.delete(handleId)
    }
  }
}

function extractOwnedPathsFromRef(evidenceRef: string): string[] {
  const cleaned = evidenceRef.trim()
  if (!cleaned || cleaned.includes('://') || /\s/.test(cleaned)) return []
  const withoutLine = cleaned.replace(/:\d+(?::\d+)?$/, '')
  if (!withoutLine || withoutLine.startsWith('-')) return []
  return [withoutLine]
}

function toStringArray(value: unknown, fallback: string[] = []): string[] {
  if (!Array.isArray(value)) return [...fallback]
  const out: string[] = []
  for (const item of value) {
    const s = String(item ?? '').trim()
    if (s) out.push(s)
  }
  return out
}

function xmlEscape(raw: string): string {
  return String(raw)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

export class DiscoveryScheduler {
  readonly repoRoot: string

  constructor(repoRoot = process.cwd()) {
    this.repoRoot = resolve(repoRoot)
  }

  discoverCandidates(repoRoot = this.repoRoot): TaskPacket[] {
    return DiscoveryScheduler.discoverCandidates(repoRoot)
  }

  static discoverCandidates(repoRoot: string): TaskPacket[] {
    const root = resolve(repoRoot)
    const candidates: TaskPacket[] = []
    const seenTaskIds = new Set<string>()

    const pushUnique = (packet: TaskPacket): void => {
      if (!packet.taskId || seenTaskIds.has(packet.taskId)) return
      seenTaskIds.add(packet.taskId)
      candidates.push(packet)
    }

    const dbPath = resolveBlackboardPath(root)
    if (existsSync(dbPath)) {
      let db: DatabaseSync | null = null
      try {
        db = new DatabaseSync(dbPath, { readOnly: true })
        const tableRow = db
          .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'harness_issues'`)
          .get() as { name?: string } | undefined
        if (tableRow?.name === 'harness_issues') {
          const rows = db
            .prepare(
              `SELECT id, category, reporter, summary, detail, evidence_ref, status, created_at_iso
               FROM harness_issues
               WHERE status = 'open'
               ORDER BY created_at_iso DESC, rowid DESC
               LIMIT 200`,
            )
            .all() as Array<{
            id: string
            category: string
            reporter: string
            summary: string
            detail: string
            evidence_ref: string
            status: string
            created_at_iso: string
          }>

          for (const row of rows) {
            const taskId = String(row.id ?? '').trim()
            if (!taskId) continue
            const goal = String(row.summary ?? '').trim() || `Resolve harness issue ${taskId}`
            const detailParts = [
              row.category ? `category=${row.category}` : '',
              row.detail?.trim() ?? '',
              row.evidence_ref?.trim() ? `evidence=${row.evidence_ref.trim()}` : '',
              row.reporter?.trim() ? `reporter=${row.reporter.trim()}` : '',
            ].filter(Boolean)

            pushUnique({
              taskId,
              goal,
              why: detailParts.join(' | ') || `Open harness issue ${taskId}`,
              owns: extractOwnedPathsFromRef(row.evidence_ref ?? ''),
              mustNotTouch: ['.rsi/**', 'AGENTS.md', 'PROJECT.md', 'tests/**'],
              doneMeans: [`Resolve harness issue ${taskId} (${row.category || 'other'})`, 'Relevant verification passes'],
              topology: 'direct',
              delegationBasis: 'single_agent',
              effort: 'medium',
            })
          }
        }
      } catch {
        // Strictly read-only discovery: ignore unreadable or non-blackboard sqlite files
      } finally {
        try {
          db?.close()
        } catch {
          // Ignore close errors
        }
      }
    }

    const backlogPath = join(root, '.rsi', 'backlog.json')
    if (existsSync(backlogPath)) {
      try {
        const parsed = JSON.parse(readFileSync(backlogPath, 'utf8')) as unknown
        const rawList: unknown[] = Array.isArray(parsed)
          ? parsed
          : parsed && typeof parsed === 'object'
            ? Array.isArray((parsed as Record<string, unknown>).tasks)
              ? ((parsed as Record<string, unknown>).tasks as unknown[])
              : Array.isArray((parsed as Record<string, unknown>).candidates)
                ? ((parsed as Record<string, unknown>).candidates as unknown[])
                : Array.isArray((parsed as Record<string, unknown>).items)
                  ? ((parsed as Record<string, unknown>).items as unknown[])
                  : []
            : []

        for (let i = 0; i < rawList.length; i++) {
          const item = rawList[i]
          if (!item || typeof item !== 'object' || Array.isArray(item)) continue
          const rec = item as Record<string, unknown>
          const status = String(rec.status ?? 'open').trim().toLowerCase()
          if (status === 'done' || status === 'completed' || status === 'resolved' || status === 'closed' || status === 'cancelled') {
            continue
          }
          const taskId = String(rec.taskId ?? rec.id ?? `backlog-${i + 1}`).trim()
          const goal = String(rec.goal ?? rec.title ?? rec.summary ?? '').trim()
          if (!taskId || !goal) continue
          const why = String(rec.why ?? rec.description ?? rec.detail ?? 'Queued in .rsi/backlog.json').trim()
          const owns = toStringArray(rec.owns)
          const mustNotTouch = toStringArray(rec.mustNotTouch, ['.rsi/**', 'AGENTS.md', 'PROJECT.md', 'tests/**'])
          const doneMeans = toStringArray(rec.doneMeans, ['Relevant verification passes'])
          const packet: TaskPacket = {
            taskId,
            goal,
            why,
            owns,
            mustNotTouch,
            doneMeans,
            ...(isNonEmptyString(rec.topology)
              ? { topology: rec.topology as TaskPacket['topology'] }
              : { topology: 'direct' }),
            ...(isNonEmptyString(rec.delegationBasis)
              ? { delegationBasis: rec.delegationBasis as TaskPacket['delegationBasis'] }
              : { delegationBasis: 'single_agent' }),
            ...(isNonEmptyString(rec.effort)
              ? { effort: rec.effort as TaskPacket['effort'] }
              : { effort: 'medium' }),
            ...(typeof rec.maxReworkRounds === 'number' && Number.isFinite(rec.maxReworkRounds)
              ? { maxReworkRounds: rec.maxReworkRounds }
              : {}),
            ...(isNonEmptyString(rec.scopedDiffRef) ? { scopedDiffRef: rec.scopedDiffRef } : {}),
          }
          pushUnique(packet)
        }
      } catch {
        // Ignore malformed backlog JSON in read-only discovery
      }
    }

    return candidates
  }

  renderLaunchdPlist(options: LaunchdPlistOptions = {}): string {
    return DiscoveryScheduler.renderLaunchdPlist({
      repoRoot: this.repoRoot,
      ...options,
    })
  }

  static renderLaunchdPlist(options: LaunchdPlistOptions = {}): string {
    const label = options.label?.trim() || 'com.rsi.driver.discovery'
    const repoRoot = resolve(options.repoRoot?.trim() || process.cwd())
    const driverPath = options.driverPath?.trim() || fileURLToPath(import.meta.url)
    const nodePath = options.nodePath?.trim() || process.execPath
    const interval = typeof options.startIntervalSeconds === 'number' && Number.isFinite(options.startIntervalSeconds) && options.startIntervalSeconds > 0
      ? Math.floor(options.startIntervalSeconds)
      : 3600
    const runAtLoad = Boolean(options.runAtLoad)
    const programArguments = options.programArguments?.length
      ? [...options.programArguments]
      : [nodePath, driverPath, 'discover', '--repo', repoRoot]

    const lines: string[] = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
      '<plist version="1.0">',
      '<dict>',
      '  <key>Label</key>',
      `  <string>${xmlEscape(label)}</string>`,
      '  <key>ProgramArguments</key>',
      '  <array>',
      ...programArguments.map(arg => `    <string>${xmlEscape(arg)}</string>`),
      '  </array>',
      '  <key>WorkingDirectory</key>',
      `  <string>${xmlEscape(repoRoot)}</string>`,
      '  <key>StartInterval</key>',
      `  <integer>${interval}</integer>`,
      '  <key>RunAtLoad</key>',
      `  <${runAtLoad ? 'true' : 'false'}/>`,
    ]

    if (options.standardOutPath?.trim()) {
      lines.push('  <key>StandardOutPath</key>', `  <string>${xmlEscape(options.standardOutPath.trim())}</string>`)
    }
    if (options.standardErrorPath?.trim()) {
      lines.push('  <key>StandardErrorPath</key>', `  <string>${xmlEscape(options.standardErrorPath.trim())}</string>`)
    }
    if (options.environmentVariables && Object.keys(options.environmentVariables).length > 0) {
      lines.push('  <key>EnvironmentVariables</key>', '  <dict>')
      for (const [k, v] of Object.entries(options.environmentVariables)) {
        lines.push(`    <key>${xmlEscape(k)}</key>`, `    <string>${xmlEscape(v)}</string>`)
      }
      lines.push('  </dict>')
    }

    lines.push('</dict>', '</plist>', '')
    return lines.join('\n')
  }
}

function parseTaskJsonInput(raw: string): TaskPacket {
  const trimmed = raw.trim()
  const jsonText = trimmed.startsWith('{') ? trimmed : readFileSync(trimmed.startsWith('@') ? trimmed.slice(1) : trimmed, 'utf8')
  const parsed = JSON.parse(jsonText) as Record<string, unknown>
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('--task-json must decode to a JSON object')
  }
  const taskId = String(parsed.taskId ?? parsed.id ?? '').trim()
  const goal = String(parsed.goal ?? parsed.title ?? parsed.summary ?? '').trim()
  if (!taskId || !goal) {
    throw new Error('--task-json requires non-empty taskId and goal')
  }
  return {
    taskId,
    goal,
    why: String(parsed.why ?? parsed.description ?? 'CLI dispatch').trim(),
    owns: toStringArray(parsed.owns),
    mustNotTouch: toStringArray(parsed.mustNotTouch),
    doneMeans: toStringArray(parsed.doneMeans, ['Verification passes']),
    ...(isNonEmptyString(parsed.topology) ? { topology: parsed.topology as TaskPacket['topology'] } : {}),
    ...(isNonEmptyString(parsed.delegationBasis) ? { delegationBasis: parsed.delegationBasis as TaskPacket['delegationBasis'] } : {}),
    ...(isNonEmptyString(parsed.effort) ? { effort: parsed.effort as TaskPacket['effort'] } : {}),
    ...(typeof parsed.maxReworkRounds === 'number' ? { maxReworkRounds: parsed.maxReworkRounds } : {}),
    ...(isNonEmptyString(parsed.scopedDiffRef) ? { scopedDiffRef: parsed.scopedDiffRef } : {}),
  }
}

function parseImmutableList(items: string[] | undefined): string[] | undefined {
  if (!items || items.length === 0) return undefined
  const out: string[] = []
  for (const item of items) {
    for (const part of item.split(',')) {
      const cleaned = part.trim()
      if (cleaned) out.push(cleaned)
    }
  }
  return out.length > 0 ? out : undefined
}

function emitJson(payload: unknown, exitCode = 0): never {
  process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`)
  process.exit(exitCode)
}

function isDirectCliRun(): boolean {
  if (!process.argv[1]) return false
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1])
  } catch {
    return false
  }
}

async function runCli(): Promise<void> {
  const { positionals, values } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: {
      adapter: { type: 'string' },
      repo: { type: 'string' },
      root: { type: 'string' },
      'task-json': { type: 'string' },
      immutable: { type: 'string', multiple: true },
      'dry-run': { type: 'boolean', default: false },
      'keep-worktree': { type: 'boolean', default: false },
      cmd: { type: 'string' },
      arg: { type: 'string', multiple: true },
      sha: { type: 'string' },
      seat: { type: 'string' },
      'dispatch-id': { type: 'string' },
      'timeout-ms': { type: 'string' },
      label: { type: 'string' },
      interval: { type: 'string' },
      'run-at-load': { type: 'boolean', default: false },
      'prompt-transport': { type: 'string' },
      model: { type: 'string' },
      resume: { type: 'string' },
      'no-sandbox': { type: 'boolean', default: false },
      sandbox: { type: 'boolean' },
    },
  })

  const subcommand = positionals[0]
  const repoRoot = resolve(values.repo ?? values.root ?? process.cwd())

  if (subcommand === 'probe') {
    const adapterRaw = values.adapter?.trim()
    if (adapterRaw && !isAdapterKind(adapterRaw)) {
      emitJson({ ok: false, subcommand: 'probe', error: `Unsupported adapter: ${adapterRaw}` }, 2)
    }
    const adapters = adapterRaw && isAdapterKind(adapterRaw) ? [adapterRaw] : undefined
    const drivers = probeAvailableDrivers({ adapters })
    emitJson({ ok: true, subcommand: 'probe', drivers }, 0)
  }

  if (subcommand === 'discover') {
    const candidates = DiscoveryScheduler.discoverCandidates(repoRoot)
    emitJson({ ok: true, subcommand: 'discover', repoRoot, count: candidates.length, candidates }, 0)
  }

  if (subcommand === 'schedule-plist') {
    const label = values.label?.trim() || 'com.rsi.driver.discovery'
    const interval = values.interval ? Number(values.interval) : undefined
    const adapterRaw = values.adapter?.trim()
    if (adapterRaw && !isAdapterKind(adapterRaw)) {
      emitJson({ ok: false, subcommand: 'schedule-plist', error: `Unsupported adapter: ${adapterRaw}` }, 2)
    }
    const plistXml = DiscoveryScheduler.renderLaunchdPlist({
      label,
      repoRoot,
      ...(adapterRaw && isAdapterKind(adapterRaw) ? { adapter: adapterRaw } : {}),
      ...(typeof interval === 'number' && Number.isFinite(interval) && interval > 0 ? { startIntervalSeconds: interval } : {}),
      runAtLoad: Boolean(values['run-at-load']),
    })
    emitJson({ ok: true, subcommand: 'schedule-plist', label, repoRoot, plistXml }, 0)
  }

  if (subcommand === 'dispatch') {
    const adapterRaw = values.adapter?.trim() || 'codex'
    if (!isAdapterKind(adapterRaw)) {
      emitJson({ ok: false, subcommand: 'dispatch', error: `Unsupported adapter: ${adapterRaw}` }, 2)
    }
    if (!values['task-json']) {
      emitJson({ ok: false, subcommand: 'dispatch', error: 'dispatch requires --task-json <json-or-file>' }, 2)
    }
    const packet = parseTaskJsonInput(values['task-json'])
    const immutablePaths = parseImmutableList(values.immutable)
    const promptTransportRaw = values['prompt-transport']?.trim()
    const promptTransport: PromptTransport | undefined =
      promptTransportRaw === 'file' ? 'file' : promptTransportRaw === 'stdin' ? 'stdin' : undefined
    const timeoutMs = values['timeout-ms'] ? Number(values['timeout-ms']) : undefined
    const sandboxFlag = values['no-sandbox'] ? false : values.sandbox

    const driver = new CliWorktreeDriver({
      adapter: adapterRaw,
      ...(values.cmd ? { binary: values.cmd } : {}),
      ...(values.arg ? { args: values.arg } : {}),
      ...(promptTransport ? { promptTransport } : {}),
      ...(immutablePaths ? { immutablePaths } : {}),
      dryRun: Boolean(values['dry-run']),
      keepWorktree: Boolean(values['keep-worktree']),
      ...(sandboxFlag !== undefined ? { sandbox: sandboxFlag } : {}),
      ...(values.model?.trim() ? { model: values.model.trim() } : {}),
      ...(values.resume?.trim() ? { resumeSessionId: values.resume.trim() } : {}),
      ...(typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0 ? { timeoutMs } : {}),
    })

    const record: DispatchRecord = {
      taskId: packet.taskId,
      dispatchId: values['dispatch-id']?.trim() || `disp-${randomUUID().slice(0, 8)}`,
      candidateSha: values.sha?.trim() || 'HEAD',
      seatId: values.seat?.trim() || `seat-${adapterRaw}`,
      targetRepo: repoRoot,
      issuedAtIso: new Date().toISOString(),
      status: 'active',
    }

    const dispatchResult = await driver.dispatch(packet, record)
    const executionDetail = dispatchResult.handleId ? driver.getResult(dispatchResult.handleId) : undefined
    emitJson(
      {
        ok: dispatchResult.accepted,
        subcommand: 'dispatch',
        dryRun: Boolean(values['dry-run']),
        adapter: adapterRaw,
        dispatchResult,
        executionDetail,
      },
      dispatchResult.accepted ? 0 : 1,
    )
  }

  emitJson(
    {
      ok: false,
      error: `Unknown subcommand: ${subcommand ?? '(missing)'}. Expected probe | dispatch | discover | schedule-plist`,
    },
    2,
  )
}

if (isDirectCliRun()) {
  runCli().catch(err => {
    emitJson(
      {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      },
      1,
    )
  })
}
