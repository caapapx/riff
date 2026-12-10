import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { SharedBlackboard, resolveBlackboardPath } from './blackboard.mts'
import { DEFAULT_IMMUTABLE_PATHS, ImmutableLockGuard } from './driver.mts'

export type HookEventName =
  | 'Stop'
  | 'SessionEnd'
  | 'PreCompact'
  | 'SessionStart'
  | 'PostToolUseFailure'
  | 'PreToolUse'

export type HookPayload = {
  hook_event_name?: string
  session_id?: string
  cwd?: string
  source?: string
  prompt?: string
  task_id?: string
  agent_id?: string
  tool_name?: string
  tool_input?: Record<string, unknown> | string
  error?: string
  last_assistant_message?: string
  event_id?: string
  tool_use_id?: string
}

export type HookEvalOptions = {
  repoRoot?: string
  blackboardDb?: string
  wakeupSignalPath?: string
  immutablePaths?: readonly string[]
  nowIso?: string
}

export type HookEvalResult = {
  exitCode: number
  event: string | null
  output: Record<string, unknown>
  blocked: boolean
  wakeupTriggered: boolean
  issueId?: string
  reason?: string
}

const MAX_BRIEF_CHARS = 2400
const MAX_STDIN_BYTES = 1_000_000

const FILE_WRITE_TOOLS = new Set([
  'write',
  'edit',
  'multiedit',
  'notebookedit',
  'write_file',
  'edit_file',
  'create_file',
  'delete_file',
  'remove_file',
  'apply_patch',
  'replace_file_content',
  'multi_replace_file_content',
])

const SHELL_TOOLS = new Set(['bash', 'run_command', 'shell', 'execute_command'])

