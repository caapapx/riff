import type {
  DispatchRecord,
  DispatchRejectionReason,
  DispatchStatus,
  IncomingReceipt,
  ReceiptValidationResult,
  SleepPollState,
  SleepPollTickInput,
  SleepPollTickResult,
  TypedInboxMessage,
  TypedInboxMessageType,
  WakeupDeliveryResult,
  WakeupMode,
  WakeupNotification,
  WakeupTransitionReason,
} from './orchestrator.mts'
import { DispatchAuthority, SleepPollTracker, createTypedInboxMessage } from './orchestrator.mts'
import type { AiJudgePort } from './watch-ai.mts'
import { AiJudgeController, DEFAULT_DEEP_MODEL, DEFAULT_FAST_MODEL, createInjectedLlmJudge, createOpenAiCompatJudge } from './watch-ai.mts'
import type { AiAssessment, AiTriggerReason, ObserverDigest, ObserverEvent, ToolCategory, WatchSnapshot, WindowScope } from './watch-model.mts'
import { WatchEngine } from './watch-model.mts'
import type { TuiViewMode, UiLang } from './watch-tui.mts'
import { renderTuiFrame } from './watch-tui.mts'

export { DispatchAuthority, SleepPollTracker, createTypedInboxMessage }
export type {
  DispatchRecord,
  DispatchRejectionReason,
  DispatchStatus,
  IncomingReceipt,
  ReceiptValidationResult,
  SleepPollState,
  SleepPollTickInput,
  SleepPollTickResult,
  TypedInboxMessage,
  TypedInboxMessageType,
  WakeupDeliveryResult,
  WakeupMode,
  WakeupNotification,
  WakeupTransitionReason,
}

export const name = 'rsi-observer'
export const inject = [] as const

export type DshSessionEventPayload = {
  type?: string
  turnId?: string | number
  step?: number
  agentId?: string
  taskId?: string
  dispatchId?: string
  candidateSha?: string
  seatId?: string
  data?: Record<string, unknown>
  timestamp?: number
}

export type DshToolResultPayload = {
  toolName?: string
  name?: string
  turnId?: string | number
  agentId?: string
  taskId?: string
  dispatchId?: string
  candidateSha?: string
  seatId?: string
  ok?: boolean
  error?: unknown
  args?: Record<string, unknown>
  input?: Record<string, unknown>
  output?: unknown
  timestamp?: number
}

export type DshAgentHandleLike = {
  followup?: (msg: unknown) => Promise<void> | void
  steer?: (msg: unknown) => Promise<void> | void
}

export type DshAgentsRegistryLike = {
  get?: (id: string) => DshAgentHandleLike | undefined
}

export type DshContextLike = {
  on(event: string, listener: (...args: unknown[]) => unknown): (() => void) | void
  effect?(cleanup: () => void): void
  provide?(name: string, value: unknown): void
  agents?: DshAgentsRegistryLike
}

export type RsiDshPluginConfig = {
  repoRoot?: string
  sessionId?: string
  sessionTitle?: string
  coordinatorId?: string
  sleepPollEscalationThreshold?: number
  onInboxMessage?: (message: TypedInboxMessage) => void
  onWakeup?: (notification: WakeupNotification, result: WakeupDeliveryResult) => void
  ai?: boolean
  aiBaseUrl?: string
  aiApiKey?: string
  aiModel?: string
  aiDeepModel?: string
  llmInvoke?: (prompt: string, signal?: AbortSignal) => Promise<string>
  deepLlmInvoke?: (prompt: string, signal?: AbortSignal) => Promise<string>
  aiCooldownMs?: number
}

