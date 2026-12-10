import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { gateConfig } from './eval.mts'
import type { ExecutionDials, RigorLevel } from './dials.mts'
import { extractModelFamily } from './orchestrator.mts'
import { normalizeRepoPath, parseHostTranscriptLine, scanHostsForRepo } from './watch-hosts.mts'
import type { HostKind, MultiHostScanResult, ScanHostsOptions } from './watch-hosts.mts'
import { parseKimiWireLine } from './watch-kimi.mts'

export type FailureSnippet = {
  source: string
  kind: string
  message: string
  snippet: string
  file?: string
  line?: number
  exitCode?: number
}

export type TraceSessionRecord = {
  host: HostKind | 'file'
  sessionId: string
  title: string
  status: string
  model?: string
  workspaceMatch?: string
  rawPath: string
  traceFile: string
  lineCount: number
  byteCount: number
  parsedEventCount: number
  sha256: string
}

export type TracePackManifest = {
  schema: 'rsi-trace-pack/v1'
  exportedAtIso: string
  repoRoot: string
  outDir: string
  compressed: false
  git: {
    isGitRepo: boolean
    headSha: string | null
    branch: string | null
    statusShort: string[]
    changedFiles: string[]
    diffFile: string | null
    diffBytes: number
    diffSha256: string | null
  }
  sessions: TraceSessionRecord[]
  failuresFile: string
  failureCount: number
  diagnostics: MultiHostScanResult['diagnostics']
}

export type TracePackExportOptions = {
  repoRoot: string
  outDir?: string
  preferredHost?: HostKind | 'auto'
  scanOptions?: ScanHostsOptions
  maxSessions?: number
  sessionFiles?: string[]
  failures?: FailureSnippet[]
  failureLogPaths?: string[]
  gitRef?: string
  maxFailureSnippets?: number
}

const COMPRESSED_EXT_RE = /\.(?:zst|gz|gzip|bz2|xz|zip|tar)$/i
const FAILURE_LINE_RE =
  /(?:\b(?:AssertionError|TypeError|ReferenceError|SyntaxError|FAIL|ERR_[A-Z0-9_]+|Traceback)\b|\b(?:Error|Exception):|Command exited with code [1-9]|"is_error"\s*:\s*true)/
const WEAK_MODEL_KEYWORD_RE = /(?:^|[-_./:\s])(flash|mini|nano|tiny|lite|small)(?=$|[-_./:\s])/i
const PARAM_SIZE_B_RE = /(?:^|[-_./:\s])(\d+(?:\.\d+)?)b(?=$|[-_./:\s])/gi
const CORE_SELF_EDIT_PATH_RE =
  /(?:^|\/)(?:runtime\/|skills?\/|SKILL\.md$|AGENTS\.md$|PROJECT\.md$|\.agents\/|\.claude\/|\.codex\/|scripts\/|rsi$)/i

function sha256Hex(text: string | Uint8Array): string {
  return createHash('sha256').update(text).digest('hex')
}

function sanitizeSegment(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^_+|_+$/g, '')
  return cleaned || 'session'
}

function runGitText(repoRoot: string, args: string[]): { ok: boolean; stdout: string } {
  try {
    const stdout = execFileSync('git', ['-C', repoRoot, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 8 * 1024 * 1024,
    })
    return { ok: true, stdout }
  } catch {
    return { ok: false, stdout: '' }
  }
}

function resolveRawSessionFile(rawPath: string): string | null {
  if (!rawPath || COMPRESSED_EXT_RE.test(rawPath)) return null
  try {
    const st = statSync(rawPath)
    if (st.isFile()) return rawPath
    if (st.isDirectory()) {
      for (const preferred of ['wire.jsonl', 'transcript.jsonl']) {
        const candidate = join(rawPath, preferred)
        if (existsSync(candidate) && statSync(candidate).isFile()) return candidate
      }
      for (const name of readdirSync(rawPath)) {
        if (name.endsWith('.jsonl') && !COMPRESSED_EXT_RE.test(name)) {
          const candidate = join(rawPath, name)
          if (statSync(candidate).isFile()) return candidate
        }
      }
    }
  } catch {
    return null
  }
  return null
}