const INLINE_WRITE_SCRIPT_RE =
  /(?:\bwriteFileSync\b|\bwriteFile\b|\bappendFileSync\b|\bappendFile\b|\bwrite_text\b|\bwrite_bytes\b|\bunlinkSync\b|\brmSync\b|\brenameSync\b|\bos\.(?:remove|unlink|rename)\b|\bshutil\.(?:rmtree|move|copy)\b|\bopen\s*\([^)]*['"][wa+]['"])/i

function resolveGitCommonDir(repoRoot: string): string {
  const safeRoot = existsSync(repoRoot) ? repoRoot : process.cwd()
  try {
    const rawCommon = execFileSync('git', ['rev-parse', '--git-common-dir'], {
      cwd: safeRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
    if (rawCommon) {
      return isAbsolute(rawCommon) ? rawCommon : resolve(safeRoot, rawCommon)
    }
  } catch {
    // Fall back to <repoRoot>/.git when not inside a git worktree
  }
  return join(resolve(repoRoot), '.git')
}

export function resolveWakeupSignalPath(repoRoot: string, explicitPath?: string): string {
  if (explicitPath && explicitPath.trim()) {
    const raw = explicitPath.trim()
    return isAbsolute(raw) ? raw : resolve(repoRoot, raw)
  }
  return join(resolveGitCommonDir(repoRoot), 'rsi-wakeup.json')
}

export function redactHookText(text: unknown, maxLen = 500): string {
  if (text === null || text === undefined) return ''
  let out = typeof text === 'string' ? text : String(text)
  if (!out) return ''

  out = out.replace(
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    '[REDACTED_PRIVATE_KEY]',
  )
  out = out.replace(/\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [REDACTED]')
  out = out.replace(/([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^:@\s/]+):([^@\s/]+)@/g, '$1[REDACTED]:[REDACTED]@')
  out = out.replace(/\b(sk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{16,})\b/g, '[REDACTED_TOKEN]')
  out = out.replace(/\b(gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,})\b/g, '[REDACTED_TOKEN]')
  out = out.replace(/\b(AKIA[0-9A-Z]{16}|ASIA[0-9A-Z]{16})\b/g, '[REDACTED_KEY]')
  out = out.replace(/\b(xox[baprs]-[A-Za-z0-9-]{10,})\b/g, '[REDACTED_TOKEN]')
  out = out.replace(/\b(AIza[0-9A-Za-z_-]{20,})\b/g, '[REDACTED_KEY]')
  out = out.replace(
    /(\b(?:api[_-]?key|secret|token|password|passwd|pwd|auth[_-]?token|access[_-]?key|private[_-]?key|client[_-]?secret)\b\s*[:=]\s*)(["']?)([^\s"',;}{]{4,})\2/gi,
    '$1$2[REDACTED]$2',
  )

  out = out.replace(/\s+/g, ' ').trim()
  if (maxLen > 0 && out.length > maxLen) {
    return maxLen <= 3 ? out.slice(0, maxLen) : `${out.slice(0, maxLen - 3)}...`
  }
  return out
}

function readJsonRecord(filePath: string): Record<string, unknown> | null {
  if (!existsSync(filePath)) return null
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'))
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
  } catch {
    // Fail soft on malformed optional metadata files
  }
  return null
}

function stringList(raw: unknown, limit = 8): string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  for (const item of raw) {
    const text = redactHookText(item, 140)
    if (!text) continue
    out.push(text)
    if (out.length >= limit) break
  }
  return out
}

export function buildCompactRecoveryBrief(repoRoot: string, bb: SharedBlackboard, taskId?: string): string {
  const root = resolve(repoRoot || '.')
  const intent = readJsonRecord(join(root, '.rsi', 'intent.json'))
  const dials = readJsonRecord(join(root, '.rsi', 'dials.json'))
  const backlog = readJsonRecord(join(root, '.rsi', 'backlog.json'))

  const invariants = bb.queryEntries({ kind: 'invariant', limit: 8 })
  const assignments = bb.queryEntries({ kind: 'assignment', limit: 8 })
  const openIssues = bb.listIssues({ status: 'open', limit: 6 })
  const activeGrants = bb.listGrants({ status: 'active', limit: 4 })

  const lines: string[] = []
  lines.push(taskId ? `[RSI Recovery Brief] task=${redactHookText(taskId, 80)}` : '[RSI Recovery Brief]')

  if (intent) {
    const title = redactHookText(intent.title ?? '', 120)
    const summary = redactHookText(intent.summary ?? '', 260)
    if (title || summary) {
      lines.push(`Intent: ${[title, summary].filter(Boolean).join(' — ')}`)
    }
  }

  let matchedTask: Record<string, unknown> | null = null
  const candidateLists: unknown[] = [intent?.tasks, backlog?.tasks]
  for (const list of candidateLists) {
    if (!Array.isArray(list)) continue
    for (const item of list) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue
      const rec = item as Record<string, unknown>
      const idVal = String(rec.taskId ?? rec.id ?? '').trim()
      if (taskId && idVal === taskId) {
        matchedTask = rec
        break
      }
      if (!matchedTask && String(rec.status ?? 'open') === 'open') {
        matchedTask = rec
      }
    }
    if (matchedTask && taskId) break
  }

  const matchedAssignment = assignments.find(entry => {
    const tid = String(entry.payload.taskId ?? entry.payload.id ?? '').trim()
    return taskId ? tid === taskId : true
  })

  if (matchedTask) {
    const goal = redactHookText(matchedTask.goal ?? '', 200)
    const owns = stringList(matchedTask.owns, 8)
    const mustNotTouch = stringList(matchedTask.mustNotTouch, 6)
    if (goal) lines.push(`Task Goal: ${goal}`)
    if (owns.length > 0) lines.push(`Owns: ${owns.join(', ')}`)
    if (mustNotTouch.length > 0) lines.push(`MustNotTouch: ${mustNotTouch.join(', ')}`)
  } else if (matchedAssignment) {
    const goal = redactHookText(matchedAssignment.payload.goal ?? matchedAssignment.payload.summary ?? '', 200)
    const owns = stringList(matchedAssignment.payload.owns, 8)
    if (goal) lines.push(`Assignment: ${goal}`)
    if (owns.length > 0) lines.push(`Owns: ${owns.join(', ')}`)
  }

  if (intent) {
    const suggestedOwns = stringList(intent.suggested_owns, 6)
    const mustNotTouch = stringList(intent.must_not_touch, 6)
    const anchors = stringList(intent.taste_anchors, 4)
    const anti = stringList(intent.taste_anti_examples, 4)
    if (!matchedTask && suggestedOwns.length > 0) lines.push(`SuggestedOwns: ${suggestedOwns.join(', ')}`)
    if (mustNotTouch.length > 0) lines.push(`IntentMustNotTouch: ${mustNotTouch.join(', ')}`)
    if (anchors.length > 0) lines.push(`TasteAnchors: ${anchors.join(' | ')}`)
    if (anti.length > 0) lines.push(`TasteAntiExamples: ${anti.join(' | ')}`)
  }

  if (dials) {
    const parts: string[] = []
    if (dials.autonomy !== undefined) parts.push(`autonomy=${String(dials.autonomy)}`)
    if (dials.rigor !== undefined) parts.push(`rigor=${String(dials.rigor)}`)
    if (dials.taste_anchor !== undefined) parts.push(`taste=${String(dials.taste_anchor)}`)
    if (dials.branching_k !== undefined) parts.push(`k=${String(dials.branching_k)}`)
    if (parts.length > 0) lines.push(`Dials: ${parts.join(' ')}`)
  }

  lines.push(`Immutable: .rsi/lock.json, ${DEFAULT_IMMUTABLE_PATHS.join(', ')}`)

  if (invariants.length > 0) {
    const invTexts = invariants
      .map(inv => redactHookText(inv.payload.rule ?? inv.payload.summary ?? inv.payload.text ?? inv.topic, 140))
      .filter(Boolean)
    if (invTexts.length > 0) {
      lines.push(`Invariants: ${invTexts.join(' ; ')}`)
    }
  }

  if (activeGrants.length > 0) {
    const grantTexts = activeGrants.map(
      g => `${g.scope}[${g.allowedActions.join(',')}]${g.forbiddenTargets.length ? `!{${g.forbiddenTargets.join(',')}}` : ''}`,
    )
    lines.push(`ActiveGrants: ${grantTexts.join(' ; ')}`)
  }

  if (openIssues.length > 0) {
    const issueTexts = openIssues.map(issue => `[${issue.id}] ${redactHookText(issue.summary, 100)}`)
    lines.push(`OpenIssues(${openIssues.length}): ${issueTexts.join(' ; ')}`)
  }

  const rawBrief = lines.join('\n')
  if (rawBrief.length <= MAX_BRIEF_CHARS) return rawBrief
  return `${rawBrief.slice(0, MAX_BRIEF_CHARS - 3)}...`
}

function writeAtomicJson(filePath: string, data: Record<string, unknown>): void {
  mkdirSync(dirname(filePath), { recursive: true })
  const tmpPath = join(dirname(filePath), `.rsi-tmp-${process.pid}-${randomUUID().slice(0, 8)}.json`)
  writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
  renameSync(tmpPath, filePath)
}

function realpathPrefixNormalize(repoRoot: string, candidatePath: string): { absRepo: string; absTarget: string } {
  const resolvedRoot = resolve(repoRoot)
  let absRepo = resolvedRoot
  try {
    if (existsSync(resolvedRoot)) absRepo = realpathSync(resolvedRoot)
  } catch {
    absRepo = resolvedRoot
  }

  const resolvedTarget = isAbsolute(candidatePath) ? resolve(candidatePath) : resolve(resolvedRoot, candidatePath)
  let absTarget = resolvedTarget
  try {
    if (existsSync(resolvedTarget)) {
      absTarget = realpathSync(resolvedTarget)
    } else {
      const parent = dirname(resolvedTarget)
      if (existsSync(parent)) {
        absTarget = join(realpathSync(parent), resolvedTarget.slice(parent.length + (parent.endsWith('/') ? 0 : 1)))
      }
    }
  } catch {
    absTarget = resolvedTarget
  }

  // Also handle case where repoRoot was non-canonical (/var vs /private/var) and target doesn't exist yet
  if (absTarget.startsWith('/var/') && absRepo.startsWith('/private/var/')) {
    absTarget = `/private${absTarget}`
  } else if (absTarget.startsWith('/private/var/') && absRepo.startsWith('/var/')) {
    absRepo = `/private${absRepo}`
  }
  return { absRepo, absTarget }
}

function normalizeRepoRelPath(repoRoot: string, rawPath: string): string | null {
  const cleaned = rawPath.trim()
  if (!cleaned) return null
  const { absRepo, absTarget } = realpathPrefixNormalize(repoRoot, cleaned)
  const rel = relative(absRepo, absTarget).replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '')
  if (rel === '..' || rel.startsWith('../') || isAbsolute(rel)) {
    return null
  }
  return rel
}

function isProtectedRepoPath(repoRoot: string, rawPath: string, guard: ImmutableLockGuard, allowDirCheck: boolean): string | null {
  const rel = normalizeRepoRelPath(repoRoot, rawPath)
  if (rel === null) return null
  if (rel === '' && allowDirCheck) return '.'
  if (!rel) return null
  if (rel === '.rsi/lock.json' || rel.startsWith('.rsi/lock.json/')) return '.rsi/lock.json'
  if (guard.matchesPath(rel)) return rel
  if (allowDirCheck && guard.matchesPath(`${rel}/__probe__`)) return rel
  return null
}

function parseToolInputObject(raw: Record<string, unknown> | string | undefined): Record<string, unknown> | null {
  if (!raw) return null
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>
      }
    } catch {
      return null
    }
    return null
  }
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    return raw
  }
  return null
}

