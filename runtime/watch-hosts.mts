import { createHash } from 'node:crypto'
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, realpathSync, statSync } from 'node:fs'
import type { Stats } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { isBenignRestartProbe } from './orchestrator.mts'
import { createTailState, discoverKimiSession, probeRepoSnapshot, readTailLines } from './watch-kimi.mts'
import type { FileTailState } from './watch-kimi.mts'
import type { ObserverEvent, ToolCategory, WatchEngine } from './watch-model.mts'

export type HostKind = 'kimi' | 'claude' | 'antigravity' | 'codex'
export type HostSessionStatus = 'active' | 'idle' | 'ended' | 'archived' | 'unknown'
export type WorkspaceMatchKind = 'exact' | 'worktree' | 'subpath' | 'hint'

export type HostSessionSummary = {
  host: HostKind
  sessionId: string
  updatedAtIso: string
  updatedAtMs: number
  status: HostSessionStatus
  title: string
  hint?: string
  model?: string
  workspaceMatch: WorkspaceMatchKind
  workspacePath?: string
  rawPath: string
  active: boolean
  costUsd?: number
  inputTokens?: number
  cacheReadTokens?: number
  source?: 'magpie' | 'local'
}

export type HostScanDiagnostics = {
  host: HostKind
  checkedPaths: string[]
  sessionCount: number
  error?: string
}

export type MultiHostScanResult = {
  repoRoot: string
  preferredHost: HostKind | 'auto'
  selectedHost: HostKind | null
  selectedSession: HostSessionSummary | null
  sessions: HostSessionSummary[]
  byHost: Record<HostKind, HostSessionSummary[]>
  diagnostics: HostScanDiagnostics[]
  scannedAtIso: string
}

export type ScanHostsOptions = {
  nowMs?: number
  activeWindowMs?: number
  limitPerHost?: number
  homes?: {
    kimiHome?: string
    kimiCodeHome?: string
    claudeHome?: string
    antigravityHome?: string
    codexHome?: string
  }
}

const DEFAULT_ACTIVE_WINDOW_MS = 5 * 60 * 1000
const DEFAULT_LIMIT_PER_HOST = 20
const BOUNDED_CHUNK_BYTES = 16 * 1024

const MATCH_RANK: Record<WorkspaceMatchKind, number> = {
  exact: 0,
  worktree: 1,
  subpath: 2,
  hint: 3,
}

export function normalizeRepoPath(rawPath: string): string {
  let cleaned = rawPath.trim()
  if (cleaned.startsWith('file://')) {
    cleaned = cleaned.slice('file://'.length)
    try {
      cleaned = decodeURIComponent(cleaned)
    } catch {
      // keep raw decoded failure as-is
    }
  }
  const resolved = resolve(cleaned)
  try {
    return realpathSync(resolved)
  } catch {
    return resolved.length > 1 ? resolved.replace(/\/+$/, '') : resolved
  }
}

export function matchWorkspacePath(candidatePath: string, normalizedTargetRoot: string): WorkspaceMatchKind | null {
  if (!candidatePath || !candidatePath.trim()) return null
  const normalizedCand = normalizeRepoPath(candidatePath)
  if (normalizedCand === normalizedTargetRoot) return 'exact'
  const prefix = normalizedTargetRoot === '/' ? '/' : `${normalizedTargetRoot}/`
  if (normalizedCand.startsWith(prefix)) {
    const rel = normalizedCand.slice(prefix.length)
    if (rel.includes('worktree') || rel.startsWith('.claude/') || rel.startsWith('.worktrees/')) {
      return 'worktree'
    }
    return 'subpath'
  }
  return null
}

function safeJsonParse(line: string): Record<string, unknown> | null {
  try {
    const val: unknown = JSON.parse(line)
    return val !== null && typeof val === 'object' && !Array.isArray(val) ? (val as Record<string, unknown>) : null
  } catch {
    return null
  }
}

function extractModelFromObj(obj: Record<string, unknown> | null): string | undefined {
  if (!obj) return undefined
  if (typeof obj.model === 'string' && obj.model.trim()) return obj.model.trim()
  const msg = obj.message && typeof obj.message === 'object' ? (obj.message as Record<string, unknown>) : null
  if (msg && typeof msg.model === 'string' && msg.model.trim()) return msg.model.trim()
  const payload = obj.payload && typeof obj.payload === 'object' ? (obj.payload as Record<string, unknown>) : null
  if (payload && typeof payload.model === 'string' && payload.model.trim()) return payload.model.trim()
  return undefined
}

function extractLatestModelFromTailText(tailText: string): string | undefined {
  for (const line of tailText.split('\n').reverse()) {
    if (!line.trim()) continue
    const m = extractModelFromObj(safeJsonParse(line))
    if (m) return m
  }
  return undefined
}

function safeStat(path: string): Stats | null {
  try {
    return statSync(path)
  } catch {
    return null
  }
}

function safeReaddir(path: string): string[] {
  try {
    return readdirSync(path)
  } catch {
    return []
  }
}

function parseTimestampMs(raw: unknown, fallbackMs: number): number {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return raw < 1e12 ? Math.round(raw * 1000) : Math.round(raw)
  }
  if (typeof raw === 'string' && raw.trim()) {
    const num = Number(raw)
    if (Number.isFinite(num) && num > 0) {
      return num < 1e12 ? Math.round(num * 1000) : Math.round(num)
    }
    const normalized = raw.includes(' ') && !raw.includes('T') ? raw.replace(' ', 'T') : raw
    const parsed = Date.parse(normalized)
    if (Number.isFinite(parsed) && parsed > 0) return parsed
  }
  return fallbackMs
}

