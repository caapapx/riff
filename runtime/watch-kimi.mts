import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, existsSync, fstatSync, openSync, readdirSync, readFileSync, readSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { DEFAULT_CHILD_STALE_MS, WatchEngine } from './watch-model.mts'
import type { AgentEvidenceState, ObserverEvent, ToolCategory, WaitEvidence } from './watch-model.mts'

const PACKAGE_ROOT = dirname(dirname(fileURLToPath(import.meta.url)))

export type FileTailState = {
  path: string
  offset: number
  leftover: Buffer
}

export type DiscoveredSession = {
  sessionId: string
  sessionDir: string
  statePath?: string
  mainWirePath: string
  title: string
  cwd: string
  locked: boolean
}

type KimiStateJson = {
  id?: string
  cwd?: string
  title?: string
  agents?: Record<string, { homedir?: string; type?: string; labels?: { profileName?: string } }>
}

type SubagentTrack = {
  agentId: string
  profileName: string
  wirePath: string
  tail: FileTailState
  startedAt: number
  ended: boolean
  lastSize: number
  lastEmittedAt: number
  lastProgressAt: number
}

function safeJsonParse(line: string): Record<string, unknown> | null {
  try {
    const val: unknown = JSON.parse(line)
    return val !== null && typeof val === 'object' && !Array.isArray(val) ? (val as Record<string, unknown>) : null
  } catch {
    return null
  }
}

export function createTailState(path: string): FileTailState {
  return { path, offset: 0, leftover: Buffer.alloc(0) }
}