function extractFileToolPaths(toolName: string, toolInput: Record<string, unknown> | string | undefined): string[] {
  const paths: string[] = []
  const obj = parseToolInputObject(toolInput)
  if (obj) {
    for (const key of ['file_path', 'path', 'target_path', 'Path', 'TargetFile', 'file', 'target_file', 'destination', 'dest']) {
      const val = obj[key]
      if (typeof val === 'string' && val.trim()) paths.push(val.trim())
    }
    if (Array.isArray(obj.edits)) {
      for (const item of obj.edits) {
        if (item && typeof item === 'object' && !Array.isArray(item)) {
          const rec = item as Record<string, unknown>
          for (const key of ['file_path', 'path', 'target_path', 'Path', 'TargetFile']) {
            const val = rec[key]
            if (typeof val === 'string' && val.trim()) paths.push(val.trim())
          }
        }
      }
    }
    if (toolName.toLowerCase() === 'apply_patch') {
      const patchText = typeof obj.patch === 'string' ? obj.patch : typeof obj.input === 'string' ? obj.input : ''
      for (const line of patchText.split(/\r?\n/)) {
        const m = /^\*\*\*\s+(?:Update|Add|Delete)\s+File:\s+(.+)$/.exec(line.trim())
        if (m && m[1]) paths.push(m[1].trim())
      }
    }
  } else if (typeof toolInput === 'string' && toolName.toLowerCase() === 'apply_patch') {
    for (const line of toolInput.split(/\r?\n/)) {
      const m = /^\*\*\*\s+(?:Update|Add|Delete)\s+File:\s+(.+)$/.exec(line.trim())
      if (m && m[1]) paths.push(m[1].trim())
    }
  }
  return paths
}