export type RsiObserverService = {
  readonly engine: WatchEngine
  readonly authority: DispatchAuthority
  readonly sleepPollTracker: SleepPollTracker
  ingest(event: ObserverEvent): void
  getSnapshot(nowMs?: number): WatchSnapshot
  getDigest(): ObserverDigest
  buildAiDigest(): ObserverDigest
  subscribe(fn: (snap: WatchSnapshot) => void): () => void
  triggerAi(reason?: AiTriggerReason, force?: boolean, lang?: UiLang): Promise<AiAssessment | null>
  renderAnsi(cols?: number, rows?: number, animTick?: number, lang?: UiLang, view?: TuiViewMode, windowScope?: WindowScope): string
  issueDispatch(input: {
    taskId: string
    dispatchId: string
    candidateSha: string
    seatId: string
    targetRepo?: string
    issuedAtIso?: string
    payload?: Record<string, unknown>
  }): { record: DispatchRecord; staleDispatchIds: string[]; message: TypedInboxMessage }
  validateReceipt(
    receipt: IncomingReceipt,
    options?: {
      targetStatus?: 'accepted' | 'completed'
      notify?: boolean
      notifyOnReject?: boolean
      coordinatorId?: string
      mode?: WakeupMode
    },
  ): ReceiptValidationResult
  wakeupCoordinator(options: {
    reason: WakeupTransitionReason
    taskId?: string
    dispatchId?: string
    candidateSha?: string
    seatId?: string
    summary: string
    mode?: WakeupMode
    coordinatorId?: string
    payload?: Record<string, unknown>
  }): Promise<WakeupDeliveryResult>
  recordSleepPollTick(input: SleepPollTickInput): SleepPollTickResult
  recordVerifiableProgress(input: { taskId: string; dispatchId?: string; ts?: number }): void
  getInboxMessages(filter?: { type?: TypedInboxMessageType; taskId?: string; dispatchId?: string }): TypedInboxMessage[]
  getWakeupHistory(): WakeupDeliveryResult[]
  dispose(): void
}

const PROGRESS_TOOL_CATEGORIES = new Set<ToolCategory>([
  'code',
  'test',
  'l4_browser',
  'eval_ultra',
  'git_commit',
  'review_subagent',
  'rsi_cli',
  'rsi_skill',
  'handoff',
])

const URGENT_WAKEUP_REASONS = new Set<WakeupTransitionReason>([
  'sleep_poll_escalation',
  'blocked_gate',
  'unverifiable_stall',
  'rejected_receipt',
])

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

export async function deliverWakeup(
  ctx: DshContextLike,
  options: {
    coordinatorId?: string
    mode?: WakeupMode
    reason: WakeupTransitionReason
    taskId?: string
    dispatchId?: string
    candidateSha?: string
    seatId?: string
    summary: string
    payload?: Record<string, unknown>
    inboxMessage?: TypedInboxMessage
    sentAtIso?: string
  },
): Promise<WakeupDeliveryResult> {
  const coordinatorId = options.coordinatorId && options.coordinatorId.trim() ? options.coordinatorId.trim() : 'coordinator'
  const sentAtIso = options.sentAtIso ?? new Date().toISOString()
  const taskId = options.taskId ?? ''
  const dispatchId = options.dispatchId ?? ''
  const candidateSha = options.candidateSha ?? ''
  const seatId = options.seatId ?? ''

  const inboxMessage =
    options.inboxMessage ??
    createTypedInboxMessage({
      type: options.reason === 'sleep_poll_escalation' ? 'escalation' : 'wakeup',
      dispatchId,
      taskId,
      candidateSha,
      seatId,
      sentAtIso,
      payload: {
        reason: options.reason,
        summary: options.summary,
        ...(options.payload ?? {}),
      },
    })

  const notification: WakeupNotification = {
    kind: 'rsi_wakeup',
    reason: options.reason,
    coordinatorId,
    taskId,
    dispatchId,
    candidateSha,
    seatId,
    summary: options.summary,
    inboxMessage,
    sentAtIso,
  }

  const agent = ctx.agents?.get?.(coordinatorId)
  if (!agent) {
    return {
      delivered: false,
      channel: 'none',
      coordinatorId,
      reason: options.reason,
      notification,
    }
  }

  const mode = options.mode ?? 'auto'
  const preferSteer = mode === 'steer' || (mode === 'auto' && URGENT_WAKEUP_REASONS.has(options.reason))
  const channelOrder: Array<'steer' | 'followup'> = preferSteer ? ['steer', 'followup'] : ['followup', 'steer']

  for (const channel of channelOrder) {
    const fn = agent[channel]
    if (typeof fn !== 'function') continue
    try {
      await fn.call(agent, notification)
      return {
        delivered: true,
        channel,
        coordinatorId,
        reason: options.reason,
        notification,
      }
    } catch (err) {
      return {
        delivered: false,
        channel,
        coordinatorId,
        reason: options.reason,
        notification,
        error: err instanceof Error ? err.message : String(err),
      }
    }
  }

  return {
    delivered: false,
    channel: 'none',
    coordinatorId,
    reason: options.reason,
    notification,
  }
}