export function readTailLines(state: FileTailState): string[] {
  if (!existsSync(state.path)) return []
  const fd = openSync(state.path, 'r')
  try {
    const st = fstatSync(fd)
    if (st.size < state.offset) {
      state.offset = 0
      state.leftover = Buffer.alloc(0)
    }
    const delta = st.size - state.offset
    if (delta <= 0) return []
    const chunk = Buffer.allocUnsafe(delta)
    let readTotal = 0
    while (readTotal < delta) {
      const n = readSync(fd, chunk, readTotal, delta - readTotal, state.offset + readTotal)
      if (n <= 0) break
      readTotal += n
    }
    state.offset += readTotal
    const combined = state.leftover.length > 0 ? Buffer.concat([state.leftover, chunk.subarray(0, readTotal)]) : chunk.subarray(0, readTotal)
    const lastNl = combined.lastIndexOf(0x0a)
    if (lastNl === -1) {
      state.leftover = Buffer.from(combined)
      return []
    }
    const complete = combined.subarray(0, lastNl)
    state.leftover = Buffer.from(combined.subarray(lastNl + 1))
    return complete.toString('utf8').split('\n').filter(l => l.trim().length > 0)
  } finally {
    closeSync(fd)
  }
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

function readLockedSessions(kimiHome: string): Set<string> {
  const locked = new Set<string>()
  const lockDir = join(kimiHome, 'locks/sessions')
  if (!existsSync(lockDir)) return locked
  for (const name of readdirSync(lockDir)) {
    if (!name.endsWith('.lock')) continue
    try {
      const data = safeJsonParse(readFileSync(join(lockDir, name), 'utf8'))
      const pid = typeof data?.pid === 'number' ? data.pid : 0
      const sid = name.replace(/\.lock$/, '')
      if (pid === 0 || isPidAlive(pid)) locked.add(sid)
    } catch {
      // ignore malformed lock
    }
  }
  return locked
}

export function discoverKimiSession(opts: { root: string; session?: string; kimiHome?: string }): DiscoveredSession | null {
  const kimiHome = opts.kimiHome ?? join(homedir(), '.kimi-code')
  if (opts.session) {
    const p = realpathSync(opts.session)
    if (p.endsWith('.jsonl') && existsSync(p)) {
      const sessionDir = dirname(dirname(dirname(p)))
      const statePath = join(sessionDir, 'state.json')
      const state = existsSync(statePath) ? (safeJsonParse(readFileSync(statePath, 'utf8')) as KimiStateJson | null) : null
      return {
        sessionId: state?.id ?? basename(sessionDir),
        sessionDir,
        statePath: existsSync(statePath) ? statePath : undefined,
        mainWirePath: p,
        title: state?.title ?? basename(p),
        cwd: state?.cwd ?? opts.root,
        locked: false,
      }
    }
    const statePath = join(p, 'state.json')
    const mainWirePath = join(p, 'agents/main/wire.jsonl')
    if (existsSync(mainWirePath)) {
      const state = existsSync(statePath) ? (safeJsonParse(readFileSync(statePath, 'utf8')) as KimiStateJson | null) : null
      return {
        sessionId: state?.id ?? basename(p),
        sessionDir: p,
        statePath: existsSync(statePath) ? statePath : undefined,
        mainWirePath,
        title: state?.title ?? basename(p),
        cwd: state?.cwd ?? opts.root,
        locked: false,
      }
    }
    return null
  }

  const sessionsRoot = join(kimiHome, 'sessions')
  if (!existsSync(sessionsRoot)) return null
  const targetRoot = realpathSync(opts.root)
  const lockedIds = readLockedSessions(kimiHome)
  const candidates: Array<DiscoveredSession & { mtimeMs: number }> = []

  for (const wdEntry of readdirSync(sessionsRoot)) {
    const wdDir = join(sessionsRoot, wdEntry)
    let stWd
    try {
      stWd = statSync(wdDir)
    } catch {
      continue
    }
    if (!stWd.isDirectory()) continue
    for (const sessEntry of readdirSync(wdDir)) {
      const sessDir = join(wdDir, sessEntry)
      const statePath = join(sessDir, 'state.json')
      const mainWirePath = join(sessDir, 'agents/main/wire.jsonl')
      if (!existsSync(statePath) || !existsSync(mainWirePath)) continue
      try {
        const state = safeJsonParse(readFileSync(statePath, 'utf8')) as KimiStateJson | null
        if (!state?.cwd) continue
        let cwdReal = state.cwd
        try {
          cwdReal = realpathSync(state.cwd)
        } catch {
          // keep original string
        }
        if (cwdReal !== targetRoot) continue
        const wireStat = statSync(mainWirePath)
        const sid = state.id ?? sessEntry
        candidates.push({
          sessionId: sid,
          sessionDir: sessDir,
          statePath,
          mainWirePath,
          title: state.title ?? sid,
          cwd: cwdReal,
          locked: lockedIds.has(sid),
          mtimeMs: wireStat.mtimeMs,
        })
      } catch {
        // skip unreadable session
      }
    }
  }

  if (candidates.length === 0) return null
  candidates.sort((a, b) => {
    if (a.locked !== b.locked) return a.locked ? -1 : 1
    return b.mtimeMs - a.mtimeMs
  })
  const best = candidates[0]
  return {
    sessionId: best.sessionId,
    sessionDir: best.sessionDir,
    statePath: best.statePath,
    mainWirePath: best.mainWirePath,
    title: best.title,
    cwd: best.cwd,
    locked: best.locked,
  }
}

function extractInputText(raw: unknown): string {
  if (typeof raw === 'string') return raw
  if (!Array.isArray(raw)) return ''
  return raw
    .map(part => {
      if (part !== null && typeof part === 'object' && 'text' in part && typeof (part as { text?: unknown }).text === 'string') {
        return (part as { text: string }).text
      }
      return ''
    })
    .filter(Boolean)
    .join(' ')
    .trim()
}

function classifyTool(toolName: string, args: Record<string, unknown> | string): { category: ToolCategory; summary: string; targetPath?: string; isWrite: boolean } {
  const argsObj = typeof args === 'string' ? safeJsonParse(args) ?? {} : args
  const strVal = (key: string) => (typeof argsObj[key] === 'string' ? (argsObj[key] as string) : '')

  if (toolName === 'Edit' || toolName === 'Write' || toolName === 'MultiEdit' || toolName === 'NotebookEdit') {
    const p = strVal('path') || strVal('file_path')
    const base = p ? basename(p) : 'file'
    if (p.includes('HANDOFF.md')) return { category: 'handoff', summary: `${toolName} ${base}`, targetPath: p, isWrite: true }
    return { category: 'code', summary: base, targetPath: p, isWrite: true }
  }
  if (toolName === 'Read' || toolName === 'Grep' || toolName === 'Glob') {
    const p = strVal('path') || strVal('pattern')
    return { category: 'read', summary: `${toolName} ${basename(p) || p}`.slice(0, 44), targetPath: strVal('path') || undefined, isWrite: false }
  }
  if (toolName === 'Skill') {
    const sk = strVal('skill')
    if (sk === 'eval-ultra') return { category: 'eval_ultra', summary: `Skill ${sk}: ${strVal('args').slice(0, 32)}`, isWrite: false }
    if (sk.startsWith('rsi') || sk === 'damn' || sk.startsWith('speckit')) {
      return { category: 'rsi_skill', summary: `${sk} ${strVal('args').slice(0, 28)}`, isWrite: false }
    }
    return { category: 'other', summary: `Skill ${sk}`, isWrite: false }
  }
  if (toolName === 'Agent' || toolName === 'Task' || toolName === 'subagent_run' || toolName === 'invoke_subagent' || toolName === 'spawn_agent') {
    const sub = strVal('subagent_type') || strVal('name') || strVal('target') || strVal('resume')
    const desc = strVal('description') || strVal('prompt').slice(0, 32) || sub || 'subagent'
    if (sub.includes('review') || desc.includes('审')) {
      return { category: 'review_subagent', summary: `${sub || 'agent'}: ${desc}`.slice(0, 44), isWrite: false }
    }
    return { category: 'other', summary: `${sub || 'agent'}: ${desc}`.slice(0, 44), isWrite: false }
  }
  if (toolName.includes('browser')) {
    const op = strVal('operation') || toolName
    const url = strVal('url')
    return { category: 'l4_browser', summary: `${op}${url ? ' ' + url : ''}`.slice(0, 44), isWrite: false }
  }
  if (toolName === 'Bash' || toolName === 'Shell') {
    const cmd = strVal('command').trim()
    const low = cmd.toLowerCase()
    if (/^\s*sleep\b/.test(low)) return { category: 'sleep_poll', summary: cmd.slice(0, 36), isWrite: false }
    if (low.includes('validate_pack.py') || low.includes('eval-ultra')) {
      return { category: 'eval_ultra', summary: cmd.slice(0, 44), isWrite: false }
    }
    if (low.includes('check-handoff-budget')) {
      return { category: 'handoff', summary: 'check-handoff-budget.py', isWrite: false }
    }
    if (/(?:^|\s|&&|;)git\s+commit\b/.test(low)) {
      return { category: 'git_commit', summary: cmd.slice(0, 44), isWrite: false }
    }
    if (low.includes('scripts/rsi/') || /\brsi\s+(session|delivery|eval|weigh|review-metrics)\b/.test(low) || low.includes('runtime/session.mts')) {
      return { category: 'rsi_cli', summary: cmd.slice(0, 44), isWrite: false }
    }
    if (/\b(pytest|vitest|unittest|npm\s+run\s+(test|build)|tsc)\b/.test(low)) {
      return { category: 'test', summary: cmd.slice(0, 44), isWrite: false }
    }
    return { category: 'other', summary: cmd.slice(0, 44), isWrite: false }
  }
  return { category: 'other', summary: toolName, isWrite: false }
}

function strField(obj: Record<string, unknown>, ...keys: string[]): string {
  for (const key of keys) {
    if (typeof obj[key] === 'string' && (obj[key] as string).trim()) return (obj[key] as string).trim()
  }
  return ''
}

function extractQuestionReason(argsObj: Record<string, unknown>, fallback: string): string {
  const direct = strField(argsObj, 'question', 'prompt', 'reason', 'message')
  if (direct) return direct.slice(0, 140)
  if (Array.isArray(argsObj.questions) && argsObj.questions.length > 0) {
    const first = argsObj.questions[0]
    if (first !== null && typeof first === 'object' && typeof (first as { question?: unknown }).question === 'string') {
      return (first as { question: string }).question.slice(0, 140)
    }
  }
  return fallback
}

function normalizeWireEvidenceState(raw: string): AgentEvidenceState | null {
  const low = raw.trim().toLowerCase()
  if (!low) return null
  if (low === 'waiting_user' || low === 'ask_question' || low === 'awaiting_user' || low === 'user_input' || low === 'clarification' || low === 'approval_required') {
    return 'waiting_user'
  }
  if (low === 'monitoring_child' || low === 'subagent_run' || low === 'waiting_child' || low === 'awaiting_subagent' || low === 'delegated') {
    return 'monitoring_child'
  }
  if (low === 'verified_working' || low === 'working' || low === 'running' || low === 'active') {
    return 'verified_working'
  }
  if (low === 'idle' || low === 'done' || low === 'completed') {
    return 'idle'
  }
  if (low === 'unverifiable' || low === 'stale' || low === 'missing_evidence' || low === 'unknown' || low === 'stalled' || low === 'timeout') {
    return 'unverifiable'
  }
  return null
}

function buildWireWaitEvidence(obj: Record<string, unknown>, defaultSource: string, defaultReason: string): WaitEvidence {
  const rawWe = obj.waitEvidence !== null && typeof obj.waitEvidence === 'object' ? (obj.waitEvidence as Record<string, unknown>) : null
  const source = rawWe ? strField(rawWe, 'source') || defaultSource : strField(obj, 'source') || defaultSource
  const target = rawWe ? strField(rawWe, 'target') || undefined : strField(obj, 'target', 'agentId', 'childId', 'subagentId') || undefined
  const elapsedRaw = rawWe && typeof rawWe.elapsedMs === 'number' ? rawWe.elapsedMs : typeof obj.elapsedMs === 'number' ? obj.elapsedMs : undefined
  const reason = rawWe ? strField(rawWe, 'reason') || defaultReason : strField(obj, 'reason', 'message', 'detail') || defaultReason
  return {
    source,
    ...(target ? { target } : {}),
    ...(elapsedRaw !== undefined && Number.isFinite(elapsedRaw) ? { elapsedMs: Math.max(0, elapsedRaw) } : {}),
    reason: reason.slice(0, 180),
  }
}

export function deriveKimiAgentEvidence(
  events: readonly ObserverEvent[],
  nowMs = Date.now(),
  opts?: { childStaleMs?: number; delegationMissingMs?: number },
): { agentState: AgentEvidenceState; waitEvidence?: WaitEvidence } {
  const engine = new WatchEngine({
    recordHistory: false,
    childStaleMs: opts?.childStaleMs,
    delegationMissingMs: opts?.delegationMissingMs,
  })
  for (const ev of events) engine.ingest(ev)
  const snap = engine.getSnapshot(nowMs)
  return {
    agentState: snap.agentState,
    ...(snap.waitEvidence ? { waitEvidence: snap.waitEvidence } : {}),
  }
}

export function parseKimiWireLine(line: string, agentId = 'main'): ObserverEvent[] {
  const obj = safeJsonParse(line)
  if (!obj) return []
  const ts = typeof obj.time === 'number' ? obj.time : Date.now()
  const type = typeof obj.type === 'string' ? obj.type : ''
  const events: ObserverEvent[] = []

  if (type === 'turn.prompt' && agentId === 'main') {
    const turnId = String(obj.turnId ?? '')
    const origin = (obj.origin !== null && typeof obj.origin === 'object' ? (obj.origin as { kind?: unknown }).kind : undefined)
    const originKind = typeof origin === 'string' ? origin : ''
    const text = extractInputText(obj.input)
    let source: 'user' | 'skill' | 'goal_continue' | 'task_notif' | 'system' = 'system'
    if (originKind === 'user') source = 'user'
    else if (originKind === 'skill_activation') source = 'skill'
    else if (text.startsWith('Continue working toward the active goal')) source = 'goal_continue'
    else if (text.startsWith('<notification ')) source = 'task_notif'

    events.push({ type: 'turn.start', ts, turnId, source, summary: source === 'user' ? text.slice(0, 100) : undefined })
    if (source === 'user' && text) {
      events.push({ type: 'user.prompt', ts, turnId, text })
    } else if (source === 'skill') {
      const m = /skill "([^"]+)"/.exec(text)
      events.push({ type: 'user.prompt', ts, turnId, text: text.slice(0, 120), isSkillActivation: true, skillName: m?.[1] })
    }
    return events
  }

  if (type === 'turn.ended' && agentId === 'main') {
    const rm = obj.replyModel !== null && typeof obj.replyModel === 'object' ? (obj.replyModel as { model?: unknown }) : null
    const reason = typeof obj.reason === 'string' ? obj.reason : undefined
    events.push({
      type: 'turn.end',
      ts,
      turnId: String(obj.turnId ?? ''),
      reason,
      durationMs: typeof obj.durationMs === 'number' ? obj.durationMs : undefined,
      model: typeof rm?.model === 'string' ? rm.model : undefined,
    })
    const cue = strField(obj, 'reason', 'stopReason', 'status')
    const mapped = obj.waitingForUser === true ? 'waiting_user' : normalizeWireEvidenceState(cue)
    if (mapped === 'waiting_user' || mapped === 'monitoring_child' || mapped === 'unverifiable') {
      const waitEvidence = buildWireWaitEvidence(
        obj,
        'turn.ended',
        mapped === 'waiting_user'
          ? `Turn ended awaiting user input (${cue || 'waitingForUser'})`
          : mapped === 'monitoring_child'
            ? `Turn ended monitoring delegated child (${cue})`
            : `Turn ended with unverifiable status (${cue})`,
      )
      if (mapped === 'waiting_user' && !waitEvidence.target) waitEvidence.target = 'user'
      events.push({ type: 'agent.evidence', ts, agentId, state: mapped, waitEvidence })
    }
    return events
  }

  if (type === 'token_counting.measured') {
    const tokens = typeof obj.tokens === 'number' ? obj.tokens : 0
    if (tokens > 0) events.push({ type: 'context.tokens', ts, agentId, tokens })
    return events
  }

  if (type === 'usage.record') {
    const u = obj.usage !== null && typeof obj.usage === 'object' ? (obj.usage as Record<string, unknown>) : {}
    const hasKimiFields = u.inputOther !== undefined || u.inputCacheRead !== undefined || u.output !== undefined
    const inputUncached = Number(hasKimiFields ? (u.inputOther ?? 0) : (u.inputTokens ?? u.promptTokens ?? 0)) || 0
    const inputCacheRead = Number(u.inputCacheRead ?? u.cachedTokens ?? 0) || 0
    const inputCacheCreation = Number(u.inputCacheCreation ?? 0) || 0
    const inputTokens = inputUncached + inputCacheRead + inputCacheCreation
    const outputTokens = Number(hasKimiFields ? (u.output ?? 0) : (u.outputTokens ?? u.completionTokens ?? 0)) || 0
    const totalTokens = Number(u.totalTokens ?? inputTokens + outputTokens) || 0
    if (totalTokens > 0) {
      events.push({
        type: 'usage',
        ts,
        turnId: obj.turnId !== undefined ? String(obj.turnId) : undefined,
        agentId,
        inputTokens,
        inputUncached,
        inputCacheRead,
        inputCacheCreation,
        outputTokens,
        totalTokens,
      })
    }
    return events
  }

  if (type === 'context.append_loop_event') {
    const ev = obj.event !== null && typeof obj.event === 'object' ? (obj.event as Record<string, unknown>) : null
    if (!ev) return events
    const et = typeof ev.type === 'string' ? ev.type : ''
    const turnId = String(ev.turnId ?? '')
    const step = typeof ev.step === 'number' ? ev.step : undefined
    if (et === 'tool.call') {
      const toolName = String(ev.toolName ?? ev.name ?? '?')
      const rawArgs = ev.arguments ?? ev.input ?? ev.toolInput ?? ev.args ?? {}
      const args = typeof rawArgs === 'string' || (rawArgs !== null && typeof rawArgs === 'object') ? (rawArgs as Record<string, unknown> | string) : {}
      const classified = classifyTool(toolName, args)
      events.push({
        type: 'tool.call',
        ts,
        turnId,
        step,
        agentId,
        toolName,
        category: classified.category,
        summary: classified.summary,
        targetPath: classified.targetPath,
        isWrite: classified.isWrite,
      })
      if (agentId === 'main') {
        const lowTool = toolName.toLowerCase()
        const argsObj = typeof args === 'string' ? safeJsonParse(args) ?? {} : args
        if (/^(?:ask_?question|ask_?user|askuserquestion|request_user_input)$/.test(lowTool) || lowTool.includes('ask_question')) {
          events.push({
            type: 'agent.evidence',
            ts,
            agentId,
            state: 'waiting_user',
            waitEvidence: {
              source: toolName,
              target: 'user',
              reason: extractQuestionReason(argsObj, `Waiting for user response via ${toolName}`),
            },
          })
        } else if (
          classified.category === 'review_subagent' ||
          /^(?:agent|task|subagent_run|invoke_subagent|spawn_agent|swarm_wait)$/.test(lowTool)
        ) {
          const target = strField(argsObj, 'agentId', 'target', 'subagent_type', 'name', 'resume') || classified.summary
          events.push({
            type: 'agent.evidence',
            ts,
            agentId,
            state: 'monitoring_child',
            waitEvidence: {
              source: toolName,
              target,
              reason: `Monitoring delegated ${toolName}: ${classified.summary}`,
            },
          })
        }
      }
    } else if (et === 'tool.result') {
      const toolName = String(ev.toolName ?? ev.name ?? '?')
      const resObj = ev.result !== null && typeof ev.result === 'object' ? (ev.result as Record<string, unknown>) : null
      const isErr = Boolean(ev.isError || ev.error || resObj?.isError || resObj?.error)
      const out =
        typeof ev.result === 'string'
          ? ev.result
          : resObj
            ? String(resObj.output ?? resObj.text ?? '')
            : typeof ev.output === 'string'
              ? ev.output
              : ''
      events.push({
        type: 'tool.result',
        ts,
        turnId,
        agentId,
        toolName,
        ok: !isErr,
        summary: out.slice(-400),
      })
      if (agentId === 'main' && isErr) {
        const lowTool = toolName.toLowerCase()
        if (/^(?:agent|task|subagent_run|invoke_subagent|spawn_agent)$/.test(lowTool) && /timeout|stale|unverifiable|missing/i.test(out)) {
          events.push({
            type: 'agent.evidence',
            ts,
            agentId,
            state: 'unverifiable',
            waitEvidence: {
              source: toolName,
              reason: out.slice(0, 140) || `${toolName} ended without verifiable child output`,
            },
          })
        }
      }
    } else if (et === 'ask_question' || et === 'waiting_user') {
      events.push({
        type: 'agent.evidence',
        ts,
        agentId,
        state: 'waiting_user',
        waitEvidence: buildWireWaitEvidence(ev, et, extractQuestionReason(ev, 'Waiting for user input')),
      })
    } else if (et === 'subagent.run' || et === 'subagent_run' || et === 'monitoring_child') {
      events.push({
        type: 'agent.evidence',
        ts,
        agentId,
        state: 'monitoring_child',
        waitEvidence: buildWireWaitEvidence(ev, et, 'Monitoring delegated subagent run'),
      })
    } else if (et === 'agent.status' || et === 'status.update' || et === 'agent.evidence') {
      const state = normalizeWireEvidenceState(strField(ev, 'state', 'status', 'phase', 'cue'))
      if (state) {
        events.push({
          type: 'agent.evidence',
          ts,
          agentId,
          state,
          ...(state === 'verified_working' || state === 'idle'
            ? {}
            : { waitEvidence: buildWireWaitEvidence(ev, et, `Status cue: ${state}`) }),
        })
      }
    }
    return events
  }

  if (type === 'ask_question' || type === 'user_input.requested' || type === 'approval.request') {
    const we = buildWireWaitEvidence(obj, type, extractQuestionReason(obj, `Waiting for user response (${type})`))
    if (!we.target) we.target = 'user'
    events.push({ type: 'agent.evidence', ts, agentId, state: 'waiting_user', waitEvidence: we })
    return events
  }

  if (type === 'subagent.run' || type === 'subagent_run' || type === 'subagent.started') {
    const we = buildWireWaitEvidence(obj, type, 'Monitoring delegated subagent run')
    events.push({ type: 'agent.evidence', ts, agentId, state: 'monitoring_child', waitEvidence: we })
    return events
  }

  if (type === 'agent.status' || type === 'status.update' || type === 'agent.evidence') {
    const state = normalizeWireEvidenceState(strField(obj, 'state', 'status', 'phase', 'cue'))
    if (state) {
      events.push({
        type: 'agent.evidence',
        ts,
        agentId,
        state,
        ...(state === 'verified_working' || state === 'idle'
          ? {}
          : { waitEvidence: buildWireWaitEvidence(obj, type, `Wire status cue: ${state}`) }),
      })
    }
  }
  return events
}