function tokenizeShellSegment(segment: string): string[] {
  const tokens: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null
  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i]
    if (quote) {
      if (ch === '\\' && quote === '"' && i + 1 < segment.length) {
        current += segment[i + 1]
        i += 1
        continue
      }
      if (ch === quote) {
        quote = null
      } else {
        current += ch
      }
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (ch === '\\' && i + 1 < segment.length) {
      current += segment[i + 1]
      i += 1
      continue
    }
    if (/\s/.test(ch)) {
      if (current) {
        tokens.push(current)
        current = ''
      }
      continue
    }
    current += ch
  }
  if (current) tokens.push(current)
  return tokens
}

function splitShellSegments(command: string): string[] {
  const segments: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null
  for (let i = 0; i < command.length; i++) {
    const ch = command[i]
    if (quote) {
      current += ch
      if (ch === '\\' && quote === '"' && i + 1 < command.length) {
        current += command[i + 1]
        i += 1
        continue
      }
      if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      current += ch
      continue
    }
    if (ch === ';' || ch === '\n') {
      if (current.trim()) segments.push(current.trim())
      current = ''
      continue
    }
    if ((ch === '&' || ch === '|') && command[i + 1] === ch) {
      if (current.trim()) segments.push(current.trim())
      current = ''
      i += 1
      continue
    }
    if (ch === '|') {
      if (current.trim()) segments.push(current.trim())
      current = ''
      continue
    }
    current += ch
  }
  if (current.trim()) segments.push(current.trim())
  return segments
}

function extractRedirectionTargets(segment: string): string[] {
  const targets: string[] = []
  let quote: '"' | "'" | null = null
  let i = 0
  while (i < segment.length) {
    const ch = segment[i]
    if (quote) {
      if (ch === '\\' && quote === '"' && i + 1 < segment.length) {
        i += 2
        continue
      }
      if (ch === quote) quote = null
      i += 1
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      i += 1
      continue
    }
    if (ch === '\\' && i + 1 < segment.length) {
      i += 2
      continue
    }
    if (ch === '>') {
      // Skip '=>' or '->' if adjacent
      const prev = i > 0 ? segment[i - 1] : ''
      if (prev === '=' || prev === '-') {
        i += 1
        continue
      }
      i += 1
      if (segment[i] === '>' || segment[i] === '|') i += 1
      while (i < segment.length && /\s/.test(segment[i])) i += 1
      if (segment[i] === '&') {
        // e.g. 2>&1
        while (i < segment.length && !/\s/.test(segment[i])) i += 1
        continue
      }
      let target = ''
      let tQuote: '"' | "'" | null = null
      while (i < segment.length) {
        const tc = segment[i]
        if (tQuote) {
          if (tc === tQuote) {
            tQuote = null
            i += 1
            continue
          }
          target += tc
          i += 1
          continue
        }
        if (tc === '"' || tc === "'") {
          tQuote = tc
          i += 1
          continue
        }
        if (/[\s;|&<>]/.test(tc)) break
        target += tc
        i += 1
      }
      if (target && target !== '/dev/null') targets.push(target)
      continue
    }
    i += 1
  }
  return targets
}