function classifyDshTool(toolName: string, args: Record<string, unknown>): { category: ToolCategory; summary: string; isWrite: boolean } {
  const lowName = toolName.toLowerCase()
  const cmd = typeof args.command === 'string' ? args.command : ''
  const path = typeof args.path === 'string' ? args.path : typeof args.file_path === 'string' ? args.file_path : ''
  if (lowName.includes('edit') || lowName.includes('write')) {
    if (path.includes('HANDOFF.md')) return { category: 'handoff', summary: `${toolName} HANDOFF.md`, isWrite: true }
    return { category: 'code', summary: `${toolName} ${path.split('/').pop() ?? ''}`.trim(), isWrite: true }
  }
  if (lowName.includes('read') || lowName.includes('grep') || lowName.includes('glob')) {
    return { category: 'read', summary: `${toolName} ${path.split('/').pop() ?? ''}`.trim(), isWrite: false }
  }
  if (lowName.includes('browser') || lowName.includes('cua')) {
    return { category: 'l4_browser', summary: toolName, isWrite: false }
  }
  if (lowName.includes('subagent') || lowName.includes('agent')) {
    const role = typeof args.subagent_type === 'string' ? args.subagent_type : typeof args.role === 'string' ? args.role : toolName
    return { category: role.includes('review') ? 'review_subagent' : 'other', summary: role, isWrite: false }
  }
  if (lowName.includes('bash') || lowName.includes('shell')) {
    const low = cmd.toLowerCase()
    if (/^\s*sleep\b/.test(low)) return { category: 'sleep_poll', summary: cmd.slice(0, 36), isWrite: false }
    if (low.includes('validate_pack.py') || low.includes('eval-ultra')) return { category: 'eval_ultra', summary: cmd.slice(0, 44), isWrite: false }
    if (/(?:^|\s|&&|;)git\s+commit\b/.test(low)) return { category: 'git_commit', summary: cmd.slice(0, 44), isWrite: false }
    if (/\b(pytest|vitest|unittest|npm\s+run\s+(test|build))\b/.test(low)) return { category: 'test', summary: cmd.slice(0, 44), isWrite: false }
    if (/\brsi\s+/.test(low)) return { category: 'rsi_cli', summary: cmd.slice(0, 44), isWrite: false }
  }
  return { category: 'other', summary: toolName, isWrite: false }
}