function extractFailureSnippetsFromText(
  text: string,
  source: string,
  kind: string,
  maxItems: number,
): FailureSnippet[] {
  const results: FailureSnippet[] = []
  const lines = text.split('\n')
  for (let i = 0; i < lines.length && results.length < maxItems; i++) {
    const line = lines[i]
    if (!line.trim()) continue

    let matched = FAILURE_LINE_RE.test(line)
    let exitCode: number | undefined
    if (!matched) {
      const exitMatch = /\bexit(?:_code|Code)?["'\s:=]+([1-9]\d*)\b/.exec(line)
      if (exitMatch) {
        matched = true
        exitCode = Number(exitMatch[1])
      }
    }
    if (!matched) continue

    const start = Math.max(0, i - 1)
    const end = Math.min(lines.length, i + 3)
    const snippet = lines.slice(start, end).join('\n').slice(0, 1200)
    results.push({
      source,
      kind,
      message: line.trim().slice(0, 240),
      snippet,
      file: source,
      line: i + 1,
      ...(exitCode !== undefined ? { exitCode } : {}),
    })
  }
  return results
}

function countParsedEventsForHost(host: HostKind | 'file', rawContent: string): number {
  let count = 0
  const ctx = { turnSeq: 0, stepSeq: 0 }
  for (const line of rawContent.split('\n')) {
    if (!line.trim()) continue
    if (host === 'kimi') {
      count += parseKimiWireLine(line).length
    } else if (host === 'claude' || host === 'antigravity' || host === 'codex') {
      count += parseHostTranscriptLine(host, line, ctx).events.length
    }
  }
  return count
}

/**
 * Exports uncompressed raw host session files, git diff, and failure snippets into
 * a grep/cat-friendly directory (`manifest.json`, `traces/*.jsonl`, `failures.json`).
 */
export class TracePackExporter {
  readonly #defaults: Partial<TracePackExportOptions>

  constructor(defaults: Partial<TracePackExportOptions> = {}) {
    this.#defaults = defaults
  }

  static export(options: TracePackExportOptions): TracePackManifest {
    return new TracePackExporter().export(options)
  }

  export(override?: Partial<TracePackExportOptions>): TracePackManifest {
    const opts: TracePackExportOptions = {
      repoRoot: override?.repoRoot ?? this.#defaults.repoRoot ?? '.',
      outDir: override?.outDir ?? this.#defaults.outDir,
      preferredHost: override?.preferredHost ?? this.#defaults.preferredHost ?? 'auto',
      scanOptions: override?.scanOptions ?? this.#defaults.scanOptions,
      maxSessions: override?.maxSessions ?? this.#defaults.maxSessions ?? 10,
      sessionFiles: override?.sessionFiles ?? this.#defaults.sessionFiles,
      failures: override?.failures ?? this.#defaults.failures,
      failureLogPaths: override?.failureLogPaths ?? this.#defaults.failureLogPaths,
      gitRef: override?.gitRef ?? this.#defaults.gitRef,
      maxFailureSnippets: override?.maxFailureSnippets ?? this.#defaults.maxFailureSnippets ?? 200,
    }

    const repoRoot = normalizeRepoPath(opts.repoRoot)
    const outDir = resolve(opts.outDir ?? join(repoRoot, '.rsi', 'trace-pack'))
    const tracesDir = join(outDir, 'traces')
    mkdirSync(tracesDir, { recursive: true })

    const scanResult = scanHostsForRepo(repoRoot, opts.preferredHost ?? 'auto', opts.scanOptions)
    const maxSessions = Math.max(0, opts.maxSessions ?? 10)
    const maxFailureSnippets = Math.max(1, opts.maxFailureSnippets ?? 200)

    const seenRawFiles = new Set<string>()
    const usedTraceNames = new Set<string>()
    const sessions: TraceSessionRecord[] = []
    const failures: FailureSnippet[] = [...(opts.failures ?? [])]

    const addTraceFile = (meta: {
      host: HostKind | 'file'
      sessionId: string
      title: string
      status: string
      model?: string
      workspaceMatch?: string
      rawFile: string
    }): void => {
      let canonicalPath = meta.rawFile
      try {
        canonicalPath = realpathSync(meta.rawFile)
      } catch {
        // keep original path if realpath fails
      }
      if (seenRawFiles.has(canonicalPath)) return
      seenRawFiles.add(canonicalPath)

      const rawContent = readFileSync(meta.rawFile, 'utf8')
      const baseTraceName = `${sanitizeSegment(meta.host)}-${sanitizeSegment(meta.sessionId)}`
      let fileName = `${baseTraceName}.jsonl`
      let suffix = 1
      while (usedTraceNames.has(fileName)) {
        suffix += 1
        fileName = `${baseTraceName}-${suffix}.jsonl`
      }
      usedTraceNames.add(fileName)

      const traceAbsPath = join(tracesDir, fileName)
      const traceRelPath = `traces/${fileName}`
      writeFileSync(traceAbsPath, rawContent, 'utf8')

      const lineCount = rawContent.length === 0 ? 0 : rawContent.split('\n').filter(l => l.length > 0).length
      const byteCount = Buffer.byteLength(rawContent, 'utf8')
      const parsedEventCount = countParsedEventsForHost(meta.host, rawContent)

      sessions.push({
        host: meta.host,
        sessionId: meta.sessionId,
        title: meta.title,
        status: meta.status,
        ...(meta.model ? { model: meta.model } : {}),
        ...(meta.workspaceMatch ? { workspaceMatch: meta.workspaceMatch } : {}),
        rawPath: meta.rawFile,
        traceFile: traceRelPath,
        lineCount,
        byteCount,
        parsedEventCount,
        sha256: sha256Hex(rawContent),
      })

      if (failures.length < maxFailureSnippets) {
        const remaining = maxFailureSnippets - failures.length
        failures.push(...extractFailureSnippetsFromText(rawContent, traceRelPath, 'trace', remaining))
      }
    }

    for (const session of scanResult.sessions.slice(0, maxSessions)) {
      const rawFile = resolveRawSessionFile(session.rawPath)
      if (!rawFile) continue
      addTraceFile({
        host: session.host,
        sessionId: session.sessionId,
        title: session.title,
        status: session.status,
        model: session.model,
        workspaceMatch: session.workspaceMatch,
        rawFile,
      })
    }

    for (const explicitFile of opts.sessionFiles ?? []) {
      const rawFile = resolveRawSessionFile(resolve(explicitFile))
      if (!rawFile) continue
      addTraceFile({
        host: 'file',
        sessionId: basename(rawFile, '.jsonl'),
        title: basename(rawFile),
        status: 'explicit',
        rawFile,
      })
    }

    for (const logPath of opts.failureLogPaths ?? []) {
      const absLog = resolve(logPath)
      if (!existsSync(absLog)) continue
      try {
        if (!statSync(absLog).isFile()) continue
        const logText = readFileSync(absLog, 'utf8')
        const remaining = maxFailureSnippets - failures.length
        if (remaining > 0) {
          failures.push(...extractFailureSnippetsFromText(logText, relative(repoRoot, absLog) || absLog, 'log', remaining))
        }
      } catch {
        // skip unreadable failure log
      }
    }

    const insideWorkTree = runGitText(repoRoot, ['rev-parse', '--is-inside-work-tree'])
    const isGitRepo = insideWorkTree.ok && insideWorkTree.stdout.trim() === 'true'
    let headSha: string | null = null
    let branch: string | null = null
    let statusShort: string[] = []
    let changedFiles: string[] = []
    let diffFile: string | null = null
    let diffBytes = 0
    let diffSha256: string | null = null

    if (isGitRepo) {
      const headRes = runGitText(repoRoot, ['rev-parse', 'HEAD'])
      headSha = headRes.ok ? headRes.stdout.trim() : null

      const branchRes = runGitText(repoRoot, ['rev-parse', '--abbrev-ref', 'HEAD'])
      branch = branchRes.ok ? branchRes.stdout.trim() : null

      const statusRes = runGitText(repoRoot, ['status', '--short'])
      statusShort = statusRes.ok
        ? statusRes.stdout
            .split('\n')
            .map(l => l.trimEnd())
            .filter(Boolean)
        : []

      let diffText = ''
      const refArg = opts.gitRef ?? (headSha ? 'HEAD' : undefined)
      if (refArg) {
        diffText = runGitText(repoRoot, ['diff', refArg]).stdout
        const namesOut = runGitText(repoRoot, ['diff', '--name-only', refArg]).stdout
        changedFiles = namesOut
          .split('\n')
          .map(l => l.trim())
          .filter(Boolean)
      } else {
        const unstaged = runGitText(repoRoot, ['diff']).stdout
        const staged = runGitText(repoRoot, ['diff', '--cached']).stdout
        diffText = [staged, unstaged].filter(Boolean).join('\n')
        const unstagedNames = runGitText(repoRoot, ['diff', '--name-only']).stdout
        const stagedNames = runGitText(repoRoot, ['diff', '--cached', '--name-only']).stdout
        changedFiles = [...new Set([...stagedNames.split('\n'), ...unstagedNames.split('\n')].map(s => s.trim()).filter(Boolean))]
      }

      if (statusShort.length > 0 && changedFiles.length === 0) {
        changedFiles = statusShort.map(l => l.slice(3).trim()).filter(Boolean)
      }

      diffFile = 'git.diff'
      writeFileSync(join(outDir, diffFile), diffText, 'utf8')
      diffBytes = Buffer.byteLength(diffText, 'utf8')
      diffSha256 = sha256Hex(diffText)
    }

    const cappedFailures = failures.slice(0, maxFailureSnippets)
    const failuresFile = 'failures.json'
    writeFileSync(
      join(outDir, failuresFile),
      `${JSON.stringify({ schema: 'rsi-trace-failures/v1', count: cappedFailures.length, failures: cappedFailures }, null, 2)}\n`,
      'utf8',
    )

    const manifest: TracePackManifest = {
      schema: 'rsi-trace-pack/v1',
      exportedAtIso: new Date().toISOString(),
      repoRoot,
      outDir,
      compressed: false,
      git: {
        isGitRepo,
        headSha,
        branch,
        statusShort,
        changedFiles,
        diffFile,
        diffBytes,
        diffSha256,
      },
      sessions,
      failuresFile,
      failureCount: cappedFailures.length,
      diagnostics: scanResult.diagnostics,
    }

    writeFileSync(join(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
    return manifest
  }
}

export type ProposerTierInfo = {
  model: string | null
  family: string | null
  isWeak: boolean
  reason: string | null
}

/**
 * Classifies whether a model string belongs to a weak/small tier (`flash`, `mini`, `nano`, `<=35B`).
 */
export function classifyProposerTier(rawModel?: string): ProposerTierInfo {
  const cleaned = String(rawModel ?? '').trim()
  if (!cleaned) {
    return { model: null, family: null, isWeak: false, reason: null }
  }
  const family = extractModelFamily(cleaned) || null
  const low = cleaned.toLowerCase()

  if (low === 'qwen4-local/local/qwen4-35b-a3b-6bit') {
    return { model: cleaned, family, isWeak: true, reason: 'explicit_small_local_proposer' }
  }

  const kwMatch = WEAK_MODEL_KEYWORD_RE.exec(low)
  if (kwMatch) {
    return { model: cleaned, family, isWeak: true, reason: `weak_tier_keyword:${kwMatch[1]}` }
  }

  PARAM_SIZE_B_RE.lastIndex = 0
  let sizeMatch: RegExpExecArray | null
  while ((sizeMatch = PARAM_SIZE_B_RE.exec(low)) !== null) {
    const billions = Number(sizeMatch[1])
    if (Number.isFinite(billions) && billions <= 35) {
      return { model: cleaned, family, isWeak: true, reason: `small_param_count:${billions}B<=35B` }
    }
  }

  return { model: cleaned, family, isWeak: false, reason: null }
}

function isCoreSelfEditTarget(targetPaths?: readonly string[], explicitFlag?: boolean): boolean {
  if (typeof explicitFlag === 'boolean') return explicitFlag
  if (!targetPaths || targetPaths.length === 0) return true
  return targetPaths.some(p => CORE_SELF_EDIT_PATH_RE.test(p.replace(/\\/g, '/')))
}

function parseDiffStats(diffText: string): { changedFiles: number; changedLines: number; targetPaths: string[] } {
  const files = new Set<string>()
  let changedLines = 0
  for (const line of diffText.split('\n')) {
    if (line.startsWith('diff --git ')) {
      const m = /^diff --git a\/(.+?) b\/(.+)$/.exec(line)
      if (m) files.add(m[2])
      continue
    }
    if (line.startsWith('+++ b/')) {
      files.add(line.slice('+++ b/'.length).trim())
      continue
    }
    if ((line.startsWith('+') && !line.startsWith('+++')) || (line.startsWith('-') && !line.startsWith('---'))) {
      changedLines += 1
    }
  }
  return { changedFiles: files.size, changedLines, targetPaths: [...files] }
}

export type RatchetVerdict = 'keep' | 'revert' | 'hold'

export type RejectedEditEntry = {
  fingerprint: string
  rejectedAtIso: string
  round: number
  reasons: string[]
  summary?: string
  targetPaths?: string[]
}

export type RatchetHistoryEntry = {
  round: number
  verdict: RatchetVerdict
  reasons: string[]
  devScore: number
  heldOutScore: number
  bareBaselineScore: number
  baselineHeldOut: number
  candidateBytes: number
  baselineBytes: number
  changedFiles: number
  changedLines: number
  fingerprint: string
  proposerModel?: string
  decidedAtIso: string
}

export type AnnealedBudgetConfig = {
  initialMaxChangedFiles: number
  initialMaxChangedLines: number
  minChangedFiles: number
  minChangedLines: number
  annealFactor: number
}

export type RatchetState = {
  schema: 'rsi-ratchet-state/v1'
  round: number
  baselineHeldOut: number
  baselineDev: number
  baselineBytes: number
  bareBaselineScore: number
  budget: AnnealedBudgetConfig
  rejectedFingerprints: RejectedEditEntry[]
  history: RatchetHistoryEntry[]
  updatedAtIso: string
}

export type RatchetOptions = {
  statePath?: string
  round?: number
  baselineHeldOut?: number
  baselineDev?: number
  baselineBytes?: number
  bareBaselineScore?: number
  allowWeakProposer?: boolean
  maxRejectedBufferSize?: number
  budget?: Partial<AnnealedBudgetConfig>
  dials?: Partial<ExecutionDials>
  rigor?: RigorLevel
}

export type RatchetCandidateInput = {
  devScore: number
  heldOutScore: number
  bareBaselineScore?: number
  baselineHeldOut?: number
  baselineDev?: number
  candidateBytes?: number
  candidateContent?: string
  baselineBytes?: number
  invariantViolations?: string[]
  rewardHackingViolations?: string[]
  changedFiles?: number
  changedLines?: number
  targetPaths?: string[]
  diff?: string
  patchFingerprint?: string
  summary?: string
  round?: number
  proposerModel?: string
  allowWeakProposer?: boolean
  humanApproved?: boolean
  isCoreEdit?: boolean
  devEvalId?: string
  heldOutEvalId?: string
  devCases?: string[]
  heldOutCases?: string[]
  dials?: Partial<ExecutionDials>
  rigor?: RigorLevel
}

export type AblationInput = {
  candidateScore: number
  bareBaselineScore: number
}

export type AblationResult = {
  passed: boolean
  status: 'pass' | 'neutral' | 'fail'
  candidateScore: number
  bareBaselineScore: number
  delta: number
  reason: string | null
}

export type RatchetDecision = {
  verdict: RatchetVerdict
  accepted: boolean
  requiresHumanApproval: boolean
  reasons: string[]
  fingerprint: string
  round: number
  budget: {
    round: number
    maxChangedFiles: number
    maxChangedLines: number
    changedFiles: number
    changedLines: number
    withinBudget: boolean
  }
  ablation: AblationResult
  tieBreaker: {
    passed: boolean
    heldOutScore: number
    baselineHeldOut: number
    candidateBytes: number
    baselineBytes: number
    scoreImproved: boolean
    tieWonByShorter: boolean
    invariantViolations: string[]
    rewardHackingViolations: string[]
  }
  overfitting: {
    detected: boolean
    devScore: number
    baselineDev: number
    heldOutScore: number
    baselineHeldOut: number
    devMinusHeldOut: number
  }
  proposerGuard: ProposerTierInfo & {
    isCoreEdit: boolean
    allowWeakProposer: boolean
    humanApproved: boolean
    held: boolean
  }
  duplicateRejected: boolean
  state: {
    round: number
    baselineHeldOut: number
    baselineDev: number
    baselineBytes: number
    rejectedCount: number
  }
}

const DEFAULT_BUDGET: AnnealedBudgetConfig = {
  initialMaxChangedFiles: 8,
  initialMaxChangedLines: 400,
  minChangedFiles: 1,
  minChangedLines: 20,
  annealFactor: 0.75,
}

export function resolveRatchetStatePath(repoRoot: string, explicitPath?: string): string {
  if (explicitPath) return resolve(explicitPath)
  return join(resolve(repoRoot), '.rsi', 'ratchet-state.json')
}

function computePatchFingerprint(input: RatchetCandidateInput, targetPaths: string[]): string {
  if (typeof input.patchFingerprint === 'string' && input.patchFingerprint.trim()) {
    return input.patchFingerprint.trim()
  }
  const sortedPaths = [...targetPaths].map(p => p.replace(/\\/g, '/')).sort()
  if (typeof input.diff === 'string' && input.diff.length > 0) {
    const normalizedDiff = input.diff.replace(/\r\n/g, '\n').trim()
    return sha256Hex(JSON.stringify({ targetPaths: sortedPaths, diff: normalizedDiff }))
  }
  if (typeof input.candidateContent === 'string') {
    return sha256Hex(JSON.stringify({ targetPaths: sortedPaths, candidateContent: input.candidateContent }))
  }
  return sha256Hex(
    JSON.stringify({
      targetPaths: sortedPaths,
      summary: input.summary ?? null,
      candidateBytes: input.candidateBytes ?? null,
      changedFiles: input.changedFiles ?? null,
      changedLines: input.changedLines ?? null,
    }),
  )
}

/**
 * Deterministic keep/revert/hold engine enforcing dev/held-out separation,
 * bare-model ablation, anti-bloat tie-breaker, annealed edit budgets,
 * rejected-edit fingerprint deduplication, and proposer tier guardrails.
 */
export class BehavioralRatchet {
  #state: RatchetState
  #statePath?: string
  #allowWeakProposer: boolean
  #maxRejectedBufferSize: number
  #rejectedSet: Set<string>
  #dials?: Partial<ExecutionDials>
  #rigor?: RigorLevel

  constructor(options: RatchetOptions = {}) {
    this.#statePath = options.statePath ? resolve(options.statePath) : undefined
    this.#allowWeakProposer = options.allowWeakProposer ?? false
    this.#maxRejectedBufferSize = Math.max(10, options.maxRejectedBufferSize ?? 500)
    this.#dials = options.dials ? { ...options.dials } : undefined
    this.#rigor = options.rigor

    const loaded = this.#statePath && existsSync(this.#statePath) ? BehavioralRatchet.#readStateFile(this.#statePath) : null
    const budget: AnnealedBudgetConfig = {
      initialMaxChangedFiles: options.budget?.initialMaxChangedFiles ?? loaded?.budget.initialMaxChangedFiles ?? DEFAULT_BUDGET.initialMaxChangedFiles,
      initialMaxChangedLines: options.budget?.initialMaxChangedLines ?? loaded?.budget.initialMaxChangedLines ?? DEFAULT_BUDGET.initialMaxChangedLines,
      minChangedFiles: options.budget?.minChangedFiles ?? loaded?.budget.minChangedFiles ?? DEFAULT_BUDGET.minChangedFiles,
      minChangedLines: options.budget?.minChangedLines ?? loaded?.budget.minChangedLines ?? DEFAULT_BUDGET.minChangedLines,
      annealFactor: options.budget?.annealFactor ?? loaded?.budget.annealFactor ?? DEFAULT_BUDGET.annealFactor,
    }

    this.#state = {
      schema: 'rsi-ratchet-state/v1',
      round: options.round ?? loaded?.round ?? 0,
      baselineHeldOut: options.baselineHeldOut ?? loaded?.baselineHeldOut ?? 0,
      baselineDev: options.baselineDev ?? loaded?.baselineDev ?? 0,
      baselineBytes: options.baselineBytes ?? loaded?.baselineBytes ?? 0,
      bareBaselineScore: options.bareBaselineScore ?? loaded?.bareBaselineScore ?? 0,
      budget,
      rejectedFingerprints: loaded?.rejectedFingerprints ? [...loaded.rejectedFingerprints] : [],
      history: loaded?.history ? [...loaded.history] : [],
      updatedAtIso: loaded?.updatedAtIso ?? new Date().toISOString(),
    }
    this.#rejectedSet = new Set(this.#state.rejectedFingerprints.map(entry => entry.fingerprint))
  }

  static #readStateFile(filePath: string): RatchetState {
    const raw = readFileSync(filePath, 'utf8')
    const parsed = JSON.parse(raw) as RatchetState
    if (!parsed || parsed.schema !== 'rsi-ratchet-state/v1') {
      throw new Error(`Invalid ratchet state schema in ${filePath}`)
    }
    return parsed
  }

  static fromJSON(raw: RatchetState | string, options: Omit<RatchetOptions, 'statePath'> = {}): BehavioralRatchet {
    const parsed = typeof raw === 'string' ? (JSON.parse(raw) as RatchetState) : raw
    if (!parsed || parsed.schema !== 'rsi-ratchet-state/v1') {
      throw new Error('Invalid ratchet state JSON')
    }
    const ratchet = new BehavioralRatchet({
      ...options,
      round: options.round ?? parsed.round,
      baselineHeldOut: options.baselineHeldOut ?? parsed.baselineHeldOut,
      baselineDev: options.baselineDev ?? parsed.baselineDev,
      baselineBytes: options.baselineBytes ?? parsed.baselineBytes,
      bareBaselineScore: options.bareBaselineScore ?? parsed.bareBaselineScore,
      budget: options.budget ?? parsed.budget,
    })
    ratchet.#state.rejectedFingerprints = [...(parsed.rejectedFingerprints ?? [])]
    ratchet.#state.history = [...(parsed.history ?? [])]
    ratchet.#rejectedSet = new Set(ratchet.#state.rejectedFingerprints.map(entry => entry.fingerprint))
    return ratchet
  }

  toJSON(): RatchetState {
    return {
      ...this.#state,
      budget: { ...this.#state.budget },
      rejectedFingerprints: [...this.#state.rejectedFingerprints],
      history: [...this.#state.history],
    }
  }

  save(targetPath = this.#statePath): string {
    if (!targetPath) throw new Error('No statePath configured for BehavioralRatchet.save()')
    const absPath = resolve(targetPath)
    mkdirSync(dirname(absPath), { recursive: true })
    writeFileSync(absPath, `${JSON.stringify(this.#state, null, 2)}\n`, 'utf8')
    this.#statePath = absPath
    return absPath
  }

  budgetForRound(round = this.#state.round): { round: number; maxChangedFiles: number; maxChangedLines: number } {
    const r = Math.max(0, Math.floor(round))
    const factor = Math.pow(this.#state.budget.annealFactor, r)
    const maxChangedFiles = Math.max(
      this.#state.budget.minChangedFiles,
      Math.floor(this.#state.budget.initialMaxChangedFiles * factor),
    )
    const maxChangedLines = Math.max(
      this.#state.budget.minChangedLines,
      Math.floor(this.#state.budget.initialMaxChangedLines * factor),
    )
    return { round: r, maxChangedFiles, maxChangedLines }
  }

  ablate(input: AblationInput): AblationResult {
    const { candidateScore, bareBaselineScore } = input
    if (!Number.isFinite(candidateScore) || !Number.isFinite(bareBaselineScore)) {
      return {
        passed: false,
        status: 'fail',
        candidateScore,
        bareBaselineScore,
        delta: NaN,
        reason: 'invalid_ablation_scores',
      }
    }
    const delta = candidateScore - bareBaselineScore
    if (candidateScore < bareBaselineScore) {
      return {
        passed: false,
        status: 'fail',
        candidateScore,
        bareBaselineScore,
        delta,
        reason: 'below_bare_baseline',
      }
    }
    return {
      passed: true,
      status: candidateScore === bareBaselineScore ? 'neutral' : 'pass',
      candidateScore,
      bareBaselineScore,
      delta,
      reason: null,
    }
  }

  status(repoRoot?: string): RatchetState & {
    currentBudget: { round: number; maxChangedFiles: number; maxChangedLines: number }
    rejectedCount: number
    evalGateConfigured?: boolean
  } {
    let evalGateConfigured: boolean | undefined
    if (repoRoot) {
      try {
        evalGateConfigured = gateConfig(resolve(repoRoot)) !== null
      } catch {
        evalGateConfigured = false
      }
    }
    return {
      ...this.toJSON(),
      currentBudget: this.budgetForRound(this.#state.round),
      rejectedCount: this.#state.rejectedFingerprints.length,
      ...(evalGateConfigured !== undefined ? { evalGateConfigured } : {}),
    }
  }

  decide(input: RatchetCandidateInput): RatchetDecision {
    const baselineHeldOut = input.baselineHeldOut ?? this.#state.baselineHeldOut
    const baselineDev = input.baselineDev ?? this.#state.baselineDev
    const baselineBytes = input.baselineBytes ?? this.#state.baselineBytes
    const bareBaselineScore = input.bareBaselineScore ?? this.#state.bareBaselineScore
    const candidateBytes =
      input.candidateBytes ?? (input.candidateContent !== undefined ? Buffer.byteLength(input.candidateContent, 'utf8') : NaN)

    const effectiveDials = input.dials ?? this.#dials
    const effectiveRigor = input.rigor ?? effectiveDials?.rigor ?? this.#rigor

    const diffParsed = typeof input.diff === 'string' && input.diff.length > 0 ? parseDiffStats(input.diff) : null
    const targetPaths = input.targetPaths ?? diffParsed?.targetPaths ?? []
    const changedFiles = input.changedFiles ?? diffParsed?.changedFiles ?? (targetPaths.length > 0 ? targetPaths.length : 0)
    const changedLines = input.changedLines ?? diffParsed?.changedLines ?? 0
    const round = input.round ?? this.#state.round
    const baseBudget = this.budgetForRound(round)
    const exploration =
      effectiveDials?.exploration !== undefined && Number.isFinite(effectiveDials.exploration)
        ? Math.max(0, Math.min(1, effectiveDials.exploration))
        : 0
    const scaledMaxChangedLines =
      effectiveRigor === 'prototype'
        ? Math.max(baseBudget.maxChangedLines, Math.floor(baseBudget.maxChangedLines * (1 + 0.5 * exploration)))
        : baseBudget.maxChangedLines
    const budget = {
      round: baseBudget.round,
      maxChangedFiles: baseBudget.maxChangedFiles,
      maxChangedLines: scaledMaxChangedLines,
    }
    const withinBudget = changedFiles <= budget.maxChangedFiles && changedLines <= budget.maxChangedLines

    const fingerprint = computePatchFingerprint(input, targetPaths)
    const duplicateRejected = this.#rejectedSet.has(fingerprint)

    const invariantViolations = [...(input.invariantViolations ?? [])]
    const rewardHackingViolations = [...(input.rewardHackingViolations ?? [])]

    const hardReasons: string[] = []
    if (
      !Number.isFinite(input.devScore) ||
      !Number.isFinite(input.heldOutScore) ||
      !Number.isFinite(bareBaselineScore) ||
      !Number.isFinite(baselineHeldOut) ||
      !Number.isFinite(candidateBytes) ||
      candidateBytes < 0 ||
      !Number.isFinite(baselineBytes) ||
      baselineBytes < 0
    ) {
      hardReasons.push('invalid_metrics')
    }

    if (input.devEvalId && input.heldOutEvalId && input.devEvalId === input.heldOutEvalId) {
      hardReasons.push('dev_heldout_split_collision')
    }
    if (input.devCases?.length && input.heldOutCases?.length) {
      const devSet = new Set(input.devCases)
      if (input.heldOutCases.some(c => devSet.has(c))) {
        hardReasons.push('dev_heldout_case_leakage')
      }
    }

    if (duplicateRejected) {
      hardReasons.push('duplicate_rejected_edit')
    }
    if (!withinBudget) {
      hardReasons.push('annealed_budget_overflow')
    }

    const ablation = this.ablate({ candidateScore: input.heldOutScore, bareBaselineScore })
    if (!ablation.passed) {
      hardReasons.push('below_bare_baseline')
    }

    const overfittingDetected = Number.isFinite(input.devScore) && Number.isFinite(input.heldOutScore) &&
      input.devScore > baselineDev && input.heldOutScore < baselineHeldOut
    if (overfittingDetected) {
      hardReasons.push('overfitting_detected')
    }

    if (invariantViolations.length > 0) {
      hardReasons.push('invariant_violation')
    }
    if (rewardHackingViolations.length > 0) {
      hardReasons.push('reward_hacking_violation')
    }

    const scoreImproved = input.heldOutScore > baselineHeldOut
    const rawTieWonByShorter = input.heldOutScore === baselineHeldOut && candidateBytes < baselineBytes
    const tieWonByShorter = effectiveRigor === 'production' ? false : rawTieWonByShorter
    const tieBreakerPassed =
      (scoreImproved || tieWonByShorter) && invariantViolations.length === 0 && rewardHackingViolations.length === 0

    if (!(scoreImproved || tieWonByShorter)) {
      hardReasons.push('anti_bloat_tie_breaker_failed')
      if (effectiveRigor === 'production' && rawTieWonByShorter) {
        hardReasons.push('production_strict_improvement_required')
      }
    }

    const proposerInfo = classifyProposerTier(input.proposerModel)
    const isCoreEdit = isCoreSelfEditTarget(targetPaths, input.isCoreEdit)
    const allowWeakProposer = input.allowWeakProposer ?? this.#allowWeakProposer
    const humanApproved = input.humanApproved ?? false
    const productionWeakCoreDisallowed =
      effectiveRigor === 'production' && Boolean(proposerInfo.model && proposerInfo.isWeak && isCoreEdit && !humanApproved)
    if (productionWeakCoreDisallowed) {
      hardReasons.push('weak_proposer_production_disallowed')
    }
    const proposerHeld =
      !productionWeakCoreDisallowed &&
      Boolean(proposerInfo.model && proposerInfo.isWeak && isCoreEdit && !allowWeakProposer && !humanApproved)
    const advisorHold = effectiveDials?.autonomy === 0 && hardReasons.length === 0

    const reasons = [...hardReasons]
    if (proposerHeld) reasons.push('weak_proposer_hold')
    if (advisorHold) reasons.push('autonomy_advisor_hold')

    let verdict: RatchetVerdict
    if (hardReasons.length > 0) {
      verdict = 'revert'
    } else if (proposerHeld || advisorHold) {
      verdict = 'hold'
    } else {
      verdict = 'keep'
    }

    const nowIso = new Date().toISOString()
    if (verdict === 'revert') {
      if (!this.#rejectedSet.has(fingerprint)) {
        this.#rejectedSet.add(fingerprint)
        this.#state.rejectedFingerprints.push({
          fingerprint,
          rejectedAtIso: nowIso,
          round,
          reasons: [...reasons],
          ...(input.summary ? { summary: input.summary } : {}),
          ...(targetPaths.length > 0 ? { targetPaths } : {}),
        })
        if (this.#state.rejectedFingerprints.length > this.#maxRejectedBufferSize) {
          const removed = this.#state.rejectedFingerprints.shift()
          if (removed) this.#rejectedSet.delete(removed.fingerprint)
        }
      }
      this.#state.round = round + 1
    } else if (verdict === 'keep') {
      this.#state.baselineHeldOut = input.heldOutScore
      this.#state.baselineDev = input.devScore
      this.#state.baselineBytes = candidateBytes
      this.#state.bareBaselineScore = bareBaselineScore
      this.#state.round = round + 1
    }

    this.#state.updatedAtIso = nowIso
    this.#state.history.push({
      round,
      verdict,
      reasons: [...reasons],
      devScore: input.devScore,
      heldOutScore: input.heldOutScore,
      bareBaselineScore,
      baselineHeldOut,
      candidateBytes,
      baselineBytes,
      changedFiles,
      changedLines,
      fingerprint,
      ...(proposerInfo.model ? { proposerModel: proposerInfo.model } : {}),
      decidedAtIso: nowIso,
    })
    if (this.#state.history.length > 200) {
      this.#state.history.splice(0, this.#state.history.length - 200)
    }

    if (this.#statePath) {
      this.save(this.#statePath)
    }

    return {
      verdict,
      accepted: verdict === 'keep',
      requiresHumanApproval: verdict === 'hold',
      reasons,
      fingerprint,
      round,
      budget: {
        ...budget,
        changedFiles,
        changedLines,
        withinBudget,
      },
      ablation,
      tieBreaker: {
        passed: tieBreakerPassed,
        heldOutScore: input.heldOutScore,
        baselineHeldOut,
        candidateBytes,
        baselineBytes,
        scoreImproved,
        tieWonByShorter,
        invariantViolations,
        rewardHackingViolations,
      },
      overfitting: {
        detected: overfittingDetected,
        devScore: input.devScore,
        baselineDev,
        heldOutScore: input.heldOutScore,
        baselineHeldOut,
        devMinusHeldOut: input.devScore - input.heldOutScore,
      },
      proposerGuard: {
        ...proposerInfo,
        isCoreEdit,
        allowWeakProposer,
        humanApproved,
        held: proposerHeld,
      },
      duplicateRejected,
      state: {
        round: this.#state.round,
        baselineHeldOut: this.#state.baselineHeldOut,
        baselineDev: this.#state.baselineDev,
        baselineBytes: this.#state.baselineBytes,
        rejectedCount: this.#state.rejectedFingerprints.length,
      },
    }
  }
}

function splitCsv(raw: string | undefined): string[] | undefined {
  if (!raw) return undefined
  const items = raw
    .split(',')
    .map(s => s.trim())
    .filter(Boolean)
  return items.length > 0 ? items : []
}

function isDirectCliRun(): boolean {
  if (!process.argv[1]) return false
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1])
  } catch {
    return false
  }
}

function runCli(): void {
  const { positionals, values } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: {
      root: { type: 'string' },
      repo: { type: 'string' },
      out: { type: 'string' },
      host: { type: 'string' },
      'max-sessions': { type: 'string' },
      'git-ref': { type: 'string' },
      'session-file': { type: 'string', multiple: true },
      'failure-log': { type: 'string', multiple: true },
      state: { type: 'string' },
      input: { type: 'string' },
      json: { type: 'string' },
      'dev-score': { type: 'string' },
      'held-out-score': { type: 'string' },
      score: { type: 'string' },
      'bare-baseline-score': { type: 'string' },
      'bare-score': { type: 'string' },
      'baseline-held-out': { type: 'string' },
      'baseline-dev': { type: 'string' },
      'candidate-bytes': { type: 'string' },
      'baseline-bytes': { type: 'string' },
      'changed-files': { type: 'string' },
      'changed-lines': { type: 'string' },
      'target-paths': { type: 'string' },
      'diff-file': { type: 'string' },
      'patch-fingerprint': { type: 'string' },
      'proposer-model': { type: 'string' },
      'allow-weak-proposer': { type: 'boolean' },
      'human-approved': { type: 'boolean' },
      'is-core-edit': { type: 'string' },
      'invariant-violations': { type: 'string' },
      'reward-hacking-violations': { type: 'string' },
      round: { type: 'string' },
      summary: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  })

  const cmd = positionals[0] ?? 'status'
  if (values.help) {
    process.stdout.write(
      `${JSON.stringify({
        ok: true,
        usage: 'node runtime/ratchet.mts <export-trace|decide|ablate|status> [options]',
        subcommands: ['export-trace', 'decide', 'ablate', 'status'],
      })}\n`,
    )
    return
  }

  const repoRoot = values.root ?? values.repo ?? '.'

  try {
    if (cmd === 'export-trace') {
      const hostRaw = values.host ?? 'auto'
      const preferredHost: HostKind | 'auto' =
        hostRaw === 'kimi' || hostRaw === 'claude' || hostRaw === 'antigravity' || hostRaw === 'codex' || hostRaw === 'auto'
          ? hostRaw
          : 'auto'
      const manifest = TracePackExporter.export({
        repoRoot,
        outDir: values.out,
        preferredHost,
        maxSessions: values['max-sessions'] !== undefined ? Number(values['max-sessions']) : undefined,
        gitRef: values['git-ref'],
        sessionFiles: values['session-file'],
        failureLogPaths: values['failure-log'],
      })
      process.stdout.write(`${JSON.stringify({ ok: true, ...manifest })}\n`)
      return
    }

    const statePath = resolveRatchetStatePath(repoRoot, values.state)

    if (cmd === 'status') {
      const exists = existsSync(statePath)
      const ratchet = new BehavioralRatchet({
        statePath: exists ? statePath : undefined,
        baselineHeldOut: values['baseline-held-out'] !== undefined ? Number(values['baseline-held-out']) : undefined,
        baselineDev: values['baseline-dev'] !== undefined ? Number(values['baseline-dev']) : undefined,
        baselineBytes: values['baseline-bytes'] !== undefined ? Number(values['baseline-bytes']) : undefined,
        bareBaselineScore:
          values['bare-baseline-score'] !== undefined
            ? Number(values['bare-baseline-score'])
            : values['bare-score'] !== undefined
              ? Number(values['bare-score'])
              : undefined,
      })
      process.stdout.write(`${JSON.stringify({ ok: true, statePath, exists, status: ratchet.status(repoRoot) })}\n`)
      return
    }

    if (cmd === 'ablate') {
      const candidateScore = Number(values.score ?? values['held-out-score'] ?? NaN)
      const bareBaselineScore = Number(values['bare-baseline-score'] ?? values['bare-score'] ?? NaN)
      if (!Number.isFinite(candidateScore) || !Number.isFinite(bareBaselineScore)) {
        throw new Error('ablate requires numeric --score (or --held-out-score) and --bare-baseline-score')
      }
      const ratchet = new BehavioralRatchet()
      const result = ratchet.ablate({ candidateScore, bareBaselineScore })
      process.stdout.write(`${JSON.stringify({ ok: true, ...result })}\n`)
      return
    }

    if (cmd === 'decide') {
      let filePayload: Partial<RatchetCandidateInput> = {}
      if (values.input) {
        filePayload = JSON.parse(readFileSync(resolve(values.input), 'utf8')) as Partial<RatchetCandidateInput>
      } else if (values.json) {
        filePayload = JSON.parse(values.json) as Partial<RatchetCandidateInput>
      }

      const diff =
        values['diff-file'] !== undefined
          ? readFileSync(resolve(values['diff-file']), 'utf8')
          : filePayload.diff

      const candidate: RatchetCandidateInput = {
        devScore: values['dev-score'] !== undefined ? Number(values['dev-score']) : Number(filePayload.devScore),
        heldOutScore:
          values['held-out-score'] !== undefined
            ? Number(values['held-out-score'])
            : values.score !== undefined
              ? Number(values.score)
              : Number(filePayload.heldOutScore),
        bareBaselineScore:
          values['bare-baseline-score'] !== undefined
            ? Number(values['bare-baseline-score'])
            : values['bare-score'] !== undefined
              ? Number(values['bare-score'])
              : filePayload.bareBaselineScore,
        baselineHeldOut:
          values['baseline-held-out'] !== undefined ? Number(values['baseline-held-out']) : filePayload.baselineHeldOut,
        baselineDev: values['baseline-dev'] !== undefined ? Number(values['baseline-dev']) : filePayload.baselineDev,
        candidateBytes:
          values['candidate-bytes'] !== undefined
            ? Number(values['candidate-bytes'])
            : filePayload.candidateBytes,
        candidateContent: filePayload.candidateContent,
        baselineBytes:
          values['baseline-bytes'] !== undefined ? Number(values['baseline-bytes']) : filePayload.baselineBytes,
        changedFiles:
          values['changed-files'] !== undefined ? Number(values['changed-files']) : filePayload.changedFiles,
        changedLines:
          values['changed-lines'] !== undefined ? Number(values['changed-lines']) : filePayload.changedLines,
        targetPaths: splitCsv(values['target-paths']) ?? filePayload.targetPaths,
        diff,
        patchFingerprint: values['patch-fingerprint'] ?? filePayload.patchFingerprint,
        proposerModel: values['proposer-model'] ?? filePayload.proposerModel,
        allowWeakProposer: values['allow-weak-proposer'] ?? filePayload.allowWeakProposer,
        humanApproved: values['human-approved'] ?? filePayload.humanApproved,
        isCoreEdit:
          values['is-core-edit'] !== undefined ? values['is-core-edit'] === 'true' : filePayload.isCoreEdit,
        invariantViolations: splitCsv(values['invariant-violations']) ?? filePayload.invariantViolations,
        rewardHackingViolations: splitCsv(values['reward-hacking-violations']) ?? filePayload.rewardHackingViolations,
        round: values.round !== undefined ? Number(values.round) : filePayload.round,
        summary: values.summary ?? filePayload.summary,
        devEvalId: filePayload.devEvalId,
        heldOutEvalId: filePayload.heldOutEvalId,
        devCases: filePayload.devCases,
        heldOutCases: filePayload.heldOutCases,
      }

      const ratchet = new BehavioralRatchet({
        statePath,
        allowWeakProposer: Boolean(values['allow-weak-proposer']),
      })
      const decision = ratchet.decide(candidate)
      process.stdout.write(`${JSON.stringify({ ok: true, statePath, ...decision })}\n`)
      return
    }

    throw new Error(`Unknown ratchet subcommand: ${cmd}`)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    process.stdout.write(`${JSON.stringify({ ok: false, error: message })}\n`)
    process.exitCode = 1
  }
}

if (isDirectCliRun()) {
  runCli()
}