const SHELL_WRAPPERS = new Set(['bash', 'sh', 'zsh', 'dash', 'ash', 'ksh', 'mksh', 'fish'])
const PREFIX_WRAPPERS = new Set(['env', 'command', 'nohup'])

function extractShellMutatingTargets(command: string, depth = 0): Array<{ path: string; allowDir: boolean }> {
  if (depth > 4) return []
  const candidates: Array<{ path: string; allowDir: boolean }> = []
  const segments = splitShellSegments(command)

  for (const segment of segments) {
    // 1. Check quote-aware output redirections (>, >>, 1>, 2>, &>, >|)
    for (const target of extractRedirectionTargets(segment)) {
      candidates.push({ path: target, allowDir: false })
    }

    const tokens = tokenizeShellSegment(segment)
    if (tokens.length === 0) continue

    // Skip env assignments at front (FOO=bar cmd ...)
    let cmdIdx = 0
    while (cmdIdx < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[cmdIdx])) {
      cmdIdx += 1
    }
    const cmdRaw = tokens[cmdIdx] ?? ''
    const cmd = cmdRaw.includes('/') ? cmdRaw.slice(cmdRaw.lastIndexOf('/') + 1) : cmdRaw
    const args = tokens.slice(cmdIdx + 1)

    if (PREFIX_WRAPPERS.has(cmd)) {
      let idx = 0
      while (idx < args.length) {
        const a = args[idx]
        if (a === '--') {
          idx += 1
          break
        }
        if (a.startsWith('-')) {
          if (cmd === 'env' && (a === '-u' || a === '--unset' || a === '-C' || a === '--chdir' || a === '-S' || a === '--split-string')) {
            idx += 2
            continue
          }
          idx += 1
          continue
        }
        if (cmd === 'env' && /^[A-Za-z_][A-Za-z0-9_]*=/.test(a)) {
          idx += 1
          continue
        }
        break
      }
      if (idx < args.length) {
        const inner = args
          .slice(idx)
          .map(t => (/\s|['"\\|&;<>]/.test(t) ? `'${t.replace(/'/g, `'\\''`)}'` : t))
          .join(' ')
        candidates.push(...extractShellMutatingTargets(inner, depth + 1))
      }
      continue
    }

    if (SHELL_WRAPPERS.has(cmd)) {
      for (let i = 0; i < args.length; i++) {
        const a = args[i]
        if (a === '--') break
        if ((a === '-c' || (a.startsWith('-') && !a.startsWith('--') && a.includes('c'))) && i + 1 < args.length) {
          let targetIdx = i + 1
          if (args[targetIdx] === '--' && targetIdx + 1 < args.length) {
            targetIdx += 1
          }
          const innerCmd = args[targetIdx]
          candidates.push(...extractShellMutatingTargets(innerCmd, depth + 1))
          break
        }
      }
      continue
    }

    if (cmd === 'rm' || cmd === 'unlink' || cmd === 'rmdir' || cmd === 'mv' || cmd === 'cp' || cmd === 'ln' || cmd === 'install' || cmd === 'touch' || cmd === 'truncate') {
      const isDirCmd = cmd === 'rm' || cmd === 'mv' || cmd === 'rmdir'
      for (const arg of args) {
        if (!arg || arg.startsWith('-')) continue
        if (arg.startsWith('>') || arg.startsWith('<')) continue
        candidates.push({ path: arg, allowDir: isDirCmd })
      }
    } else if (cmd === 'tee') {
      for (const arg of args) {
        if (!arg || arg.startsWith('-')) continue
        candidates.push({ path: arg, allowDir: false })
      }
    } else if (cmd === 'chmod' || cmd === 'chown') {
      let skippedSpec = false
      for (const arg of args) {
        if (!arg || arg.startsWith('-')) continue
        if (!skippedSpec) {
          skippedSpec = true
          continue
        }
        candidates.push({ path: arg, allowDir: true })
      }
    } else if (cmd === 'sed') {
      const hasInPlace = args.some(a => a === '-i' || a.startsWith('-i') || a === '--in-place' || a.startsWith('--in-place='))
      if (hasInPlace) {
        // After script expression, remaining non-flag tokens are files
        let pastExpr = false
        for (let i = 0; i < args.length; i++) {
          const a = args[i]
          if (a === '-e' || a === '-f') {
            i += 1
            pastExpr = true
            continue
          }
          if (a.startsWith('-')) continue
          if (!pastExpr) {
            pastExpr = true
            continue
          }
          candidates.push({ path: a, allowDir: false })
        }
      }
    } else if (cmd === 'dd') {
      for (const arg of args) {
        if (arg.startsWith('of=')) {
          const target = arg.slice(3)
          if (target) candidates.push({ path: target, allowDir: false })
        }
      }
    } else if (cmd === 'git') {
      const sub = args.find(a => !a.startsWith('-')) ?? ''
      if (sub === 'checkout' || sub === 'restore' || sub === 'reset' || sub === 'clean' || sub === 'rm' || sub === 'mv') {
        const subIdx = args.indexOf(sub)
        const rest = args.slice(subIdx + 1)
        const allowDir = sub === 'rm' || sub === 'mv' || sub === 'clean'
        let seenDashDash = false
        for (const arg of rest) {
          if (arg === '--') {
            seenDashDash = true
            continue
          }
          if (!seenDashDash && arg.startsWith('-')) continue
          if (sub === 'clean' && !seenDashDash) {
            // git clean -fd <path>
            candidates.push({ path: arg, allowDir: true })
          } else if (seenDashDash || sub === 'rm' || sub === 'mv' || sub === 'restore') {
            candidates.push({ path: arg, allowDir })
          }
        }
        if (sub === 'clean' && rest.every(a => a.startsWith('-'))) {
          // bare `git clean -fd` could touch untracked protected files
          candidates.push({ path: '.rsi', allowDir: true })
        }
      }
    } else if (INLINE_WRITE_SCRIPT_RE.test(segment)) {
      // Extract quoted string literals (handling nested ' inside " and " inside ')
      for (const literalRe of [/'([^'\n]{1,260})'/g, /"([^"\n]{1,260})"/g, /`([^`\n]{1,260})`/g]) {
        let lit: RegExpExecArray | null
        while ((lit = literalRe.exec(segment)) !== null) {
          const val = lit[1].trim()
          if (val && !/\s/.test(val)) {
            candidates.push({ path: val, allowDir: true })
          }
        }
      }
    }
  }

  return candidates
}

function extractShellCommand(toolInput: Record<string, unknown> | string | undefined): string {
  if (!toolInput) return ''
  if (typeof toolInput === 'string') {
    const parsed = parseToolInputObject(toolInput)
    if (parsed) {
      return String(parsed.command ?? parsed.CommandLine ?? parsed.cmd ?? '')
    }
    return toolInput
  }
  return String(toolInput.command ?? toolInput.CommandLine ?? toolInput.cmd ?? '')
}

export function evaluateHookEvent(payload: HookPayload, opts: HookEvalOptions = {}): HookEvalResult {
  const event = typeof payload?.hook_event_name === 'string' ? payload.hook_event_name.trim() : ''
  const supported: ReadonlySet<string> = new Set([
    'Stop',
    'SessionEnd',
    'PreCompact',
    'SessionStart',
    'PostToolUseFailure',
    'PreToolUse',
  ])
  if (!event || !supported.has(event)) {
    return {
      exitCode: 0,
      event: event || null,
      output: {},
      blocked: false,
      wakeupTriggered: false,
    }
  }

  const repoRoot = resolve(opts.repoRoot ?? payload.cwd ?? process.env.CLAUDE_PROJECT_DIR ?? process.cwd())
  const bbPath = resolveBlackboardPath(repoRoot, opts.blackboardDb)
  const sessionId = String(payload.session_id ?? '').trim() || 'hook-session'
  const taskId = String(payload.task_id ?? process.env.RSI_TASK_ID ?? '').trim() || undefined
  const nowIso = opts.nowIso ?? new Date().toISOString()

  const bb = new SharedBlackboard(bbPath)
  try {
    if (event === 'Stop' || event === 'SessionEnd') {
      const summary = redactHookText(payload.last_assistant_message ?? '', 800)
      bb.postEntry({
        topic: 'hook:session',
        kind: 'evidence',
        author: sessionId,
        payload: {
          event,
          sessionId,
          taskId: taskId ?? null,
          summary,
          recordedAtIso: nowIso,
        },
        createdAtIso: nowIso,
      })

      const wakeupPath = resolveWakeupSignalPath(repoRoot, opts.wakeupSignalPath)
      writeAtomicJson(wakeupPath, {
        schema: 'rsi-wakeup-signal/v1',
        reason: `hook_${event.toLowerCase()}`,
        sessionId,
        taskId: taskId ?? null,
        triggeredAtIso: nowIso,
        nonce: randomUUID(),
      })

      return {
        exitCode: 0,
        event,
        output: {},
        blocked: false,
        wakeupTriggered: true,
      }
    }

    if (event === 'PreCompact' || event === 'SessionStart') {
      const source = typeof payload.source === 'string' ? payload.source.trim() : ''
      if (event === 'SessionStart' && source !== 'compact' && source !== 'resume') {
        bb.postEntry({
          topic: 'hook:session',
          kind: 'evidence',
          author: sessionId,
          payload: {
            event,
            source: source || null,
            sessionId,
            taskId: taskId ?? null,
            recordedAtIso: nowIso,
          },
          createdAtIso: nowIso,
        })
        return {
          exitCode: 0,
          event,
          output: {},
          blocked: false,
          wakeupTriggered: false,
        }
      }

      const brief = buildCompactRecoveryBrief(repoRoot, bb, taskId)
      const briefHash = createHash('sha256').update(brief, 'utf8').digest('hex').slice(0, 16)
      const eventId = typeof payload.event_id === 'string' ? payload.event_id.trim() : ''
      const deliveredEntries = bb.queryEntries({ topic: 'hook:brief_delivered', limit: 60 })

      const dedupKey = eventId ? `${event}:${sessionId}:${eventId}` : ''
      let cycleKey = ''

      if (dedupKey) {
        const seen = deliveredEntries.some(entry => entry.payload.dedupKey === dedupKey)
        if (seen) {
          return {
            exitCode: 0,
            event,
            output: {},
            blocked: false,
            wakeupTriggered: false,
          }
        }
      } else if (event === 'SessionStart') {
        const latestCompact = deliveredEntries.find(
          entry => entry.payload.event === 'PreCompact' && entry.payload.sessionId === sessionId,
        )
        const compactSeq = latestCompact ? latestCompact.id : 'none'
        cycleKey = `SessionStart:${sessionId}:${source}:${compactSeq}:${briefHash}`
        const seen = deliveredEntries.some(entry => entry.payload.cycleKey === cycleKey)
        if (seen) {
          return {
            exitCode: 0,
            event,
            output: {},
            blocked: false,
            wakeupTriggered: false,
          }
        }
      }

      bb.postEntry({
        topic: 'hook:brief_delivered',
        kind: 'evidence',
        author: sessionId,
        payload: {
          event,
          source: source || null,
          sessionId,
          taskId: taskId ?? null,
          briefHash,
          ...(dedupKey ? { dedupKey } : {}),
          ...(cycleKey ? { cycleKey } : {}),
          deliveredAtIso: nowIso,
        },
        createdAtIso: nowIso,
      })

      return {
        exitCode: 0,
        event,
        output: {
          hookSpecificOutput: {
            hookEventName: event,
            additionalContext: brief,
          },
        },
        blocked: false,
        wakeupTriggered: false,
      }
    }

    if (event === 'PostToolUseFailure') {
      const toolName = String(payload.tool_name ?? 'unknown').trim() || 'unknown'
      const redactedError = redactHookText(payload.error ?? 'tool failed', 400) || 'tool failed'
      const signature = createHash('sha256').update(`${toolName}\n${redactedError}`, 'utf8').digest('hex')
      const eventKey = String(payload.event_id ?? payload.tool_use_id ?? '').trim()
      const entryId = eventKey
        ? `hf-${createHash('sha256').update(`${sessionId}:${eventKey}`, 'utf8').digest('hex').slice(0, 16)}`
        : undefined

      bb.postEntry({
        id: entryId,
        topic: 'hook:tool_failure',
        kind: 'evidence',
        author: sessionId,
        payload: {
          signature,
          sessionId,
          taskId: taskId ?? null,
          toolName,
          error: redactedError,
          eventKey: eventKey || null,
          recordedAtIso: nowIso,
        },
        createdAtIso: nowIso,
      })

      const recentFailures = bb.queryEntries({ topic: 'hook:tool_failure', limit: 200 })
      const failureCount = recentFailures.filter(entry => entry.payload.signature === signature).length
      if (failureCount < 2) {
        return {
          exitCode: 0,
          event,
          output: {},
          blocked: false,
          wakeupTriggered: false,
        }
      }

      const issueId = `hi-${signature.slice(0, 12)}`
      const alreadyOpen = bb.listIssues({ status: 'open', limit: 200 }).some(issue => issue.id === issueId)
      const newlyQueued = !alreadyOpen

      bb.reportIssue({
        id: issueId,
        category: 'tool_failure',
        reporter: `hook:${sessionId}`,
        summary: `Repeated tool failure: ${toolName}`,
        detail: redactedError,
        evidenceRef: toolName,
        createdAtIso: nowIso,
      })

      return {
        exitCode: 0,
        event,
        output: newlyQueued
          ? {
              hookSpecificOutput: {
                hookEventName: 'PostToolUseFailure',
                additionalContext: `Repeated tool failure (${failureCount}x) queued as harness issue ${issueId}: ${toolName} (${redactedError})`,
              },
            }
          : {},
        blocked: false,
        wakeupTriggered: false,
        issueId,
      }
    }

    // PreToolUse
    const toolName = String(payload.tool_name ?? '').trim()
    const toolNorm = toolName.toLowerCase()
    const guard = new ImmutableLockGuard({ immutablePaths: opts.immutablePaths })
    const blockedTargets: string[] = []

    if (FILE_WRITE_TOOLS.has(toolNorm)) {
      const targetPaths = extractFileToolPaths(toolName, payload.tool_input)
      for (const rawPath of targetPaths) {
        const hit = isProtectedRepoPath(repoRoot, rawPath, guard, false)
        if (hit && !blockedTargets.includes(hit)) blockedTargets.push(hit)
      }
    } else if (SHELL_TOOLS.has(toolNorm)) {
      const command = extractShellCommand(payload.tool_input)
      const candidates = extractShellMutatingTargets(command)
      for (const candidate of candidates) {
        const hit = isProtectedRepoPath(repoRoot, candidate.path, guard, candidate.allowDir)
        if (hit && !blockedTargets.includes(hit)) blockedTargets.push(hit)
      }
    }

    if (blockedTargets.length > 0) {
      const reason = `Blocked mutating ${toolName || 'tool'} access to protected path(s): ${blockedTargets.join(', ')}`
      bb.postEntry({
        topic: 'hook:guard',
        kind: 'evidence',
        author: sessionId,
        payload: {
          event: 'PreToolUse',
          toolName,
          blockedTargets,
          reason,
          sessionId,
          taskId: taskId ?? null,
          recordedAtIso: nowIso,
        },
        createdAtIso: nowIso,
      })
      return {
        exitCode: 0,
        event: 'PreToolUse',
        output: {
          hookSpecificOutput: {
            hookEventName: 'PreToolUse',
            permissionDecision: 'deny',
            permissionDecisionReason: reason,
          },
        },
        blocked: true,
        wakeupTriggered: false,
        reason,
      }
    }

    return {
      exitCode: 0,
      event: 'PreToolUse',
      output: {},
      blocked: false,
      wakeupTriggered: false,
    }
  } finally {
    bb.close()
  }
}

function readBoundedStdin(): string {
  const chunks: Buffer[] = []
  let total = 0
  const buf = Buffer.allocUnsafe(64 * 1024)
  while (true) {
    let bytesRead = 0
    try {
      bytesRead = readSync(0, buf, 0, buf.length, null)
    } catch {
      break
    }
    if (bytesRead <= 0) break
    total += bytesRead
    if (total > MAX_STDIN_BYTES) {
      throw new Error(`hook payload exceeds ${MAX_STDIN_BYTES} bytes`)
    }
    chunks.push(Buffer.from(buf.subarray(0, bytesRead)))
  }
  return Buffer.concat(chunks).toString('utf8')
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
  const { values } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: {
      root: { type: 'string' },
      'bb-db': { type: 'string' },
      'wakeup-file': { type: 'string' },
      immutable: { type: 'string' },
      input: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  })

  if (values.help) {
    process.stdout.write(
      [
        'Usage: rsi hook [--root REPO] [--bb-db PATH] [--wakeup-file PATH] [--immutable CSV] [--input JSON_OR_FILE]',
        'Thin optional host hook adapter backed by SharedBlackboard and atomic wakeup signals.',
      ].join('\n') + '\n',
    )
    return
  }

  let rawJson = ''
  if (values.input !== undefined) {
    const trimmed = values.input.trim()
    if (trimmed && !trimmed.startsWith('{') && existsSync(trimmed)) {
      rawJson = readFileSync(trimmed, 'utf8')
    } else {
      rawJson = values.input
    }
  } else {
    rawJson = readBoundedStdin()
  }

  const parsed = rawJson.trim() ? (JSON.parse(rawJson) as unknown) : {}
  const payload: HookPayload =
    parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as HookPayload) : {}

  const immutablePaths = values.immutable
    ? values.immutable
        .split(',')
        .map(s => s.trim())
        .filter(Boolean)
    : undefined

  const result = evaluateHookEvent(payload, {
    repoRoot: values.root,
    blackboardDb: values['bb-db'],
    wakeupSignalPath: values['wakeup-file'],
    immutablePaths,
  })

  if (Object.keys(result.output).length > 0) {
    process.stdout.write(`${JSON.stringify(result.output)}\n`)
  } else {
    process.stdout.write('{}\n')
  }
  process.exitCode = result.exitCode
}

if (isDirectCliRun()) {
  runCli()
}