export function apply(ctx: DshContextLike, config: RsiDshPluginConfig = {}): RsiObserverService {
  const defaultTaskId = config.sessionId ?? 'dsh-session'
  const engine = new WatchEngine({
    sessionId: defaultTaskId,
    sessionTitle: config.sessionTitle ?? 'dsh · RSI Observer',
    host: 'dsh',
    repoRoot: config.repoRoot ?? process.cwd(),
  })

  const authority = new DispatchAuthority({
    defaultTargetRepo: config.repoRoot ?? process.cwd(),
    onInboxMessage: config.onInboxMessage,
  })
  const sleepPollTracker = new SleepPollTracker(config.sleepPollEscalationThreshold ?? 3)
  const wakeupHistory: WakeupDeliveryResult[] = []
  const activeScope = {
    taskId: defaultTaskId,
    dispatchId: '',
    candidateSha: '',
    seatId: '',
  }
  let lastGateFailSignature = ''
  let lastUnverifiableSignature = ''

  let aiCtrl: AiJudgeController | null = null
  if (config.llmInvoke) {
    const port: AiJudgePort = createInjectedLlmJudge('dsh-plugin-llm', config.aiModel ?? 'dsh-injected', config.llmInvoke)
    const deepPort = config.deepLlmInvoke
      ? createInjectedLlmJudge('dsh-plugin-llm', config.aiDeepModel ?? 'dsh-injected-deep', config.deepLlmInvoke)
      : undefined
    aiCtrl = new AiJudgeController(port, engine, config.aiCooldownMs ?? 15_000, deepPort)
  } else if (config.ai) {
    aiCtrl = new AiJudgeController(
      createOpenAiCompatJudge({ baseUrl: config.aiBaseUrl, apiKey: config.aiApiKey, model: config.aiModel ?? DEFAULT_FAST_MODEL }),
      engine,
      config.aiCooldownMs ?? 15_000,
      createOpenAiCompatJudge({
        baseUrl: config.aiBaseUrl,
        apiKey: config.aiApiKey,
        model: config.aiDeepModel ?? DEFAULT_DEEP_MODEL,
        timeoutMs: 45_000,
      }),
    )
  }

  const dispatchWakeup = (options: {
    reason: WakeupTransitionReason
    taskId?: string
    dispatchId?: string
    candidateSha?: string
    seatId?: string
    summary: string
    mode?: WakeupMode
    coordinatorId?: string
    payload?: Record<string, unknown>
    inboxMessage?: TypedInboxMessage
    recordInbox?: boolean
    sentAtIso?: string
  }): Promise<WakeupDeliveryResult> => {
    const taskId = options.taskId ?? activeScope.taskId
    const dispatchId = options.dispatchId ?? activeScope.dispatchId
    const candidateSha = options.candidateSha ?? activeScope.candidateSha
    const seatId = options.seatId ?? activeScope.seatId
    const sentAtIso = options.sentAtIso ?? new Date().toISOString()

    let inboxMessage = options.inboxMessage
    if (!inboxMessage) {
      inboxMessage = createTypedInboxMessage({
        type: options.reason === 'sleep_poll_escalation' ? 'escalation' : 'wakeup',
        dispatchId,
        taskId,
        candidateSha,
        seatId,
        sentAtIso,
        payload: {
          reason: options.reason,
          summary: options.summary,
          ...(options.payload ?? {}),
        },
      })
      if (options.recordInbox !== false) {
        authority.recordInboxMessage(inboxMessage)
      }
    }

    return deliverWakeup(ctx, {
      coordinatorId: options.coordinatorId ?? config.coordinatorId ?? 'coordinator',
      mode: options.mode ?? 'auto',
      reason: options.reason,
      taskId,
      dispatchId,
      candidateSha,
      seatId,
      summary: options.summary,
      inboxMessage,
      sentAtIso,
    }).then(result => {
      wakeupHistory.push(result)
      config.onWakeup?.(result.notification, result)
      return result
    })
  }

  const recordSleepPollTick = (input: SleepPollTickInput): SleepPollTickResult => {
    const taskId = isNonEmptyString(input.taskId) ? input.taskId : activeScope.taskId
    const dispatchId = input.dispatchId ?? activeScope.dispatchId
    const candidateSha = input.candidateSha ?? activeScope.candidateSha
    const seatId = input.seatId ?? activeScope.seatId

    const tick = sleepPollTracker.recordTick({
      ...input,
      taskId,
      dispatchId,
      candidateSha,
      seatId,
    })

    let wakeup: Promise<WakeupDeliveryResult> | undefined
    if (tick.justEscalated && tick.escalationMessage) {
      const recorded = authority.recordInboxMessage(tick.escalationMessage)
      wakeup = dispatchWakeup({
        reason: 'sleep_poll_escalation',
        taskId,
        dispatchId,
        candidateSha,
        seatId,
        summary: `sleep_poll >= ${sleepPollTracker.threshold} without verifiable progress (${tick.state.consecutiveSleepPolls} ticks)`,
        mode: 'steer',
        inboxMessage: recorded,
        sentAtIso: recorded.sentAtIso,
      })
    }

    return {
      key: tick.state.key,
      taskId: tick.state.taskId,
      dispatchId: tick.state.dispatchId,
      consecutiveSleepPolls: tick.state.consecutiveSleepPolls,
      threshold: sleepPollTracker.threshold,
      escalated: tick.state.escalated,
      justEscalated: tick.justEscalated,
      ...(tick.escalationMessage ? { escalationMessage: tick.escalationMessage } : {}),
      ...(wakeup ? { wakeup } : {}),
    }
  }

  const checkSnapshotTransitions = (
    snap: WatchSnapshot,
    scope: { taskId?: string; dispatchId?: string; candidateSha?: string; seatId?: string } = {},
    options: { checkBlockedGate?: boolean } = {},
  ) => {
    if (options.checkBlockedGate !== false) {
      const failedGates = snap.auditorChecks.filter(c => c.status === 'fail')
      const gateSig = failedGates.map(c => `${c.stage}:${c.label}`).join('|')
      if (gateSig && gateSig !== lastGateFailSignature) {
        lastGateFailSignature = gateSig
        void dispatchWakeup({
          reason: 'blocked_gate',
          taskId: scope.taskId ?? activeScope.taskId,
          dispatchId: scope.dispatchId ?? activeScope.dispatchId,
          candidateSha: scope.candidateSha ?? activeScope.candidateSha,
          seatId: scope.seatId ?? activeScope.seatId,
          summary: `Gate blocked: ${failedGates.map(c => c.label).join(', ')}`,
          mode: 'steer',
          payload: {
            failedGates: failedGates.map(c => ({ stage: c.stage, label: c.label, detail: c.detail })),
          },
        })
      } else if (!gateSig) {
        lastGateFailSignature = ''
      }
    }

    const extendedSnap = snap as WatchSnapshot & {
      agentState?: string
      waitEvidence?: { source?: string; target?: string; elapsedMs?: number; reason?: string }
    }
    if (extendedSnap.agentState === 'unverifiable') {
      const waitReason = extendedSnap.waitEvidence?.reason ?? 'agent state unverifiable'
      const unverifiableSig = `${extendedSnap.waitEvidence?.source ?? ''}:${waitReason}`
      if (unverifiableSig !== lastUnverifiableSignature) {
        lastUnverifiableSignature = unverifiableSig
        void dispatchWakeup({
          reason: 'unverifiable_stall',
          taskId: scope.taskId ?? activeScope.taskId,
          dispatchId: scope.dispatchId ?? activeScope.dispatchId,
          candidateSha: scope.candidateSha ?? activeScope.candidateSha,
          seatId: scope.seatId ?? activeScope.seatId,
          summary: `Unverifiable stall: ${waitReason}`,
          mode: 'steer',
          payload: {
            agentState: extendedSnap.agentState,
            waitEvidence: extendedSnap.waitEvidence ?? null,
          },
        })
      }
    } else {
      lastUnverifiableSignature = ''
    }
  }

  const handleEventSideEffects = (
    ev: ObserverEvent,
    scope: { taskId?: string; dispatchId?: string; candidateSha?: string; seatId?: string } = {},
  ) => {
    const taskId = scope.taskId ?? activeScope.taskId
    if (ev.type === 'tool.call') {
      if (ev.category === 'sleep_poll') {
        recordSleepPollTick({
          taskId,
          dispatchId: scope.dispatchId,
          candidateSha: scope.candidateSha,
          seatId: scope.seatId,
          summary: ev.summary,
          ts: ev.ts,
        })
      } else if (PROGRESS_TOOL_CATEGORIES.has(ev.category) || ev.isWrite) {
        sleepPollTracker.recordProgress({ taskId, dispatchId: scope.dispatchId, ts: ev.ts })
      }
    } else if (ev.type === 'subagent.update' && ev.status === 'done') {
      sleepPollTracker.recordProgress({ taskId, dispatchId: scope.dispatchId, ts: ev.ts })
    }
  }

  const updateScope = (raw: { taskId?: unknown; dispatchId?: unknown; candidateSha?: unknown; seatId?: unknown }) => {
    if (isNonEmptyString(raw.taskId)) activeScope.taskId = raw.taskId
    if (isNonEmptyString(raw.dispatchId)) activeScope.dispatchId = raw.dispatchId
    if (isNonEmptyString(raw.candidateSha)) activeScope.candidateSha = raw.candidateSha
    if (isNonEmptyString(raw.seatId)) activeScope.seatId = raw.seatId
  }

  const disposers: Array<() => void> = []
  const on = (event: string, fn: (...args: unknown[]) => unknown) => {
    const unsub = ctx.on(event, fn)
    if (typeof unsub === 'function') disposers.push(unsub)
  }

  on('session/event', (_session: unknown, rawEvent: unknown) => {
    const ev = (rawEvent !== null && typeof rawEvent === 'object' ? rawEvent : {}) as DshSessionEventPayload
    const ts = typeof ev.timestamp === 'number' ? ev.timestamp : Date.now()
    const type = ev.type ?? ''
    const turnId = String(ev.turnId ?? '0')
    const data = ev.data ?? {}

    updateScope({
      taskId: ev.taskId ?? data.taskId,
      dispatchId: ev.dispatchId ?? data.dispatchId,
      candidateSha: ev.candidateSha ?? data.candidateSha,
      seatId: ev.seatId ?? data.seatId,
    })

    if (type === 'turn/start' || type === 'turn.start') {
      engine.ingest({ type: 'turn.start', ts, turnId, source: 'user' })
      if (typeof data.prompt === 'string' && data.prompt.trim()) {
        engine.ingest({ type: 'user.prompt', ts, turnId, text: data.prompt })
        void aiCtrl?.trigger('user_prompt')
      }
      engine.notify()
    } else if (type === 'turn/end' || type === 'turn.end') {
      engine.ingest({
        type: 'turn.end',
        ts,
        turnId,
        reason: typeof data.reason === 'string' ? data.reason : undefined,
        model: typeof data.model === 'string' ? data.model : undefined,
      })
      void aiCtrl?.trigger('review_or_done')
      checkSnapshotTransitions(engine.getSnapshot(ts))
      engine.notify()
    } else if (type === 'usage' || type === 'token/usage') {
      const inputTokens = Number(data.inputTokens ?? 0) || 0
      const outputTokens = Number(data.outputTokens ?? 0) || 0
      const totalTokens = Number(data.totalTokens ?? inputTokens + outputTokens) || 0
      if (totalTokens > 0) {
        engine.ingest({ type: 'usage', ts, turnId, agentId: ev.agentId, inputTokens, outputTokens, totalTokens })
      }
      if (typeof data.contextTokens === 'number' && data.contextTokens > 0) {
        engine.ingest({ type: 'context.tokens', ts, agentId: ev.agentId, tokens: data.contextTokens })
      }
      engine.notify()
    }
  })

  on('tools/result', (rawPayload: unknown) => {
    const p = (rawPayload !== null && typeof rawPayload === 'object' ? rawPayload : {}) as DshToolResultPayload
    const ts = typeof p.timestamp === 'number' ? p.timestamp : Date.now()
    const toolName = p.toolName ?? p.name ?? 'tool'
    const turnId = String(p.turnId ?? '0')
    const args = p.args ?? p.input ?? {}
    const classified = classifyDshTool(toolName, args)

    updateScope({
      taskId: p.taskId ?? args.taskId,
      dispatchId: p.dispatchId ?? args.dispatchId,
      candidateSha: p.candidateSha ?? args.candidateSha,
      seatId: p.seatId ?? args.seatId,
    })

    const scope = {
      taskId: isNonEmptyString(p.taskId) ? p.taskId : isNonEmptyString(args.taskId) ? args.taskId : activeScope.taskId,
      dispatchId: isNonEmptyString(p.dispatchId) ? p.dispatchId : isNonEmptyString(args.dispatchId) ? args.dispatchId : undefined,
      candidateSha: isNonEmptyString(p.candidateSha) ? p.candidateSha : isNonEmptyString(args.candidateSha) ? args.candidateSha : undefined,
      seatId: isNonEmptyString(p.seatId) ? p.seatId : isNonEmptyString(args.seatId) ? args.seatId : undefined,
    }

    const callEvent: ObserverEvent = {
      type: 'tool.call',
      ts,
      turnId,
      agentId: p.agentId,
      toolName,
      category: classified.category,
      summary: classified.summary,
      isWrite: classified.isWrite,
    }
    engine.ingest(callEvent)
    engine.ingest({
      type: 'tool.result',
      ts,
      turnId,
      agentId: p.agentId,
      toolName,
      ok: p.ok !== false && !p.error,
      summary: typeof p.output === 'string' ? p.output.slice(0, 100) : undefined,
    })
    handleEventSideEffects(callEvent, scope)
    if (classified.category === 'sleep_poll') {
      void aiCtrl?.trigger('anti_pattern')
    }
    checkSnapshotTransitions(engine.getSnapshot(ts), scope, {
      checkBlockedGate: classified.category === 'git_commit',
    })
    engine.notify()
  })

  const service: RsiObserverService = {
    engine,
    authority,
    sleepPollTracker,
    ingest(event) {
      engine.ingest(event)
      handleEventSideEffects(event)
      checkSnapshotTransitions(engine.getSnapshot(event.ts), {}, {
        checkBlockedGate: event.type === 'turn.end' || (event.type === 'tool.call' && event.category === 'git_commit'),
      })
      engine.notify()
    },
    getSnapshot(nowMs) {
      return engine.getSnapshot(nowMs)
    },
    getDigest() {
      return engine.buildAiDigest()
    },
    buildAiDigest() {
      return engine.buildAiDigest()
    },
    subscribe(fn) {
      return engine.subscribe(fn)
    },
    async triggerAi(reason = 'manual', force = true, lang?: UiLang) {
      if (!aiCtrl) return null
      return aiCtrl.trigger(reason, force, lang)
    },
    renderAnsi(cols = 104, rows = 42, animTick = 0, lang: UiLang = 'zh', view: TuiViewMode = 'ops', windowScope: WindowScope = 'all') {
      return renderTuiFrame(engine.getSnapshot(Date.now(), windowScope), {
        cols,
        rows,
        animate: true,
        animTick,
        compactView: 'overview',
        view,
        windowScope,
        lang,
      })
    },
    issueDispatch(input) {
      const issued = authority.issueDispatch(input)
      activeScope.taskId = issued.record.taskId
      activeScope.dispatchId = issued.record.dispatchId
      activeScope.candidateSha = issued.record.candidateSha
      activeScope.seatId = issued.record.seatId
      return issued
    },
    validateReceipt(receipt, options) {
      const result = authority.validateReceipt(receipt, {
        targetStatus: options?.targetStatus,
      })
      if (result.accepted) {
        sleepPollTracker.recordProgress({
          taskId: result.record.taskId,
          dispatchId: result.record.dispatchId,
        })
        if (options?.notify !== false) {
          void dispatchWakeup({
            reason: 'accepted_receipt',
            taskId: result.record.taskId,
            dispatchId: result.record.dispatchId,
            candidateSha: result.record.candidateSha,
            seatId: result.record.seatId,
            summary: `Receipt accepted for ${result.record.dispatchId} (${result.record.seatId} @ ${result.record.candidateSha.slice(0, 8)})`,
            mode: options?.mode ?? 'followup',
            coordinatorId: options?.coordinatorId,
            inboxMessage: result.message,
            sentAtIso: result.message.sentAtIso,
          })
        }
      } else if (options?.notifyOnReject) {
        void dispatchWakeup({
          reason: 'rejected_receipt',
          taskId: result.actual.taskId ?? result.expected?.taskId ?? activeScope.taskId,
          dispatchId: result.actual.dispatchId,
          candidateSha: result.actual.candidateSha,
          seatId: result.actual.seatId,
          summary: `Receipt rejected (${result.reason}): ${result.detail}`,
          mode: options?.mode ?? 'steer',
          coordinatorId: options?.coordinatorId,
          inboxMessage: result.message,
          sentAtIso: result.message.sentAtIso,
        })
      }
      return result
    },
    wakeupCoordinator(options) {
      return dispatchWakeup(options)
    },
    recordSleepPollTick(input) {
      return recordSleepPollTick(input)
    },
    recordVerifiableProgress(input) {
      sleepPollTracker.recordProgress(input)
    },
    getInboxMessages(filter) {
      return authority.getInboxMessages(filter)
    },
    getWakeupHistory() {
      return [...wakeupHistory]
    },
    dispose() {
      aiCtrl?.dispose()
      for (const unsub of disposers.splice(0)) {
        try {
          unsub()
        } catch {
          // ignore cleanup failure
        }
      }
    },
  }

  on('rsi/receipt', (rawReceipt: unknown) => {
    if (!rawReceipt || typeof rawReceipt !== 'object') return
    service.validateReceipt(rawReceipt as IncomingReceipt)
  })

  ctx.provide?.('rsiObserver', service)
  ctx.effect?.(() => service.dispose())
  return service
}