function readKitBundleSha(): string | null {
  try {
    const manifestPath = join(PACKAGE_ROOT, 'integration/release-files.json')
    const names = JSON.parse(readFileSync(manifestPath, 'utf8')) as string[]
    const files: Record<string, string> = {}
    for (const name of names) {
      files[name] = createHash('sha256').update(readFileSync(join(PACKAGE_ROOT, name))).digest('hex')
    }
    const sorted: Record<string, string> = {}
    for (const k of Object.keys(files).sort()) sorted[k] = files[k]
    return createHash('sha256').update(JSON.stringify(sorted)).digest('hex')
  } catch {
    return null
  }
}

function areaForDirtyPath(relPath: string): string {
  const clean = relPath.replace(/^"|"$/g, '').split(' -> ').pop()?.trim() ?? relPath
  const parts = clean.split('/').filter(Boolean)
  if (parts.length <= 1) return parts[0] ?? 'root'
  if (parts[0] === 'apps' || parts[0] === 'specs' || parts[0] === 'docs' || parts[0] === 'scripts' || parts[0] === 'evals') {
    return `${parts[0]}/${parts[1]}`
  }
  return parts[0]
}

export function probeRepoSnapshot(root: string): ObserverEvent {
  const ts = Date.now()
  let branch = ''
  let dirtyCount = 0
  let dirtySamples: string[] = []
  const dirtyGroupsMap = new Map<string, { count: number; samples: string[] }>()
  let ledgerExists = false
  let ledgerRuns = 0
  let lockMatches = true
  try {
    branch = execFileSync('git', ['-C', root, 'rev-parse', '--abbrev-ref', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  } catch {
    branch = ''
  }
  try {
    const st = execFileSync('git', ['-C', root, 'status', '--porcelain'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trimEnd()
    if (st) {
      const lines = st.split('\n').filter(Boolean)
      dirtyCount = lines.length
      dirtySamples = lines.slice(0, 6).map(l => l.slice(3).trim())
      for (const line of lines) {
        const p = line.slice(3).trim()
        const area = areaForDirtyPath(p)
        const entry = dirtyGroupsMap.get(area) ?? { count: 0, samples: [] }
        entry.count += 1
        if (entry.samples.length < 3) entry.samples.push(basename(p))
        dirtyGroupsMap.set(area, entry)
      }
    }
  } catch {
    // ignore non-git root
  }
  const dirtyGroups = [...dirtyGroupsMap.entries()]
    .map(([area, info]) => ({ area, count: info.count, samples: info.samples }))
    .sort((a, b) => b.count - a.count)
  try {
    const gitCommon = execFileSync('git', ['-C', root, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
    const dbPath = join(gitCommon, 'rsi-observations.sqlite3')
    if (existsSync(dbPath)) {
      ledgerExists = true
      const db = new DatabaseSync(dbPath, { readOnly: true })
      try {
        const row = db.prepare('SELECT COUNT(*) AS cnt FROM decisions').get() as { cnt?: number } | undefined
        ledgerRuns = Number(row?.cnt ?? 0)
      } finally {
        db.close()
      }
    }
  } catch {
    // ignore sqlite read error
  }
  try {
    const lockPath = join(root, '.rsi/lock.json')
    if (existsSync(lockPath)) {
      const lockObj = safeJsonParse(readFileSync(lockPath, 'utf8'))
      const expected = readKitBundleSha()
      if (expected && typeof lockObj?.bundle_sha256 === 'string') {
        lockMatches = lockObj.bundle_sha256 === expected
      }
    }
  } catch {
    // ignore
  }
  return {
    type: 'repo.snapshot',
    ts,
    root,
    branch,
    dirtyCount,
    dirtySamples,
    dirtyGroups,
    ledgerExists,
    ledgerRuns,
    lockMatches,
    handoffPresent: existsSync(join(root, 'docs/experience/HANDOFF.md')),
  }
}

export function resolveRetroDraftPath(root: string): string {
  try {
    const gitCommon = execFileSync('git', ['-C', root, 'rev-parse', '--path-format=absolute', '--git-common-dir'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim()
    if (gitCommon) return join(gitCommon, 'rsi-retro-draft.md')
  } catch {
    // non-git fallback
  }
  return join(root, '.rsi-retro-draft.md')
}

export function writeRetroDraft(root: string, markdown: string): string | null {
  try {
    const target = resolveRetroDraftPath(root)
    const tmp = `${target}.${process.pid}.tmp`
    writeFileSync(tmp, markdown, 'utf8')
    renameSync(tmp, target)
    return target
  } catch {
    return null
  }
}

export function resolveSnapshotCachePath(root: string): string {
  try {
    const gitCommon = execFileSync('git', ['-C', root, 'rev-parse', '--path-format=absolute', '--git-common-dir'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim()
    if (gitCommon) return join(gitCommon, 'rsi-watch-latest.json')
  } catch {
    // non-git fallback
  }
  return join(root, '.rsi-watch-latest.json')
}

export function writeSnapshotCache(root: string, payload: unknown): string | null {
  try {
    const target = resolveSnapshotCachePath(root)
    const tmp = `${target}.${process.pid}.tmp`
    writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
    renameSync(tmp, target)
    return target
  } catch {
    return null
  }
}

export class KimiSessionFollower {
  #session: DiscoveredSession
  #engine: WatchEngine
  #mainTail: FileTailState
  #subagents = new Map<string, SubagentTrack>()
  #lastRepoProbeAt = 0

  constructor(session: DiscoveredSession, engine: WatchEngine) {
    this.#session = session
    this.#engine = engine
    this.#mainTail = createTailState(session.mainWirePath)
    this.#engine.setSessionMeta({
      sessionId: session.sessionId,
      sessionTitle: session.title,
      host: 'kimi-code',
      repoRoot: session.cwd,
    })
  }

  #syncSubagents(nowMs: number): void {
    if (!this.#session.statePath || !existsSync(this.#session.statePath)) return
    const state = safeJsonParse(readFileSync(this.#session.statePath, 'utf8')) as KimiStateJson | null
    if (!state?.agents) return

    for (const [aid, meta] of Object.entries(state.agents)) {
      if (aid === 'main' || !meta.homedir) continue
      const wirePath = join(meta.homedir, 'wire.jsonl')
      if (!existsSync(wirePath)) continue
      let track = this.#subagents.get(aid)
      if (!track) {
        const st = statSync(wirePath)
        const initialTs = st.birthtimeMs > 0 ? st.birthtimeMs : st.mtimeMs
        track = {
          agentId: aid,
          profileName: meta.labels?.profileName ?? meta.type ?? 'subagent',
          wirePath,
          tail: createTailState(wirePath),
          startedAt: initialTs,
          ended: false,
          lastSize: 0,
          lastEmittedAt: 0,
          lastProgressAt: st.mtimeMs,
        }
        this.#subagents.set(aid, track)
      }
      const lines = readTailLines(track.tail)
      let firstTs = track.startedAt
      let latestTs = 0
      for (const line of lines) {
        const obj = safeJsonParse(line)
        const t = typeof obj?.time === 'number' ? obj.time : 0
        if (t > 0) {
          if (firstTs === track.startedAt || t < firstTs) firstTs = t
          if (t > latestTs) latestTs = t
        }
        if (obj?.type === 'turn.ended') track.ended = true
        for (const ev of parseKimiWireLine(line, aid)) {
          this.#engine.ingest(ev)
        }
      }
      if (firstTs > 0) track.startedAt = Math.min(track.startedAt, firstTs)
      const st = statSync(wirePath)
      const progressed = lines.length > 0 || st.size !== track.lastSize
      if (progressed) {
        track.lastProgressAt = latestTs || st.mtimeMs || nowMs
      }
      const durSec = Math.max(0, Math.round(((track.ended ? (latestTs || st.mtimeMs) : nowMs) - track.startedAt) / 1000))
      const staleElapsed = Math.max(0, nowMs - track.lastProgressAt)
      const status = track.ended ? 'done' : nowMs - st.mtimeMs < 600_000 ? 'running' : 'idle'
      if (progressed || nowMs - track.lastEmittedAt >= 5000) {
        track.lastSize = st.size
        track.lastEmittedAt = nowMs
        this.#engine.ingest({
          type: 'subagent.update',
          ts: latestTs || track.lastProgressAt || st.mtimeMs || nowMs,
          agentId: aid,
          profileName: track.profileName,
          status,
          bytes: st.size,
          durationSec: durSec,
        })
        if (!track.ended && staleElapsed > DEFAULT_CHILD_STALE_MS) {
          this.#engine.ingest({
            type: 'agent.evidence',
            ts: nowMs,
            agentId: 'main',
            state: 'unverifiable',
            waitEvidence: {
              source: 'stale_child_heartbeat',
              target: aid,
              elapsedMs: staleElapsed,
              reason: `Subagent ${aid} (${track.profileName}) silent for ${Math.round(staleElapsed / 1000)}s`,
            },
          })
        }
      }
    }
  }

  poll(forceRepoProbe = false): number {
    const nowMs = Date.now()
    let count = 0
    const lines = readTailLines(this.#mainTail)
    for (const line of lines) {
      for (const ev of parseKimiWireLine(line, 'main')) {
        this.#engine.ingest(ev)
        count += 1
      }
    }
    this.#syncSubagents(nowMs)
    if (forceRepoProbe || nowMs - this.#lastRepoProbeAt >= 3000) {
      this.#lastRepoProbeAt = nowMs
      this.#engine.ingest(probeRepoSnapshot(this.#session.cwd))
    }
    return count
  }

  loadAllForReplay(): ObserverEvent[] {
    const all: ObserverEvent[] = []
    if (existsSync(this.#session.mainWirePath)) {
      const lines = readFileSync(this.#session.mainWirePath, 'utf8').split('\n').filter(l => l.trim())
      for (const line of lines) all.push(...parseKimiWireLine(line, 'main'))
    }
    if (this.#session.statePath && existsSync(this.#session.statePath)) {
      const state = safeJsonParse(readFileSync(this.#session.statePath, 'utf8')) as KimiStateJson | null
      if (state?.agents) {
        for (const [aid, meta] of Object.entries(state.agents)) {
          if (aid === 'main' || !meta.homedir) continue
          const wp = join(meta.homedir, 'wire.jsonl')
          if (!existsSync(wp)) continue
          const st = statSync(wp)
          let firstTs = st.birthtimeMs || st.mtimeMs
          let ended = false
          let lastTs = st.mtimeMs
          const lines = readFileSync(wp, 'utf8').split('\n').filter(l => l.trim())
          for (const line of lines) {
            const obj = safeJsonParse(line)
            if (typeof obj?.time === 'number') {
              firstTs = Math.min(firstTs, obj.time)
              lastTs = Math.max(lastTs, obj.time)
            }
            if (obj?.type === 'turn.ended') ended = true
            all.push(...parseKimiWireLine(line, aid))
          }
          all.push({
            type: 'subagent.update',
            ts: lastTs,
            agentId: aid,
            profileName: meta.labels?.profileName ?? 'subagent',
            status: ended ? 'done' : 'running',
            bytes: st.size,
            durationSec: Math.max(0, Math.round((lastTs - firstTs) / 1000)),
          })
        }
      }
    }
    all.sort((a, b) => a.ts - b.ts)
    all.push(probeRepoSnapshot(this.#session.cwd))
    return all
  }
}