function toIsoSafe(ms: number): string {
  const safeMs = Number.isFinite(ms) && ms > 0 ? ms : Date.now()
  return new Date(safeMs).toISOString()
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function readBoundedHeadAndTail(filePath: string, maxBytes = BOUNDED_CHUNK_BYTES): { head: string; tail: string; size: number } {
  const fd = openSync(filePath, 'r')
  try {
    const st = statSync(filePath)
    const size = st.size
    if (size === 0) return { head: '', tail: '', size: 0 }
    const headLen = Math.min(size, maxBytes)
    const headBuf = Buffer.allocUnsafe(headLen)
    const headRead = readSync(fd, headBuf, 0, headLen, 0)
    const head = headBuf.subarray(0, headRead).toString('utf8')
    if (size <= maxBytes) {
      return { head, tail: head, size }
    }
    const tailLen = Math.min(size, maxBytes)
    const tailBuf = Buffer.allocUnsafe(tailLen)
    const tailRead = readSync(fd, tailBuf, 0, tailLen, size - tailLen)
    return { head, tail: tailBuf.subarray(0, tailRead).toString('utf8'), size }
  } finally {
    closeSync(fd)
  }
}

function compactText(raw: string, maxLen = 90): string {
  const oneLine = raw.replace(/\s+/g, ' ').trim()
  if (oneLine.length <= maxLen) return oneLine
  return `${oneLine.slice(0, Math.max(0, maxLen - 3))}...`
}

function extractTextContent(raw: unknown): string {
  if (typeof raw === 'string') return raw
  if (!Array.isArray(raw)) return ''
  const parts: string[] = []
  for (const item of raw) {
    if (typeof item === 'string') {
      parts.push(item)
    } else if (item !== null && typeof item === 'object' && 'text' in item && typeof (item as { text?: unknown }).text === 'string') {
      parts.push((item as { text: string }).text)
    }
  }
  return parts.join(' ').trim()
}

function readKimiLocks(kimiCodeHome: string): Set<string> {
  const locked = new Set<string>()
  const lockDir = join(kimiCodeHome, 'locks', 'sessions')
  for (const name of safeReaddir(lockDir)) {
    if (!name.endsWith('.lock')) continue
    try {
      const data = safeJsonParse(readFileSync(join(lockDir, name), 'utf8'))
      const pid = typeof data?.pid === 'number' ? data.pid : 0
      const sid = name.replace(/\.lock$/, '')
      if (pid === 0 || isPidAlive(pid)) locked.add(sid)
    } catch {
      // ignore malformed lock file
    }
  }
  return locked
}

function scanKimiHost(
  rawRoot: string,
  realRoot: string,
  nowMs: number,
  activeWindowMs: number,
  options?: ScanHostsOptions,
): { sessions: HostSessionSummary[]; diagnostics: HostScanDiagnostics } {
  const kimiCodeHome = options?.homes?.kimiCodeHome ?? join(homedir(), '.kimi-code')
  const kimiHome = options?.homes?.kimiHome ?? join(homedir(), '.kimi')
  const checkedPaths = [join(kimiCodeHome, 'sessions'), join(kimiHome, 'sessions')]
  const found = new Map<string, HostSessionSummary>()

  // 1. Scan ~/.kimi-code/sessions/ (matches watch-kimi.mts layout)
  const codeSessionsRoot = join(kimiCodeHome, 'sessions')
  if (existsSync(codeSessionsRoot)) {
    const lockedIds = readKimiLocks(kimiCodeHome)
    let discoveredBestId: string | null = null
    if (!options?.homes?.kimiCodeHome && existsSync(realRoot)) {
      try {
        const best = discoverKimiSession({ root: realRoot, kimiHome: kimiCodeHome })
        if (best) discoveredBestId = best.sessionId
      } catch {
        // ignore if discovery fails
      }
    }

    for (const wdEntry of safeReaddir(codeSessionsRoot)) {
      const wdDir = join(codeSessionsRoot, wdEntry)
      if (!safeStat(wdDir)?.isDirectory()) continue
      for (const sessEntry of safeReaddir(wdDir)) {
        const sessDir = join(wdDir, sessEntry)
        const statePath = join(sessDir, 'state.json')
        const mainWirePath = join(sessDir, 'agents', 'main', 'wire.jsonl')
        if (!existsSync(statePath) && !existsSync(mainWirePath)) continue
        try {
          const state = existsSync(statePath) ? safeJsonParse(readFileSync(statePath, 'utf8')) : null
          const cwd = typeof state?.cwd === 'string' ? state.cwd : ''
          const match = matchWorkspacePath(cwd, realRoot)
          if (!match) continue
          const wireStat = safeStat(mainWirePath) ?? safeStat(statePath)
          const mtimeMs = wireStat?.mtimeMs ?? nowMs
          const sid = typeof state?.id === 'string' && state.id ? state.id : sessEntry
          const locked = lockedIds.has(sid)
          const archived = state?.archived === true
          const active = !archived && (locked || sid === discoveredBestId && nowMs - mtimeMs <= activeWindowMs || nowMs - mtimeMs <= activeWindowMs)
          const status: HostSessionStatus = archived ? 'archived' : active ? 'active' : 'idle'
          const title = typeof state?.title === 'string' && state.title.trim() ? compactText(state.title) : sid
          found.set(`kimi-code:${sid}`, {
            host: 'kimi',
            sessionId: sid,
            updatedAtIso: toIsoSafe(mtimeMs),
            updatedAtMs: Math.round(mtimeMs),
            status,
            title,
            hint: locked ? 'kimi-code (locked)' : 'kimi-code',
            workspaceMatch: match,
            workspacePath: normalizeRepoPath(cwd),
            rawPath: existsSync(mainWirePath) ? mainWirePath : sessDir,
            active,
          })
        } catch {
          // skip unreadable session
        }
      }
    }
  }

  // 2. Scan ~/.kimi/sessions/<md5(workDir)>/<sessionId>/
  const cliSessionsRoot = join(kimiHome, 'sessions')
  if (existsSync(cliSessionsRoot)) {
    const candidateWorkDirs = new Set<string>([rawRoot, resolve(rawRoot), realRoot])
    const kimiJsonPath = join(kimiHome, 'kimi.json')
    if (existsSync(kimiJsonPath)) {
      try {
        const kj = safeJsonParse(readFileSync(kimiJsonPath, 'utf8'))
        const workDirs = Array.isArray(kj?.work_dirs) ? kj.work_dirs : []
        for (const wd of workDirs) {
          if (wd && typeof wd === 'object' && typeof (wd as { path?: unknown }).path === 'string') {
            const wp = (wd as { path: string }).path
            if (matchWorkspacePath(wp, realRoot)) {
              candidateWorkDirs.add(wp)
              candidateWorkDirs.add(normalizeRepoPath(wp))
            }
          }
        }
      } catch {
        // ignore malformed kimi.json
      }
    }

    for (const wd of candidateWorkDirs) {
      const hash = createHash('md5').update(wd).digest('hex')
      const hashDir = join(cliSessionsRoot, hash)
      if (!safeStat(hashDir)?.isDirectory()) continue
      const match = matchWorkspacePath(wd, realRoot) ?? 'exact'
      for (const sessEntry of safeReaddir(hashDir)) {
        const sessDir = join(hashDir, sessEntry)
        if (!safeStat(sessDir)?.isDirectory()) continue
        const wirePath = join(sessDir, 'wire.jsonl')
        const contextPath = join(sessDir, 'context.jsonl')
        const statePath = join(sessDir, 'state.json')
        const rawPath = existsSync(wirePath) ? wirePath : existsSync(contextPath) ? contextPath : statePath
        const st = safeStat(rawPath) ?? safeStat(sessDir)
        if (!st) continue

        let title = sessEntry
        let updatedAtMs = st.mtimeMs
        try {
          if (existsSync(statePath)) {
            const state = safeJsonParse(readFileSync(statePath, 'utf8'))
            if (typeof state?.custom_title === 'string' && state.custom_title.trim()) {
              title = compactText(state.custom_title)
            }
          }
          if (existsSync(wirePath)) {
            const { head, tail } = readBoundedHeadAndTail(wirePath)
            for (const line of tail.split('\n').reverse()) {
              if (!line.trim()) continue
              const obj = safeJsonParse(line)
              if (obj && (obj.timestamp !== undefined || obj.time !== undefined)) {
                updatedAtMs = Math.max(updatedAtMs, parseTimestampMs(obj.timestamp ?? obj.time, updatedAtMs))
                break
              }
            }
            if (title === sessEntry) {
              for (const line of head.split('\n')) {
                if (!line.trim()) continue
                const obj = safeJsonParse(line)
                const msg = obj?.message && typeof obj.message === 'object' ? (obj.message as Record<string, unknown>) : null
                const payload = msg?.payload && typeof msg.payload === 'object' ? (msg.payload as Record<string, unknown>) : null
                const userText = extractTextContent(payload?.user_input)
                if (userText) {
                  title = compactText(userText)
                  break
                }
              }
            }
          }
        } catch {
          // keep fallback metadata
        }

        const active = nowMs - updatedAtMs <= activeWindowMs
        found.set(`kimi-cli:${sessEntry}`, {
          host: 'kimi',
          sessionId: sessEntry,
          updatedAtIso: toIsoSafe(updatedAtMs),
          updatedAtMs: Math.round(updatedAtMs),
          status: active ? 'active' : 'idle',
          title,
          hint: 'kimi-cli',
          workspaceMatch: match,
          workspacePath: normalizeRepoPath(wd),
          rawPath,
          active,
        })
      }
    }
  }

  return {
    sessions: [...found.values()],
    diagnostics: { host: 'kimi', checkedPaths, sessionCount: found.size },
  }
}

function encodeClaudeProjectDir(pathStr: string): string {
  return pathStr.replace(/[/.]/g, '-')
}

function scanClaudeHost(
  rawRoot: string,
  realRoot: string,
  nowMs: number,
  activeWindowMs: number,
  options?: ScanHostsOptions,
): { sessions: HostSessionSummary[]; diagnostics: HostScanDiagnostics } {
  const claudeHome = options?.homes?.claudeHome ?? join(homedir(), '.claude')
  const projectsDir = join(claudeHome, 'projects')
  const checkedPaths = [projectsDir]
  const sessions: HostSessionSummary[] = []

  if (!existsSync(projectsDir)) {
    return { sessions, diagnostics: { host: 'claude', checkedPaths, sessionCount: 0 } }
  }

  const encodedTargets = new Set<string>([
    encodeClaudeProjectDir(realRoot),
    encodeClaudeProjectDir(resolve(rawRoot)),
  ])

  for (const dirName of safeReaddir(projectsDir)) {
    let dirMatch: WorkspaceMatchKind | null = null
    for (const enc of encodedTargets) {
      if (dirName === enc) {
        dirMatch = 'exact'
        break
      }
      if (dirName.startsWith(`${enc}--`)) {
        dirMatch = 'worktree'
        break
      }
    }
    if (!dirMatch) continue

    const projPath = join(projectsDir, dirName)
    if (!safeStat(projPath)?.isDirectory()) continue

    for (const fileName of safeReaddir(projPath)) {
      if (!fileName.endsWith('.jsonl')) continue
      const filePath = join(projPath, fileName)
      const st = safeStat(filePath)
      if (!st || !st.isFile()) continue

      let sessionId = fileName.replace(/\.jsonl$/, '')
      let cwd = ''
      let title = ''
      let gitBranch = ''
      let model = ''
      let updatedAtMs = st.mtimeMs
      let workspaceMatch: WorkspaceMatchKind = dirMatch

      try {
        const { head, tail } = readBoundedHeadAndTail(filePath)
        for (const line of head.split('\n')) {
          if (!line.trim()) continue
          const obj = safeJsonParse(line)
          if (!obj) continue
          if (typeof obj.sessionId === 'string' && obj.sessionId) sessionId = obj.sessionId
          if (!cwd && typeof obj.cwd === 'string' && obj.cwd) cwd = obj.cwd
          if (!gitBranch && typeof obj.gitBranch === 'string' && obj.gitBranch) gitBranch = obj.gitBranch
          if (!model) {
            const hm = extractModelFromObj(obj)
            if (hm) model = hm
          }
          if (!title && obj.type === 'user') {
            const msg = obj.message && typeof obj.message === 'object' ? (obj.message as { content?: unknown }) : null
            const text = extractTextContent(msg?.content)
            if (text) title = compactText(text)
          }
          if (!title && obj.type === 'summary' && typeof obj.summary === 'string') {
            title = compactText(obj.summary)
          }
        }
        for (const line of tail.split('\n').reverse()) {
          if (!line.trim()) continue
          const obj = safeJsonParse(line)
          if (!obj) continue
          if (!cwd && typeof obj.cwd === 'string' && obj.cwd) cwd = obj.cwd
          if (!gitBranch && typeof obj.gitBranch === 'string' && obj.gitBranch) gitBranch = obj.gitBranch
          const tm = extractModelFromObj(obj)
          if (tm) model = tm
          if (obj.timestamp !== undefined) {
            updatedAtMs = Math.max(updatedAtMs, parseTimestampMs(obj.timestamp, updatedAtMs))
            break
          }
        }
        if (!model) model = extractLatestModelFromTailText(tail) ?? ''
      } catch {
        // keep stat-based fallback
      }

      if (cwd) {
        const verified = matchWorkspacePath(cwd, realRoot)
        if (!verified) continue
        workspaceMatch = verified
      }

      const active = nowMs - updatedAtMs <= activeWindowMs
      sessions.push({
        host: 'claude',
        sessionId,
        updatedAtIso: toIsoSafe(updatedAtMs),
        updatedAtMs: Math.round(updatedAtMs),
        status: active ? 'active' : 'idle',
        title: title || sessionId,
        hint: gitBranch ? `claude (${gitBranch})` : 'claude',
        ...(model ? { model } : {}),
        workspaceMatch,
        workspacePath: cwd ? normalizeRepoPath(cwd) : undefined,
        rawPath: filePath,
        active,
      })
    }
  }

  return {
    sessions,
    diagnostics: { host: 'claude', checkedPaths, sessionCount: sessions.length },
  }
}

function parseAntigravityStatus(rawStatus: unknown, notFullyIdle: unknown, killed: unknown, updatedAtMs: number, nowMs: number, activeWindowMs: number): HostSessionStatus {
  if (killed === 1 || killed === true) return 'ended'
  const statusStr = typeof rawStatus === 'string' ? rawStatus.toUpperCase() : ''
  if (statusStr.includes('RUNNING') || notFullyIdle === 1 || notFullyIdle === true) return 'active'
  if (statusStr.includes('IDLE')) return nowMs - updatedAtMs <= activeWindowMs ? 'active' : 'idle'
  return nowMs - updatedAtMs <= activeWindowMs ? 'active' : 'idle'
}

function scanAntigravityHost(
  rawRoot: string,
  realRoot: string,
  nowMs: number,
  activeWindowMs: number,
  options?: ScanHostsOptions,
): { sessions: HostSessionSummary[]; diagnostics: HostScanDiagnostics } {
  const agHome = options?.homes?.antigravityHome ?? join(homedir(), '.gemini', 'antigravity')
  const summaryDbPath = join(agHome, 'conversation_summaries.db')
  const brainDir = join(agHome, 'brain')
  const checkedPaths = [summaryDbPath, brainDir]
  const byId = new Map<string, HostSessionSummary>()
  let dbError: string | undefined

  // 1. Primary fast read-only source: conversation_summaries.db
  if (existsSync(summaryDbPath)) {
    let db: DatabaseSync | null = null
    try {
      db = new DatabaseSync(summaryDbPath, { readOnly: true })
      const rows = db
        .prepare(
          'SELECT conversation_id, title, preview, step_count, last_modified_time, workspace_uris, status, agent_name, not_fully_idle, killed FROM conversation_summaries ORDER BY last_modified_time DESC LIMIT 400',
        )
        .all() as Array<Record<string, unknown>>

      for (const row of rows) {
        const cid = typeof row.conversation_id === 'string' ? row.conversation_id : ''
        if (!cid) continue
        const urisRaw = typeof row.workspace_uris === 'string' ? row.workspace_uris : '[]'
        let uris: string[] = []
        try {
          const parsed: unknown = JSON.parse(urisRaw)
          if (Array.isArray(parsed)) uris = parsed.filter((x): x is string => typeof x === 'string')
        } catch {
          if (urisRaw.includes(realRoot) || urisRaw.includes(rawRoot)) uris = [urisRaw]
        }

        let bestMatch: WorkspaceMatchKind | null = null
        let matchedWorkspace: string | undefined
        for (const uri of uris) {
          const m = matchWorkspacePath(uri, realRoot)
          if (m && (!bestMatch || MATCH_RANK[m] < MATCH_RANK[bestMatch])) {
            bestMatch = m
            matchedWorkspace = normalizeRepoPath(uri)
          }
        }
        if (!bestMatch) continue

        const updatedAtMs = parseTimestampMs(row.last_modified_time, nowMs)
        const status = parseAntigravityStatus(row.status, row.not_fully_idle, row.killed, updatedAtMs, nowMs, activeWindowMs)
        const agentName = typeof row.agent_name === 'string' && row.agent_name ? row.agent_name : ''
        const titleRaw =
          (typeof row.title === 'string' && row.title.trim()) ||
          (typeof row.preview === 'string' && row.preview.trim()) ||
          (agentName ? `${agentName} (${cid.slice(0, 8)})` : cid)
        const transcriptPath = join(brainDir, cid, '.system_generated', 'logs', 'transcript.jsonl')
        const rawPath = existsSync(transcriptPath) ? transcriptPath : existsSync(join(brainDir, cid)) ? join(brainDir, cid) : `${summaryDbPath}#${cid}`
        let agModel: string | undefined
        if (existsSync(transcriptPath)) {
          try {
            agModel = extractLatestModelFromTailText(readBoundedHeadAndTail(transcriptPath).tail)
          } catch {
            // ignore transcript tail failure
          }
        }
        const stepCount = typeof row.step_count === 'number' ? row.step_count : undefined
        const hintParts = ['antigravity', agentName, stepCount !== undefined ? `${stepCount} steps` : ''].filter(Boolean)

        byId.set(cid, {
          host: 'antigravity',
          sessionId: cid,
          updatedAtIso: toIsoSafe(updatedAtMs),
          updatedAtMs: Math.round(updatedAtMs),
          status,
          title: compactText(titleRaw),
          hint: hintParts.join(' · '),
          ...(agModel ? { model: agModel } : {}),
          workspaceMatch: bestMatch,
          workspacePath: matchedWorkspace,
          rawPath,
          active: status === 'active',
        })
      }
    } catch (err) {
      dbError = err instanceof Error ? err.message : String(err)
    } finally {
      try {
        db?.close()
      } catch {
        // ignore close errors
      }
    }
  }

  // 2. Fallback / supplement: scan ~/.gemini/antigravity/brain/<id>/
  if (existsSync(brainDir)) {
    const repoBase = basename(realRoot)
    for (const cid of safeReaddir(brainDir)) {
      if (byId.has(cid)) continue
      const convDir = join(brainDir, cid)
      const convStat = safeStat(convDir)
      if (!convStat?.isDirectory()) continue

      const transcriptPath = join(convDir, '.system_generated', 'logs', 'transcript.jsonl')
      let matchedWorkspace: string | undefined
      let workspaceMatch: WorkspaceMatchKind | null = null
      let title = ''
      let agBrainModel: string | undefined
      let updatedAtMs = convStat.mtimeMs

      if (existsSync(transcriptPath)) {
        const tStat = safeStat(transcriptPath)
        if (tStat) updatedAtMs = tStat.mtimeMs
        try {
          const { head, tail } = readBoundedHeadAndTail(transcriptPath)
          agBrainModel = extractLatestModelFromTailText(tail)
          if (head.includes(realRoot) || tail.includes(realRoot)) {
            workspaceMatch = 'exact'
            matchedWorkspace = realRoot
          } else if (rawRoot !== realRoot && (head.includes(rawRoot) || tail.includes(rawRoot))) {
            workspaceMatch = 'exact'
            matchedWorkspace = realRoot
          }
          for (const line of head.split('\n')) {
            if (!line.trim()) continue
            const obj = safeJsonParse(line)
            if (obj?.type === 'USER_INPUT' && typeof obj.content === 'string') {
              const cleaned = obj.content.replace(/<\/?USER_REQUEST>/g, '').trim()
              if (cleaned) {
                title = compactText(cleaned)
                break
              }
            }
          }
          for (const line of tail.split('\n').reverse()) {
            if (!line.trim()) continue
            const obj = safeJsonParse(line)
            if (obj?.created_at) {
              updatedAtMs = Math.max(updatedAtMs, parseTimestampMs(obj.created_at, updatedAtMs))
              break
            }
          }
        } catch {
          // skip unreadable transcript
        }
      }

      if (!workspaceMatch) {
        // Check lightweight metadata files inside brain/<cid>/
        for (const entry of safeReaddir(convDir)) {
          if (!entry.endsWith('.json') && !entry.endsWith('.md')) continue
          const metaPath = join(convDir, entry)
          const mst = safeStat(metaPath)
          if (!mst || !mst.isFile() || mst.size > 128 * 1024) continue
          try {
            const text = readFileSync(metaPath, 'utf8')
            if (text.includes(realRoot) || (rawRoot !== realRoot && text.includes(rawRoot))) {
              workspaceMatch = entry.endsWith('.metadata.json') ? 'hint' : 'exact'
              matchedWorkspace = realRoot
              updatedAtMs = Math.max(updatedAtMs, mst.mtimeMs)
              if (!title && entry.endsWith('.metadata.json')) {
                const mobj = safeJsonParse(text)
                if (typeof mobj?.summary === 'string') title = compactText(mobj.summary)
              }
              break
            }
            if (repoBase && text.includes(`/${repoBase}/`)) {
              workspaceMatch = 'hint'
              matchedWorkspace = realRoot
              break
            }
          } catch {
            // ignore
          }
        }
      }

      if (!workspaceMatch) continue
      const active = nowMs - updatedAtMs <= activeWindowMs
      byId.set(cid, {
        host: 'antigravity',
        sessionId: cid,
        updatedAtIso: toIsoSafe(updatedAtMs),
        updatedAtMs: Math.round(updatedAtMs),
        status: active ? 'active' : 'idle',
        title: title || cid,
        hint: 'antigravity-brain',
        ...(agBrainModel ? { model: agBrainModel } : {}),
        workspaceMatch,
        workspacePath: matchedWorkspace,
        rawPath: existsSync(transcriptPath) ? transcriptPath : convDir,
        active,
      })
    }
  }

  return {
    sessions: [...byId.values()],
    diagnostics: { host: 'antigravity', checkedPaths, sessionCount: byId.size, error: dbError },
  }
}

function findCodexStateDbs(codexHome: string): string[] {
  const candidates: Array<{ path: string; ver: number; mtimeMs: number }> = []
  for (const name of safeReaddir(codexHome)) {
    const m = /^state(?:_(\d+))?\.sqlite$/.exec(name)
    if (!m) continue
    const full = join(codexHome, name)
    const st = safeStat(full)
    if (!st || !st.isFile()) continue
    candidates.push({ path: full, ver: m[1] ? Number(m[1]) : 0, mtimeMs: st.mtimeMs })
  }
  candidates.sort((a, b) => b.ver - a.ver || b.mtimeMs - a.mtimeMs)
  return candidates.map(c => c.path)
}

function collectJsonlFilesBounded(rootDir: string, maxFiles = 250): string[] {
  const collected: Array<{ path: string; mtimeMs: number }> = []
  const stack: string[] = [rootDir]
  while (stack.length > 0 && collected.length < maxFiles * 2) {
    const current = stack.pop()
    if (!current) continue
    const entries = safeReaddir(current).sort().reverse()
    for (const entry of entries) {
      const full = join(current, entry)
      const st = safeStat(full)
      if (!st) continue
      if (st.isDirectory()) {
        stack.push(full)
      } else if (st.isFile() && entry.endsWith('.jsonl')) {
        collected.push({ path: full, mtimeMs: st.mtimeMs })
      }
    }
  }
  collected.sort((a, b) => b.mtimeMs - a.mtimeMs)
  return collected.slice(0, maxFiles).map(c => c.path)
}

function scanCodexHost(
  realRoot: string,
  nowMs: number,
  activeWindowMs: number,
  options?: ScanHostsOptions,
): { sessions: HostSessionSummary[]; diagnostics: HostScanDiagnostics } {
  const codexHome = options?.homes?.codexHome ?? join(homedir(), '.codex')
  const stateDbs = findCodexStateDbs(codexHome)
  const sessionsRoot = join(codexHome, 'sessions')
  const checkedPaths = [...stateDbs, sessionsRoot]
  const byId = new Map<string, HostSessionSummary>()
  let dbError: string | undefined

  // 1. Primary fast read-only source: ~/.codex/state*.sqlite
  for (const dbPath of stateDbs) {
    let db: DatabaseSync | null = null
    try {
      db = new DatabaseSync(dbPath, { readOnly: true })
      const colsRows = db.prepare('PRAGMA table_info(threads)').all() as Array<{ name?: string }>
      const colSet = new Set(colsRows.map(c => c.name).filter((x): x is string => typeof x === 'string'))
      if (!colSet.has('id') || !colSet.has('cwd')) continue

      const selectCols = ['id', 'cwd']
      for (const optCol of ['rollout_path', 'updated_at', 'updated_at_ms', 'title', 'archived', 'git_branch', 'model', 'first_user_message']) {
        if (colSet.has(optCol)) selectCols.push(optCol)
      }
      const orderCol = colSet.has('updated_at') ? 'updated_at' : colSet.has('updated_at_ms') ? 'updated_at_ms' : 'rowid'
      const rows = db.prepare(`SELECT ${selectCols.join(', ')} FROM threads ORDER BY ${orderCol} DESC LIMIT 500`).all() as Array<
        Record<string, unknown>
      >

      for (const row of rows) {
        const sid = typeof row.id === 'string' ? row.id : ''
        const cwd = typeof row.cwd === 'string' ? row.cwd : ''
        if (!sid || !cwd || byId.has(sid)) continue
        const match = matchWorkspacePath(cwd, realRoot)
        if (!match) continue

        const updatedAtMs = parseTimestampMs(row.updated_at_ms ?? row.updated_at, nowMs)
        const archived = row.archived === 1 || row.archived === true
        const active = !archived && nowMs - updatedAtMs <= activeWindowMs
        const status: HostSessionStatus = archived ? 'archived' : active ? 'active' : 'idle'
        const rawTitle =
          (typeof row.title === 'string' && row.title.trim()) ||
          (typeof row.first_user_message === 'string' && row.first_user_message.trim()) ||
          sid
        const rolloutPath = typeof row.rollout_path === 'string' && row.rollout_path ? row.rollout_path : `${dbPath}#${sid}`
        const hintParts = [
          'codex',
          typeof row.model === 'string' && row.model ? row.model : '',
          typeof row.git_branch === 'string' && row.git_branch ? row.git_branch : '',
        ].filter(Boolean)

        byId.set(sid, {
          host: 'codex',
          sessionId: sid,
          updatedAtIso: toIsoSafe(updatedAtMs),
          updatedAtMs: Math.round(updatedAtMs),
          status,
          title: compactText(rawTitle),
          hint: hintParts.join(' · '),
          ...(typeof row.model === 'string' && row.model.trim() ? { model: row.model.trim() } : {}),
          workspaceMatch: match,
          workspacePath: normalizeRepoPath(cwd),
          rawPath: rolloutPath,
          active,
        })
      }
      break
    } catch (err) {
      dbError = err instanceof Error ? err.message : String(err)
    } finally {
      try {
        db?.close()
      } catch {
        // ignore close errors
      }
    }
  }

  // 2. Fallback / supplement: ~/.codex/sessions/**/*.jsonl (skip .jsonl.zst binary files)
  if (existsSync(sessionsRoot)) {
    for (const filePath of collectJsonlFilesBounded(sessionsRoot, 200)) {
      const st = safeStat(filePath)
      if (!st) continue
      try {
        const { head, tail } = readBoundedHeadAndTail(filePath, 8192)
        const firstLine = head.split('\n').find(l => l.trim().length > 0)
        if (!firstLine) continue
        const meta = safeJsonParse(firstLine)
        const payload = meta?.payload && typeof meta.payload === 'object' ? (meta.payload as Record<string, unknown>) : meta
        const cwd = typeof payload?.cwd === 'string' ? payload.cwd : ''
        const match = matchWorkspacePath(cwd, realRoot)
        if (!match) continue

        const sid =
          (typeof payload?.session_id === 'string' && payload.session_id) ||
          (typeof payload?.id === 'string' && payload.id) ||
          basename(filePath, '.jsonl')
        if (byId.has(sid)) continue

        let updatedAtMs = st.mtimeMs
        const codexModel = extractLatestModelFromTailText(tail) ?? extractModelFromObj(meta)
        for (const line of tail.split('\n').reverse()) {
          if (!line.trim()) continue
          const obj = safeJsonParse(line)
          if (obj?.timestamp !== undefined) {
            updatedAtMs = Math.max(updatedAtMs, parseTimestampMs(obj.timestamp, updatedAtMs))
            break
          }
        }
        const active = nowMs - updatedAtMs <= activeWindowMs
        byId.set(sid, {
          host: 'codex',
          sessionId: sid,
          updatedAtIso: toIsoSafe(updatedAtMs),
          updatedAtMs: Math.round(updatedAtMs),
          status: active ? 'active' : 'idle',
          title: compactText(basename(filePath)),
          hint: 'codex-rollout',
          ...(codexModel ? { model: codexModel } : {}),
          workspaceMatch: match,
          workspacePath: normalizeRepoPath(cwd),
          rawPath: filePath,
          active,
        })
      } catch {
        // skip unreadable rollout
      }
    }
  }

  return {
    sessions: [...byId.values()],
    diagnostics: { host: 'codex', checkedPaths, sessionCount: byId.size, error: dbError },
  }
}

function compareHostSessions(a: HostSessionSummary, b: HostSessionSummary): number {
  if (a.active !== b.active) return a.active ? -1 : 1
  const statusWeight = (s: HostSessionStatus): number => (s === 'active' ? 0 : s === 'idle' ? 1 : s === 'ended' ? 2 : s === 'archived' ? 3 : 4)
  const sw = statusWeight(a.status) - statusWeight(b.status)
  if (sw !== 0) return sw
  const mr = MATCH_RANK[a.workspaceMatch] - MATCH_RANK[b.workspaceMatch]
  if (mr !== 0) return mr
  return b.updatedAtMs - a.updatedAtMs
}

export function scanHostsForRepo(
  repoRoot: string,
  preferredHost: HostKind | 'auto' = 'auto',
  options?: ScanHostsOptions,
): MultiHostScanResult {
  const nowMs = options?.nowMs ?? Date.now()
  const activeWindowMs = options?.activeWindowMs ?? DEFAULT_ACTIVE_WINDOW_MS
  const limitPerHost = options?.limitPerHost ?? DEFAULT_LIMIT_PER_HOST
  const realRoot = normalizeRepoPath(repoRoot)

  const kimi = scanKimiHost(repoRoot, realRoot, nowMs, activeWindowMs, options)
  const claude = scanClaudeHost(repoRoot, realRoot, nowMs, activeWindowMs, options)
  const antigravity = scanAntigravityHost(repoRoot, realRoot, nowMs, activeWindowMs, options)
  const codex = scanCodexHost(realRoot, nowMs, activeWindowMs, options)

  const byHost: Record<HostKind, HostSessionSummary[]> = {
    kimi: kimi.sessions.sort(compareHostSessions).slice(0, limitPerHost),
    claude: claude.sessions.sort(compareHostSessions).slice(0, limitPerHost),
    antigravity: antigravity.sessions.sort(compareHostSessions).slice(0, limitPerHost),
    codex: codex.sessions.sort(compareHostSessions).slice(0, limitPerHost),
  }

  const sessions = [...byHost.kimi, ...byHost.claude, ...byHost.antigravity, ...byHost.codex].sort(compareHostSessions)
  const preferredBest = preferredHost !== 'auto' ? (byHost[preferredHost][0] ?? null) : null
  const selectedSession = preferredBest ?? sessions[0] ?? null
  const selectedHost = selectedSession ? selectedSession.host : null

  return {
    repoRoot: realRoot,
    preferredHost,
    selectedHost,
    selectedSession,
    sessions,
    byHost,
    diagnostics: [kimi.diagnostics, claude.diagnostics, antigravity.diagnostics, codex.diagnostics],
    scannedAtIso: toIsoSafe(nowMs),
  }
}

function asRecord(raw: unknown): Record<string, unknown> {
  if (raw !== null && typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, unknown>
  if (typeof raw === 'string' && raw.trim().startsWith('{')) {
    return safeJsonParse(raw) ?? {}
  }
  return {}
}

function classifyGenericTool(
  toolName: string,
  argsObj: Record<string, unknown>,
): { category: ToolCategory; summary: string; targetPath?: string; isWrite: boolean } {
  const low = toolName.toLowerCase()
  const rawPath =
    typeof argsObj.Path === 'string'
      ? argsObj.Path
      : typeof argsObj.path === 'string'
        ? argsObj.path
        : typeof argsObj.file_path === 'string'
          ? argsObj.file_path
          : undefined
  const shortPath = rawPath ? basename(rawPath) : ''

  if (
    low === 'edit_file' ||
    low === 'write_file' ||
    low === 'edit' ||
    low === 'write' ||
    low === 'multi_edit' ||
    low === 'replace_file_content' ||
    low.includes('write_to_file')
  ) {
    if (rawPath && rawPath.includes('HANDOFF.md')) {
      return { category: 'handoff', summary: `${toolName} HANDOFF.md`, targetPath: rawPath, isWrite: true }
    }
    return {
      category: 'code',
      summary: shortPath ? `${toolName} ${shortPath}` : toolName,
      targetPath: rawPath,
      isWrite: true,
    }
  }

  if (
    low === 'read_file' ||
    low === 'view_file' ||
    low === 'read' ||
    low === 'grep' ||
    low === 'glob' ||
    low.startsWith('search_') ||
    low === 'find_by_name' ||
    low === 'grep_search'
  ) {
    return {
      category: 'read',
      summary: shortPath ? `${toolName} ${shortPath}` : toolName,
      targetPath: rawPath,
      isWrite: false,
    }
  }

  if (low === 'run_command' || low === 'bash' || low === 'exec' || low === 'shell' || low === 'terminal') {
    const cmd =
      typeof argsObj.CommandLine === 'string'
        ? argsObj.CommandLine
        : typeof argsObj.command === 'string'
          ? argsObj.command
          : typeof argsObj.cmd === 'string'
            ? argsObj.cmd
            : typeof argsObj.input === 'string'
              ? argsObj.input
              : ''
    const summary = compactText(cmd ? `$ ${cmd}` : toolName, 80)
    if (/\bgit\s+commit\b/.test(cmd)) return { category: 'git_commit', summary, isWrite: false }
    if (/(?:pytest|node\s+--test|vitest|unittest|npm\s+test)/.test(cmd)) return { category: 'test', summary, isWrite: false }
    if (/(?:eval-ultra|validate_pack)/.test(cmd)) return { category: 'eval_ultra', summary, isWrite: false }
    if (/\bsleep\s+\d+/.test(cmd) && !isBenignRestartProbe(cmd)) return { category: 'sleep_poll', summary, isWrite: false }
    if (/\brsi\b|RSI\.py/.test(cmd)) return { category: 'rsi_cli', summary, isWrite: false }
    return { category: 'other', summary, isWrite: false }
  }

  if (low === 'read_board') {
    return { category: 'coord_poll', summary: 'read_board', isWrite: false }
  }

  if (low.includes('browser') || low.includes('cua') || low.includes('playwright')) {
    return { category: 'l4_browser', summary: toolName, isWrite: false }
  }

  if (low.includes('subagent') || low === 'swarm' || low === 'agent' || low === 'task') {
    if (low === 'swarm') {
      const actionVal = String(argsObj.action ?? '').replace(/"/g, '').trim().toLowerCase()
      if (actionVal === 'status') {
        return { category: 'coord_poll', summary: 'swarm status', isWrite: false }
      }
    }
    const roleHint = `${String(argsObj.TypeName ?? '')} ${String(argsObj.subagent_type ?? '')} ${String(argsObj.role ?? '')} ${String(argsObj.Role ?? '')} ${String(argsObj.Prompt ?? argsObj.prompt ?? '')}`.toLowerCase()
    if (roleHint.includes('review') || roleHint.includes('独审') || roleHint.includes('审查')) {
      return { category: 'review_subagent', summary: `${toolName} reviewer`, isWrite: false }
    }
    return { category: 'other', summary: toolName, isWrite: false }
  }

  return { category: 'other', summary: shortPath ? `${toolName} ${shortPath}` : toolName, targetPath: rawPath, isWrite: false }
}

function stripAntigravityRequestWrapper(raw: string): string {
  const withoutMeta = raw.replace(/<ADDITIONAL_METADATA>[\s\S]*/g, '').replace(/<SYSTEM_MESSAGE>[\s\S]*/g, '')
  const match = withoutMeta.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/)
  const text = match ? match[1] : withoutMeta.replace(/<\/?USER_REQUEST>/g, '')
  return text.trim()
}

export function parseHostTranscriptLine(
  host: Exclude<HostKind, 'kimi'>,
  rawLine: string,
  ctx: { turnSeq: number; stepSeq: number },
): { events: ObserverEvent[]; model?: string } {
  const trimmed = rawLine.trim()
  if (!trimmed) return { events: [] }
  const obj = safeJsonParse(trimmed)
  if (!obj) return { events: [] }

  const events: ObserverEvent[] = []
  let model: string | undefined

  if (host === 'antigravity') {
    const ts = parseTimestampMs(obj.created_at, Date.now())
    const typ = typeof obj.type === 'string' ? obj.type : ''
    if (typ === 'USER_INPUT' && obj.source === 'USER_EXPLICIT') {
      const content = typeof obj.content === 'string' ? stripAntigravityRequestWrapper(obj.content) : ''
      if (content) {
        ctx.turnSeq += 1
        ctx.stepSeq = 0
        const turnId = String(ctx.turnSeq)
        events.push({ type: 'turn.start', ts, turnId, source: 'user', summary: compactText(content, 80) })
        events.push({ type: 'user.prompt', ts, turnId, text: content })
      }
      return { events }
    }
    if (typ === 'PLANNER_RESPONSE') {
      if (ctx.turnSeq === 0) ctx.turnSeq = 1
      const turnId = String(ctx.turnSeq)
      if (typeof obj.model === 'string' && obj.model.trim()) model = obj.model.trim()
      const inUncached = Number(obj.input_tokens ?? 0)
      const cacheRead = Number(obj.cache_read_tokens ?? 0)
      const outTok = Number(obj.output_tokens ?? 0)
      const inTotal = (Number.isFinite(inUncached) ? inUncached : 0) + (Number.isFinite(cacheRead) ? cacheRead : 0)
      const safeOut = Number.isFinite(outTok) ? outTok : 0
      if (inTotal + safeOut > 0) {
        events.push({
          type: 'usage',
          ts,
          turnId,
          inputTokens: inTotal,
          inputUncached: Number.isFinite(inUncached) ? inUncached : 0,
          inputCacheRead: Number.isFinite(cacheRead) ? cacheRead : 0,
          inputCacheCreation: 0,
          outputTokens: safeOut,
          totalTokens: inTotal + safeOut,
        })
        events.push({ type: 'context.tokens', ts, tokens: inTotal })
      }
      const calls = Array.isArray(obj.tool_calls) ? obj.tool_calls : []
      if (calls.length > 0) {
        for (const rawTc of calls) {
          if (!rawTc || typeof rawTc !== 'object') continue
          const tc = rawTc as Record<string, unknown>
          const toolName = typeof tc.name === 'string' ? tc.name : 'tool'
          const argsObj = asRecord(tc.args)
          ctx.stepSeq += 1
          const cls = classifyGenericTool(toolName, argsObj)
          events.push({
            type: 'tool.call',
            ts,
            turnId,
            step: ctx.stepSeq,
            toolName,
            category: cls.category,
            summary: cls.summary,
            targetPath: cls.targetPath,
            isWrite: cls.isWrite,
          })
        }
        events.push({ type: 'agent.evidence', ts, state: 'verified_working' })
      } else {
        events.push({ type: 'turn.end', ts, turnId, reason: 'done', model })
      }
      return { events, model }
    }
    if (typ === 'GENERIC' && obj.status === 'RUNNING') {
      events.push({ type: 'agent.evidence', ts, state: 'verified_working' })
      return { events }
    }
    return { events }
  }

  if (host === 'claude') {
    const ts = parseTimestampMs(obj.timestamp, Date.now())
    const typ = typeof obj.type === 'string' ? obj.type : ''
    const msg = obj.message && typeof obj.message === 'object' ? (obj.message as Record<string, unknown>) : null
    if (typ === 'user' && msg) {
      const contentRaw = msg.content
      let userText = ''
      if (typeof contentRaw === 'string') {
        userText = contentRaw.trim()
      } else if (Array.isArray(contentRaw)) {
        const textBlocks = contentRaw.filter(
          (b): b is { type?: unknown; text?: unknown } => b !== null && typeof b === 'object' && (b as { type?: unknown }).type === 'text',
        )
        userText = textBlocks.map(b => (typeof b.text === 'string' ? b.text : '')).join(' ').trim()
      }
      if (userText) {
        ctx.turnSeq += 1
        ctx.stepSeq = 0
        const turnId = String(ctx.turnSeq)
        events.push({ type: 'turn.start', ts, turnId, source: 'user', summary: compactText(userText, 80) })
        events.push({ type: 'user.prompt', ts, turnId, text: userText })
      }
      return { events }
    }
    if (typ === 'assistant' && msg) {
      if (ctx.turnSeq === 0) ctx.turnSeq = 1
      const turnId = String(ctx.turnSeq)
      if (typeof msg.model === 'string' && msg.model.trim() && msg.model !== '<synthetic>') {
        model = msg.model.trim()
      }
      const usage = msg.usage && typeof msg.usage === 'object' ? (msg.usage as Record<string, unknown>) : null
      if (usage) {
        const inUncached = Number(usage.input_tokens ?? 0)
        const cacheRead = Number(usage.cache_read_input_tokens ?? 0)
        const cacheCreate = Number(usage.cache_creation_input_tokens ?? 0)
        const outTok = Number(usage.output_tokens ?? 0)
        const inTotal = inUncached + cacheRead + cacheCreate
        if (inTotal + outTok > 0) {
          events.push({
            type: 'usage',
            ts,
            turnId,
            inputTokens: inTotal,
            inputUncached: inUncached,
            inputCacheRead: cacheRead,
            inputCacheCreation: cacheCreate,
            outputTokens: outTok,
            totalTokens: inTotal + outTok,
          })
          events.push({ type: 'context.tokens', ts, tokens: inTotal })
        }
      }
      const blocks = Array.isArray(msg.content) ? msg.content : []
      let sawToolUse = false
      for (const blk of blocks) {
        if (!blk || typeof blk !== 'object') continue
        const b = blk as Record<string, unknown>
        if (b.type === 'tool_use') {
          sawToolUse = true
          const toolName = typeof b.name === 'string' ? b.name : 'tool'
          const cls = classifyGenericTool(toolName, asRecord(b.input))
          ctx.stepSeq += 1
          events.push({
            type: 'tool.call',
            ts,
            turnId,
            step: ctx.stepSeq,
            toolName,
            category: cls.category,
            summary: cls.summary,
            targetPath: cls.targetPath,
            isWrite: cls.isWrite,
          })
        }
      }
      if (sawToolUse) {
        events.push({ type: 'agent.evidence', ts, state: 'verified_working' })
      } else {
        events.push({ type: 'turn.end', ts, turnId, reason: 'done', model })
      }
      return { events, model }
    }
    return { events }
  }

  // codex rollout-*.jsonl
  const ts = parseTimestampMs(obj.timestamp, Date.now())
  const typ = typeof obj.type === 'string' ? obj.type : ''
  const pl = obj.payload && typeof obj.payload === 'object' ? (obj.payload as Record<string, unknown>) : null
  if (!pl) return { events }

  if (typ === 'turn_context') {
    if (typeof pl.model === 'string' && pl.model.trim()) model = pl.model.trim()
    return { events, model }
  }
  if (typ === 'event_msg' && pl.type === 'task_started') {
    ctx.turnSeq += 1
    ctx.stepSeq = 0
    events.push({ type: 'turn.start', ts, turnId: String(ctx.turnSeq), source: 'user' })
    return { events }
  }
  if (typ === 'response_item' && pl.type === 'message' && pl.role === 'user') {
    if (ctx.turnSeq === 0) ctx.turnSeq = 1
    const text = extractTextContent(pl.content)
    if (text) {
      events.push({ type: 'user.prompt', ts, turnId: String(ctx.turnSeq), text })
    }
    return { events }
  }
  if (typ === 'response_item' && (pl.type === 'function_call' || pl.type === 'custom_tool_call')) {
    if (ctx.turnSeq === 0) ctx.turnSeq = 1
    const turnId = String(ctx.turnSeq)
    const toolName = typeof pl.name === 'string' ? pl.name : 'tool'
    const argsRaw = pl.type === 'custom_tool_call' ? pl.input : pl.arguments
    const argsObj = typeof argsRaw === 'string' && !argsRaw.trim().startsWith('{') ? { input: argsRaw } : asRecord(argsRaw)
    ctx.stepSeq += 1
    const cls = classifyGenericTool(toolName, argsObj)
    events.push({
      type: 'tool.call',
      ts,
      turnId,
      step: ctx.stepSeq,
      toolName,
      category: cls.category,
      summary: cls.summary,
      targetPath: cls.targetPath,
      isWrite: cls.isWrite,
    })
    events.push({ type: 'agent.evidence', ts, state: 'verified_working' })
    return { events }
  }
  if (typ === 'token_usage_record') {
    const usage = pl.usage && typeof pl.usage === 'object' ? (pl.usage as Record<string, unknown>) : null
    if (usage) {
      const inUncached = Number(usage.input_tokens ?? 0)
      const cacheRead = Number(usage.cached_input_tokens ?? 0)
      const cacheCreate = Number(usage.cache_write_input_tokens ?? 0)
      const outTok = Number(usage.output_tokens ?? 0)
      const inTotal = inUncached + cacheRead + cacheCreate
      if (inTotal + outTok > 0) {
        events.push({
          type: 'usage',
          ts,
          turnId: String(Math.max(1, ctx.turnSeq)),
          inputTokens: inTotal,
          inputUncached: inUncached,
          inputCacheRead: cacheRead,
          inputCacheCreation: cacheCreate,
          outputTokens: outTok,
          totalTokens: inTotal + outTok,
        })
        events.push({ type: 'context.tokens', ts, tokens: inTotal })
      }
    }
    return { events }
  }
  return { events }
}

export class GenericHostFollower {
  #session: HostSessionSummary
  #engine: WatchEngine
  #repoRoot: string
  #tail: FileTailState
  #ctx = { turnSeq: 0, stepSeq: 0 }
  #initialized = false
  #lastRepoProbeAt = 0

  constructor(session: HostSessionSummary, engine: WatchEngine, repoRoot: string) {
    this.#session = session
    this.#engine = engine
    this.#repoRoot = repoRoot
    this.#tail = createTailState(session.rawPath)
    this.#engine.setSessionMeta({
      sessionId: session.sessionId,
      sessionTitle: session.title,
      host: session.host,
      repoRoot: session.workspacePath ?? repoRoot,
      model: session.model,
    })
  }

  poll(includeRepo = false): { newEvents: number } {
    const nowMs = Date.now()
    let newEvents = 0
    if (this.#session.host !== 'kimi' && safeStat(this.#session.rawPath)?.isFile()) {
      const lines = readTailLines(this.#tail)
      for (const line of lines) {
        const parsed = parseHostTranscriptLine(this.#session.host, line, this.#ctx)
        if (parsed.model) {
          this.#engine.setSessionMeta({ model: parsed.model })
        }
        for (const ev of parsed.events) {
          this.#engine.ingest(ev)
          newEvents += 1
        }
      }
    }

    if (!this.#initialized || includeRepo || nowMs - this.#lastRepoProbeAt >= 5000) {
      this.#lastRepoProbeAt = nowMs
      this.#engine.ingest(probeRepoSnapshot(this.#repoRoot))
    }

    const st = safeStat(this.#session.rawPath)
    const mtimeMs = st?.mtimeMs ?? this.#session.updatedAtMs
    if (newEvents > 0 || nowMs - mtimeMs <= 120_000) {
      this.#engine.ingest({ type: 'agent.evidence', ts: Math.max(nowMs, mtimeMs), state: 'verified_working' })
    }

    this.#initialized = true
    return { newEvents }
  }

  loadAllForReplay(): ObserverEvent[] {
    const all: ObserverEvent[] = []
    if (this.#session.host !== 'kimi' && safeStat(this.#session.rawPath)?.isFile()) {
      const ctx = { turnSeq: 0, stepSeq: 0 }
      const raw = readFileSync(this.#session.rawPath, 'utf8')
      for (const line of raw.split('\n')) {
        if (!line.trim()) continue
        const parsed = parseHostTranscriptLine(this.#session.host, line, ctx)
        all.push(...parsed.events)
      }
    }
    all.sort((a, b) => a.ts - b.ts)
    all.push(probeRepoSnapshot(this.#repoRoot))
    return all
  }
}
