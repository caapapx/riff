import type { BrandRef } from './watch-brands.mts'
import { resolveHarnessBrand, resolveModelBrand, toBrandRef } from './watch-brands.mts'

export type PhaseId = 'plan' | 'weigh' | 'code' | 'test' | 'verify_l4' | 'review' | 'deliver'

export type ToolCategory =
  | 'code'
  | 'read'
  | 'test'
  | 'l4_browser'
  | 'eval_ultra'
  | 'rsi_skill'
  | 'rsi_cli'
  | 'review_subagent'
  | 'handoff'
  | 'git_commit'
  | 'sleep_poll'
  | 'coord_poll'
  | 'other'

export type GateStage = 'pre_code' | 'pre_claim' | 'pre_commit'
export type GateStatus = 'pass' | 'warn' | 'fail' | 'pending' | 'unverifiable'
export type AgentEvidenceState = 'verified_working' | 'waiting_user' | 'monitoring_child' | 'idle' | 'unverifiable'
export type LaneStatus = 'idle' | 'running' | 'done' | 'warn' | 'error'
export type AiTriggerReason = 'user_prompt' | 'anti_pattern' | 'review_or_done' | 'retro_deep' | 'manual'
export type WindowScope = 'current_task' | 'last_30m' | 'all'

export type WaitEvidence = {
  source: string
  target?: string
  elapsedMs?: number
  reason: string
}

export type DirtyGroup = {
  area: string
  count: number
  samples: string[]
}

export type TokenBreakdown = {
  inputUncached: number
  inputCacheRead: number
  inputCacheCreation: number
  outputTokens: number
  totalTokens: number
  cacheHitPct: number
}

export type ActionBanner = {
  level: 'ok' | 'warn' | 'crit'
  headlineZh: string
  headlineEn: string
  detailZh: string
  detailEn: string
}

export type AiAssessment = {
  triggeredAt: number
  reason: AiTriggerReason
  backend: string
  model: string
  latencyMs: number
  intentClass: string
  driftRisk: 'low' | 'medium' | 'high'
  diagnosis: string
  kitRecommendations: string[]
  confidence: number
  error?: string
}

export type ObserverEvent =
  | {
      type: 'turn.start'
      ts: number
      turnId: string
      source: 'user' | 'skill' | 'goal_continue' | 'task_notif' | 'system'
      summary?: string
    }
  | {
      type: 'turn.end'
      ts: number
      turnId: string
      reason?: string
      durationMs?: number
      model?: string
    }
  | {
      type: 'user.prompt'
      ts: number
      turnId: string
      text: string
      isSkillActivation?: boolean
      skillName?: string
    }
  | {
      type: 'tool.call'
      ts: number
      turnId: string
      step?: number
      agentId?: string
      toolName: string
      category: ToolCategory
      summary: string
      targetPath?: string
      isWrite?: boolean
    }
  | {
      type: 'tool.result'
      ts: number
      turnId: string
      agentId?: string
      toolName: string
      ok: boolean
      summary?: string
    }
  | {
      type: 'usage'
      ts: number
      turnId?: string
      agentId?: string
      inputTokens: number
      inputUncached?: number
      inputCacheRead?: number
      inputCacheCreation?: number
      outputTokens: number
      totalTokens: number
    }
  | {
      type: 'context.tokens'
      ts: number
      agentId?: string
      tokens: number
    }
  | {
      type: 'subagent.update'
      ts: number
      agentId: string
      profileName: string
      status: 'running' | 'done' | 'error' | 'idle'
      bytes: number
      lastSummary?: string
      durationSec?: number
    }
  | {
      type: 'repo.snapshot'
      ts: number
      root: string
      branch?: string
      dirtyCount: number
      dirtySamples: string[]
      dirtyGroups?: DirtyGroup[]
      ledgerExists: boolean
      ledgerRuns: number
      lockMatches: boolean
      handoffPresent?: boolean
    }
  | {
      type: 'ai.assessment'
      ts: number
      assessment: AiAssessment
    }
  | {
      type: 'agent.evidence'
      ts: number
      agentId?: string
      state: AgentEvidenceState
      waitEvidence?: WaitEvidence
    }

export type LaneState = {
  id: 'main' | 'l4' | 'reviewer'
  label: string
  role: string
  status: LaneStatus
  progressPct: number
  currentAction: string
  detail: string
  tokens: number
  durationSec: number
  agentId?: string
}

export type GateCheck = {
  stage: GateStage
  label: string
  status: GateStatus
  detail: string
}

export type AntiPatternAlert = {
  code:
    | 'sleep_polling'
    | 'coord_status_polling'
    | 'heavy_reviewer_blind_read'
    | 'missing_ledger'
    | 'dirty_tree_unsplit'
    | 'context_bloat'
    | 'compaction_amnesia_risk'
  severity: 'warn' | 'crit'
  message: string
  count: number
  estimatedWastedTokens?: number
}

export type TimelineRow = {
  id: 'auditor' | 'main' | 'browser' | 'reviewer' | 'human'
  label: string
  cells: string[]
}

export type LogEntry = {
  ts: number
  actor: string
  text: string
  level: 'info' | 'warn' | 'crit' | 'ok'
}

export type Gauges = {
  gateCompliancePct: number
  governanceTaxPct: number
  humanRescuePct: number
  contextPressurePct: number
}

export type AttributionItem = {
  id: 'coding' | 'tests_l4' | 'governance' | 'reviewer'
  label: string
  count: number
  pct: number
}

export type DefectCatchLayers = {
  weighPreCheck: number
  unitTest: number
  l4Browser: number
  rsiReviewer: number
  humanRescue: number
}

export type ReviewerDetail = {
  agentId: string
  status: 'running' | 'done' | 'error' | 'idle'
  bytes: number
  durationSec: number
}

export type ObserverDigest = {
  sessionId: string
  host: string
  model: string
  windowScope: WindowScope
  currentPhase: PhaseId
  elapsedSec: number
  turnsTotal: number
  humanPrompts: number
  humanRescuePrompts: number
  goalContinuations: number
  toolCallsTotal: number
  writeCalls: number
  testRuns: number
  l4BrowserCalls: number
  evalUltraCalls: number
  rsiSkillCalls: number
  rsiCliCalls: number
  reviewerSubagents: number
  activeReviewers: number
  activeReviewerDetail: ReviewerDetail | null
  sleepPollCalls: number
  coordPollCalls: number
  estimatedSleepWastedTokens: number
  startContextTokens: number
  peakContextTokens: number
  compactionCount: number
  latestContextTokens: number
  totalTokensUsed: number
  tokenBreakdown: TokenBreakdown
  dirtyFiles: number
  dirtySamples: string[]
  dirtyGroups: DirtyGroup[]
  commits: number
  ledgerExists: boolean
  ledgerRuns: number
  lockMatches: boolean
  auditorChecks: GateCheck[]
  agentState: AgentEvidenceState
  waitEvidence?: WaitEvidence
  alerts: AntiPatternAlert[]
  recentUserPrompts: string[]
  recentLogs: string[]
}

export type WatchSnapshot = {
  sessionId: string
  sessionTitle: string
  host: string
  repoRoot: string
  branch: string
  model: string
  windowScope: WindowScope
  actionBanner: ActionBanner
  startedAt: number
  updatedAt: number
  elapsedSec: number
  currentPhase: PhaseId
  phaseProgressPct: number
  phasesVisited: PhaseId[]
  turnsTotal: number
  activeTurnId: string
  activeTurnRunning: boolean
  currentStep: number
  humanPrompts: number
  humanRescuePrompts: number
  goalContinuations: number
  toolCallsTotal: number
  writeCalls: number
  testRuns: number
  l4BrowserCalls: number
  evalUltraCalls: number
  rsiSkillCalls: number
  rsiCliCalls: number
  commits: number
  sleepPollCalls: number
  coordPollCalls: number
  estimatedSleepWastedTokens: number
  startContextTokens: number
  peakContextTokens: number
  compactionCount: number
  latestContextTokens: number
  totalTokensUsed: number
  tokenBreakdown: TokenBreakdown
  dirtyFiles: number
  dirtySamples: string[]
  dirtyGroups: DirtyGroup[]
  ledgerExists: boolean
  ledgerRuns: number
  lockMatches: boolean
  auditorChecks: GateCheck[]
  agentState: AgentEvidenceState
  waitEvidence?: WaitEvidence
  gauges: Gauges
  alerts: AntiPatternAlert[]
  lanes: [LaneState, LaneState, LaneState]
  reviewers: ReviewerDetail[]
  timeline: TimelineRow[]
  logs: LogEntry[]
  attribution: AttributionItem[]
  defectCatch: DefectCatchLayers
  brands: {
    harness: BrandRef
    model: BrandRef
    aiModel?: BrandRef
  }
  ai: AiAssessment | null
}

type TimelinePoint = {
  ts: number
  row: TimelineRow['id']
  marker: '##' | '==' | 'XX' | '||' | '<>'
}

type SubagentState = {
  agentId: string
  profileName: string
  status: 'running' | 'done' | 'error' | 'idle'
  bytes: number
  lastSummary: string
  durationSec: number
  firstTs: number
  lastTs: number
  lastProgressTs: number
}

const PHASE_ORDER: readonly PhaseId[] = ['plan', 'weigh', 'code', 'test', 'verify_l4', 'review', 'deliver']
// Chinese triggers stay so that human rescue prompts written in Chinese still count.
const RESCUE_RE = /(继续|不要停|别停|为什么又停|停滞|豁免|授权|反思|重新|重来|开改|开整|推进|卡住)/
const TEST_FAIL_RE = /(?:\b\d+\s+failed\b|\bFAILED\b|AssertionError|\bFAIL\s+\S|exited with code [1-9])/i
const TIMELINE_BUCKETS = 48
const MAX_HISTORY = 12_000
export const DEFAULT_CHILD_STALE_MS = 180_000
export const DEFAULT_DELEGATION_MISSING_MS = 60_000

export function gateStatusLabel(status: GateStatus, lang: 'zh' | 'en' = 'zh'): string {
  switch (status) {
    case 'pass':
      return lang === 'en' ? 'pass' : '通过'
    case 'warn':
      return lang === 'en' ? 'warn' : '告警'
    case 'fail':
      return lang === 'en' ? 'fail' : '阻断'
    case 'unverifiable':
      return lang === 'en' ? 'unverifiable' : '不可验证'
    case 'pending':
      return lang === 'en' ? 'pending' : '待决策'
  }
}

export function gateStatusColorToken(status: GateStatus): 'green' | 'yellow' | 'red' | 'muted' {
  switch (status) {
    case 'pass':
      return 'green'
    case 'warn':
      return 'yellow'
    case 'fail':
      return 'red'
    case 'unverifiable':
    case 'pending':
      return 'muted'
  }
}

export function summarizeGateChecks(checks: readonly GateCheck[]): {
  pass: number
  warn: number
  fail: number
  pending: number
  unverifiable: number
  applicable: number
} {
  let pass = 0
  let warn = 0
  let fail = 0
  let pending = 0
  let unverifiable = 0
  for (const ck of checks) {
    switch (ck.status) {
      case 'pass':
        pass += 1
        break
      case 'warn':
        warn += 1
        break
      case 'fail':
        fail += 1
        break
      case 'unverifiable':
        unverifiable += 1
        break
      case 'pending':
        pending += 1
        break
    }
  }
  return { pass, warn, fail, pending, unverifiable, applicable: pass + warn + fail }
}

function clampPct(n: number): number {
  if (!Number.isFinite(n)) return 0
  return Math.max(0, Math.min(100, Math.round(n)))
}

export class WatchEngine {
  #sessionId: string
  #sessionTitle: string
  #host: string
  #repoRoot = ''
  #branch = ''
  #model = 'unknown'
  #startedAt = 0
  #updatedAt = 0

  #turnsTotal = 0
  #activeTurnId = '0'
  #activeTurnRunning = false
  #currentStep = 0
  #humanPrompts = 0
  #humanRescuePrompts = 0
  #goalContinuations = 0

  #toolCallsTotal = 0
  #writeCalls = 0
  #readCalls = 0
  #testRuns = 0
  #testFailures = 0
  #l4BrowserCalls = 0
  #evalUltraCalls = 0
  #rsiSkillCalls = 0
  #rsiCliCalls = 0
  #weighCalls = 0
  #handoffCalls = 0
  #commits = 0
  #sleepPollCalls = 0
  #coordPollCalls = 0
  #estimatedSleepWastedTokens = 0

  #startContextTokens = 0
  #peakContextTokens = 0
  #compactionCount = 0
  #latestContextTokens = 0
  #totalTokensUsed = 0
  #inputUncached = 0
  #inputCacheRead = 0
  #inputCacheCreation = 0
  #outputTokens = 0
  #reviewerTokens = 0
  #lastTestTs = 0
  #awaitingL4Fix = false
  #l4FixCycles = 0

  #dirtyFiles = 0
  #dirtySamples: string[] = []
  #dirtyGroups: DirtyGroup[] = []
  #ledgerExists = false
  #ledgerRuns = 0
  #lockMatches = true

  #currentPhase: PhaseId = 'plan'
  #phasesVisited = new Set<PhaseId>(['plan'])
  #lastMainAction = '等待会话事件...'
  #lastL4Action = '尚未触发 L4 浏览器验收'
  #lastSkill = ''

  #subagents = new Map<string, SubagentState>()
  #timelinePoints: TimelinePoint[] = []
  #logs: LogEntry[] = []
  #recentUserPrompts: string[] = []
  #ai: AiAssessment | null = null
  #listeners = new Set<(snap: WatchSnapshot) => void>()

  #recordHistory: boolean
  #history: ObserverEvent[] = []
  #historyVersion = 0
  #lastRepoEvent: ObserverEvent | null = null
  #sliceCache = new Map<string, { version: number; engine: WatchEngine }>()

  #childStaleMs: number
  #delegationMissingMs: number
  #lastVerifiedWorkTs = 0
  #waitingUserEvidence: { ts: number; source: string; target?: string; reason: string } | null = null
  #pendingDelegation: { ts: number; source: string; target: string; reason: string } | null = null
  #explicitEvidence: { ts: number; state: AgentEvidenceState; waitEvidence?: WaitEvidence } | null = null

  constructor(meta?: {
    sessionId?: string
    sessionTitle?: string
    host?: string
    repoRoot?: string
    model?: string
    recordHistory?: boolean
    childStaleMs?: number
    delegationMissingMs?: number
  }) {
    this.#sessionId = meta?.sessionId ?? 'unknown'
    this.#sessionTitle = meta?.sessionTitle ?? 'RSI Observer'
    this.#host = meta?.host ?? 'kimi-code'
    this.#repoRoot = meta?.repoRoot ?? ''
    if (meta?.model) this.#model = meta.model
    this.#recordHistory = meta?.recordHistory ?? true
    this.#childStaleMs = meta?.childStaleMs ?? DEFAULT_CHILD_STALE_MS
    this.#delegationMissingMs = meta?.delegationMissingMs ?? DEFAULT_DELEGATION_MISSING_MS
  }

  setSessionMeta(meta: { sessionId?: string; sessionTitle?: string; host?: string; repoRoot?: string; model?: string }): void {
    if (meta.sessionId) this.#sessionId = meta.sessionId
    if (meta.sessionTitle) this.#sessionTitle = meta.sessionTitle
    if (meta.host) this.#host = meta.host
    if (meta.repoRoot) this.#repoRoot = meta.repoRoot
    if (meta.model) this.#model = meta.model
  }

  subscribe(fn: (snap: WatchSnapshot) => void): () => void {
    this.#listeners.add(fn)
    return () => {
      this.#listeners.delete(fn)
    }
  }

  notify(): void {
    if (this.#listeners.size === 0) return
    const snap = this.getSnapshot()
    for (const fn of this.#listeners) fn(snap)
  }

  #touch(ts: number): void {
    if (ts <= 0) return
    if (this.#startedAt === 0 || ts < this.#startedAt) this.#startedAt = ts
    if (ts > this.#updatedAt) this.#updatedAt = ts
  }

  #pushLog(ts: number, actor: string, text: string, level: LogEntry['level'] = 'info'): void {
    const clean = text.replace(/\s+/g, ' ').trim().slice(0, 110)
    if (!clean) return
    this.#logs.push({ ts, actor, text: clean, level })
    if (this.#logs.length > 48) this.#logs.shift()
  }

  #pushPoint(ts: number, row: TimelineRow['id'], marker: TimelinePoint['marker']): void {
    if (ts <= 0) return
    this.#timelinePoints.push({ ts, row, marker })
    if (this.#timelinePoints.length > 4000) {
      this.#timelinePoints.splice(0, 1000)
    }
  }

  #advancePhase(next: PhaseId): void {
    this.#phasesVisited.add(next)
    const curIdx = PHASE_ORDER.indexOf(this.#currentPhase)
    const nextIdx = PHASE_ORDER.indexOf(next)
    if (nextIdx >= curIdx || (next === 'code' && curIdx >= 3)) {
      this.#currentPhase = next
    }
  }

  ingest(event: ObserverEvent): void {
    if (this.#recordHistory && event.type !== 'repo.snapshot' && event.type !== 'ai.assessment') {
      this.#history.push(event)
      if (this.#history.length > MAX_HISTORY) {
        this.#history.splice(0, this.#history.length - MAX_HISTORY)
      }
      this.#historyVersion += 1
    }
    this.#touch(event.ts)
    switch (event.type) {
      case 'turn.start': {
        this.#turnsTotal += 1
        this.#activeTurnId = event.turnId
        this.#activeTurnRunning = true
        this.#currentStep = 0
        this.#waitingUserEvidence = null
        this.#lastVerifiedWorkTs = Math.max(this.#lastVerifiedWorkTs, event.ts)
        if (event.source === 'goal_continue') {
          this.#goalContinuations += 1
          this.#pushPoint(event.ts, 'auditor', '<>')
        }
        if (event.source === 'user' && event.summary) {
          this.#pushLog(event.ts, 'user', event.summary, 'info')
        }
        break
      }
      case 'turn.end': {
        if (event.turnId === this.#activeTurnId) this.#activeTurnRunning = false
        if (event.model) this.#model = event.model
        break
      }
      case 'user.prompt': {
        this.#waitingUserEvidence = null
        this.#lastVerifiedWorkTs = Math.max(this.#lastVerifiedWorkTs, event.ts)
        const text = event.text.trim()
        if (event.isSkillActivation && event.skillName) {
          this.#lastSkill = event.skillName
          if (event.skillName.startsWith('rsi')) {
            this.#rsiSkillCalls += 1
            this.#pushPoint(event.ts, 'auditor', '<>')
          }
          if (event.skillName === 'rsi-weigh' || event.skillName === 'damn') {
            this.#weighCalls += 1
            this.#advancePhase('weigh')
          }
          this.#pushLog(event.ts, 'skill', `/${event.skillName} ${text.slice(0, 60)}`, 'ok')
          break
        }
        if (!text) break
        this.#humanPrompts += 1
        this.#recentUserPrompts.push(text.slice(0, 140))
        if (this.#recentUserPrompts.length > 8) this.#recentUserPrompts.shift()
        const isRescue = RESCUE_RE.test(text)
        if (isRescue) {
          this.#humanRescuePrompts += 1
          this.#pushPoint(event.ts, 'human', 'XX')
          this.#pushLog(event.ts, 'human!', text, 'warn')
        } else {
          this.#pushPoint(event.ts, 'human', '<>')
          this.#pushLog(event.ts, 'user', text, 'info')
        }
        break
      }
      case 'context.tokens': {
        if (event.agentId && event.agentId !== 'main') break
        if (event.tokens > 0) {
          if (this.#startContextTokens === 0) this.#startContextTokens = event.tokens
          if (event.tokens > this.#peakContextTokens) this.#peakContextTokens = event.tokens
          if (this.#latestContextTokens >= 180_000 && this.#latestContextTokens - event.tokens >= 100_000) {
            this.#compactionCount += 1
            this.#pushLog(
              event.ts,
              'ctx',
              `上下文大幅压缩 (${Math.round(this.#latestContextTokens / 1000)}k → ${Math.round(event.tokens / 1000)}k)，注意核对黑板架构不变量`,
              'warn',
            )
          }
          this.#latestContextTokens = event.tokens
          this.#lastVerifiedWorkTs = Math.max(this.#lastVerifiedWorkTs, event.ts)
        }
        break
      }
      case 'usage': {
        const uncached = event.inputUncached ?? event.inputTokens
        const cacheRead = event.inputCacheRead ?? 0
        const cacheCreate = event.inputCacheCreation ?? 0
        const delta = event.totalTokens > 0 ? event.totalTokens : uncached + cacheRead + cacheCreate + event.outputTokens
        this.#totalTokensUsed += delta
        this.#inputUncached += uncached
        this.#inputCacheRead += cacheRead
        this.#inputCacheCreation += cacheCreate
        this.#outputTokens += event.outputTokens
        if (event.agentId && event.agentId !== 'main') this.#reviewerTokens += delta
        else this.#lastVerifiedWorkTs = Math.max(this.#lastVerifiedWorkTs, event.ts)
        break
      }
      case 'tool.call': {
        if (event.step !== undefined) this.#currentStep = Math.max(this.#currentStep, event.step)
        if (event.agentId && event.agentId !== 'main') {
          this.#pushPoint(event.ts, 'reviewer', '==')
          break
        }
        this.#toolCallsTotal += 1
        this.#lastMainAction = `${event.toolName}: ${event.summary}`.slice(0, 46)
        const lowTool = event.toolName.toLowerCase()
        const isAskQuestion = /^(?:ask_?question|ask_?user|askuserquestion|request_user_input)$/.test(lowTool) || lowTool.includes('ask_question')
        const isDelegation =
          event.category === 'review_subagent' ||
          /^(?:agent|task|subagent_run|invoke_subagent|spawn_agent|swarm_wait)$/.test(lowTool)
        if (isAskQuestion) {
          this.#waitingUserEvidence = {
            ts: event.ts,
            source: event.toolName,
            target: 'user',
            reason: event.summary || 'Waiting for user response',
          }
        } else {
          this.#waitingUserEvidence = null
          if (isDelegation) {
            this.#pendingDelegation = {
              ts: event.ts,
              source: event.toolName,
              target: event.summary || event.toolName,
              reason: `Monitoring delegated ${event.toolName}`,
            }
          } else if (event.category !== 'sleep_poll') {
            this.#lastVerifiedWorkTs = Math.max(this.#lastVerifiedWorkTs, event.ts)
          }
        }
        switch (event.category) {
          case 'code': {
            if (event.isWrite) {
              this.#writeCalls += 1
              if (this.#awaitingL4Fix) {
                this.#l4FixCycles += 1
                this.#awaitingL4Fix = false
              }
              this.#advancePhase('code')
              this.#pushPoint(event.ts, 'main', '##')
              this.#pushLog(event.ts, 'main', `${event.toolName} ${event.summary}`, 'info')
            } else {
              this.#readCalls += 1
              this.#pushPoint(event.ts, 'main', '||')
            }
            break
          }
          case 'read': {
            this.#readCalls += 1
            this.#pushPoint(event.ts, 'main', '||')
            break
          }
          case 'test': {
            this.#testRuns += 1
            this.#lastTestTs = event.ts
            this.#advancePhase('test')
            this.#pushPoint(event.ts, 'main', '==')
            this.#pushLog(event.ts, 'test', event.summary, 'info')
            break
          }
          case 'l4_browser': {
            this.#l4BrowserCalls += 1
            this.#awaitingL4Fix = true
            this.#lastL4Action = event.summary.slice(0, 44)
            this.#advancePhase('verify_l4')
            this.#pushPoint(event.ts, 'browser', '==')
            if (this.#l4BrowserCalls === 1 || event.summary.includes('snapshot') || event.summary.includes('create_tab')) {
              this.#pushLog(event.ts, 'L4', event.summary, 'ok')
            }
            break
          }
          case 'eval_ultra': {
            this.#evalUltraCalls += 1
            this.#lastL4Action = `eval-ultra: ${event.summary}`.slice(0, 44)
            this.#advancePhase('verify_l4')
            this.#pushPoint(event.ts, 'auditor', '<>')
            this.#pushLog(event.ts, 'eval', event.summary, 'ok')
            break
          }
          case 'rsi_skill': {
            this.#rsiSkillCalls += 1
            if (event.summary.includes('rsi-weigh') || event.summary.includes('damn')) {
              this.#weighCalls += 1
              this.#advancePhase('weigh')
            }
            if (event.summary.includes('rsi-review')) this.#advancePhase('review')
            this.#pushPoint(event.ts, 'auditor', '<>')
            this.#pushLog(event.ts, 'rsi', event.summary, 'ok')
            break
          }
          case 'rsi_cli': {
            this.#rsiCliCalls += 1
            this.#pushPoint(event.ts, 'auditor', '<>')
            this.#pushLog(event.ts, 'rsi-cli', event.summary, 'ok')
            break
          }
          case 'review_subagent': {
            this.#advancePhase('review')
            this.#pushPoint(event.ts, 'reviewer', '==')
            this.#pushLog(event.ts, 'review', event.summary, 'ok')
            break
          }
          case 'handoff': {
            this.#handoffCalls += 1
            this.#pushPoint(event.ts, 'auditor', '<>')
            break
          }
          case 'git_commit': {
            this.#commits += 1
            this.#advancePhase('deliver')
            this.#pushPoint(event.ts, 'auditor', '<>')
            this.#pushLog(event.ts, 'commit', event.summary, 'ok')
            break
          }
          case 'sleep_poll': {
            this.#sleepPollCalls += 1
            this.#estimatedSleepWastedTokens += this.#latestContextTokens
            this.#pushPoint(event.ts, 'main', 'XX')
            this.#pushLog(event.ts, 'warn', `sleep 轮询等待 (${event.summary})`, 'crit')
            break
          }
          case 'coord_poll': {
            this.#coordPollCalls += 1
            this.#pushPoint(event.ts, 'auditor', '<>')
            break
          }
          default: {
            this.#pushPoint(event.ts, 'main', '||')
            break
          }
        }
        break
      }
      case 'tool.result': {
        if (!event.agentId || event.agentId === 'main') {
          const lowTool = event.toolName.toLowerCase()
          if (/^(?:ask_?question|ask_?user|askuserquestion|request_user_input)$/.test(lowTool) || lowTool.includes('ask_question')) {
            this.#waitingUserEvidence = null
          }
          if (/^(?:agent|task|subagent_run|invoke_subagent|spawn_agent|swarm_wait)$/.test(lowTool)) {
            this.#pendingDelegation = null
          }
          this.#lastVerifiedWorkTs = Math.max(this.#lastVerifiedWorkTs, event.ts)
          const textFail = Boolean(event.summary && TEST_FAIL_RE.test(event.summary))
          const recentTestErr = !event.ok && this.#lastTestTs > 0 && event.ts - this.#lastTestTs <= 300_000
          if (textFail || recentTestErr) {
            this.#testFailures += 1
            this.#pushPoint(event.ts, 'main', 'XX')
          }
        }
        break
      }
      case 'subagent.update': {
        const prev = this.#subagents.get(event.agentId)
        const progressed =
          !prev ||
          event.bytes > prev.bytes ||
          event.status !== prev.status ||
          (event.lastSummary !== undefined && event.lastSummary !== prev.lastSummary) ||
          event.ts > prev.lastTs
        const lastProgressTs = progressed ? event.ts : prev.lastProgressTs
        const next: SubagentState = {
          agentId: event.agentId,
          profileName: event.profileName || prev?.profileName || 'subagent',
          status: event.status,
          bytes: event.bytes,
          lastSummary: event.lastSummary ?? prev?.lastSummary ?? '',
          durationSec: event.durationSec ?? prev?.durationSec ?? 0,
          firstTs: prev?.firstTs ?? event.ts,
          lastTs: Math.max(prev?.lastTs ?? 0, event.ts),
          lastProgressTs,
        }
        this.#subagents.set(event.agentId, next)
        if (this.#pendingDelegation && event.ts >= this.#pendingDelegation.ts) {
          this.#pendingDelegation = null
        }
        if (progressed && this.#explicitEvidence?.state === 'unverifiable' && event.ts >= this.#explicitEvidence.ts) {
          this.#explicitEvidence = null
        }
        if (next.profileName.includes('review')) {
          this.#advancePhase('review')
          this.#pushPoint(event.ts, 'reviewer', next.status === 'error' ? 'XX' : '==')
        }
        break
      }
      case 'repo.snapshot': {
        this.#lastRepoEvent = event
        this.#repoRoot = event.root
        if (event.branch) this.#branch = event.branch
        this.#dirtyFiles = event.dirtyCount
        this.#dirtySamples = event.dirtySamples.slice(0, 6)
        this.#dirtyGroups = event.dirtyGroups ? [...event.dirtyGroups] : []
        this.#ledgerExists = event.ledgerExists
        this.#ledgerRuns = event.ledgerRuns
        this.#lockMatches = event.lockMatches
        break
      }
      case 'ai.assessment': {
        this.#ai = event.assessment
        this.#pushLog(
          event.ts,
          'ai',
          event.assessment.error
            ? `AI 判读失败: ${event.assessment.error}`
            : `[${event.assessment.intentClass}/${event.assessment.driftRisk}] ${event.assessment.diagnosis}`,
          event.assessment.driftRisk === 'high' ? 'crit' : 'ok',
        )
        break
      }
      case 'agent.evidence': {
        if (event.agentId && event.agentId !== 'main') break
        this.#explicitEvidence = { ts: event.ts, state: event.state, waitEvidence: event.waitEvidence }
        if (event.state === 'waiting_user') {
          this.#waitingUserEvidence = {
            ts: event.ts,
            source: event.waitEvidence?.source ?? 'wire',
            target: event.waitEvidence?.target ?? 'user',
            reason: event.waitEvidence?.reason ?? 'Waiting for user response',
          }
        } else if (event.state === 'monitoring_child') {
          this.#waitingUserEvidence = null
          const hasRecentSub = [...this.#subagents.values()].some(s => s.status === 'running' && s.lastProgressTs >= event.ts)
          if (!hasRecentSub) {
            this.#pendingDelegation = {
              ts: event.ts,
              source: event.waitEvidence?.source ?? 'wire',
              target: event.waitEvidence?.target ?? 'subagent',
              reason: event.waitEvidence?.reason ?? 'Monitoring delegated child work',
            }
          }
        } else if (event.state === 'verified_working') {
          this.#waitingUserEvidence = null
          this.#lastVerifiedWorkTs = Math.max(this.#lastVerifiedWorkTs, event.ts)
        } else if (event.state === 'idle') {
          this.#waitingUserEvidence = null
          this.#pendingDelegation = null
        } else if (event.state === 'unverifiable') {
          this.#waitingUserEvidence = null
        }
        break
      }
    }
  }

  #computeAlerts(): AntiPatternAlert[] {
    const alerts: AntiPatternAlert[] = []
    if (this.#sleepPollCalls >= 2) {
      alerts.push({
        code: 'sleep_polling',
        severity: this.#sleepPollCalls >= 4 ? 'crit' : 'warn',
        message: `主会话 sleep 轮询 ${this.#sleepPollCalls} 次（建议派发后直接结束回合等异步通知）`,
        count: this.#sleepPollCalls,
        estimatedWastedTokens: this.#estimatedSleepWastedTokens,
      })
    }
    const reviewers = [...this.#subagents.values()].filter(s => s.profileName.includes('review'))
    const heavy = reviewers.filter(r => r.bytes >= 1_000_000 || r.durationSec >= 300)
    if (heavy.length > 0) {
      const top = heavy[heavy.length - 1]
      alerts.push({
        code: 'heavy_reviewer_blind_read',
        severity: top.status === 'running' && top.bytes >= 1_500_000 ? 'crit' : 'warn',
        message: `${top.agentId} 盲读 ${(top.bytes / 1_000_000).toFixed(2)}MB（缺冻结 scoped diff 投喂）`,
        count: heavy.length,
      })
    }
    if (this.#writeCalls >= 3 && !this.#ledgerExists) {
      alerts.push({
        code: 'missing_ledger',
        severity: 'warn',
        message: '真实写码已发生，但 .git/rsi-observations.sqlite3 账本缺失（依赖手工 CLI 记录）',
        count: 1,
      })
    }
    if (this.#dirtyFiles >= 10 && this.#commits === 0) {
      alerts.push({
        code: 'dirty_tree_unsplit',
        severity: this.#dirtyFiles >= 25 ? 'crit' : 'warn',
        message: `工作区脏文件 ${this.#dirtyFiles} 个且 0 次提交（未按单意图切片）`,
        count: this.#dirtyFiles,
      })
    }
    if (this.#latestContextTokens >= 250_000) {
      alerts.push({
        code: 'context_bloat',
        severity: this.#latestContextTokens >= 320_000 ? 'crit' : 'warn',
        message: `上下文膨胀至 ${Math.round(this.#latestContextTokens / 1000)}k tokens（纯文本规则易衰减）`,
        count: this.#latestContextTokens,
      })
    }
    if (this.#coordPollCalls >= 12) {
      alerts.push({
        code: 'coord_status_polling',
        severity: this.#coordPollCalls >= 30 ? 'crit' : 'warn',
        message: `Swarm/看板状态轮询 ${this.#coordPollCalls} 次（建议改用事件唤醒减少编排税）`,
        count: this.#coordPollCalls,
      })
    }
    if (this.#compactionCount >= 2) {
      alerts.push({
        code: 'compaction_amnesia_risk',
        severity: this.#compactionCount >= 3 ? 'crit' : 'warn',
        message: `上下文已大幅压缩 ${this.#compactionCount} 次（峰值 ${Math.round(this.#peakContextTokens / 1000)}k），高风险遗忘架构契约——请按 Slice 切会话并核对黑板不变量`,
        count: this.#compactionCount,
      })
    }
    return alerts
  }

  #computeAgentEvidence(nowMs: number): { agentState: AgentEvidenceState; waitEvidence?: WaitEvidence } {
    if (this.#waitingUserEvidence) {
      return {
        agentState: 'waiting_user',
        waitEvidence: {
          source: this.#waitingUserEvidence.source,
          target: this.#waitingUserEvidence.target,
          elapsedMs: Math.max(0, nowMs - this.#waitingUserEvidence.ts),
          reason: this.#waitingUserEvidence.reason,
        },
      }
    }

    const unfinishedChildren = [...this.#subagents.values()].filter(s => s.status === 'running' || s.status === 'idle')
    const staleChild = unfinishedChildren.find(
      s =>
        (s.status === 'running' && nowMs - s.lastProgressTs > this.#childStaleMs) ||
        (s.status === 'idle' && this.#lastVerifiedWorkTs <= s.lastProgressTs),
    )
    if (staleChild) {
      const elapsedMs = Math.max(0, nowMs - staleChild.lastProgressTs)
      return {
        agentState: 'unverifiable',
        waitEvidence: {
          source: 'stale_child_heartbeat',
          target: staleChild.agentId,
          elapsedMs,
          reason: `No fresh progress from child ${staleChild.agentId} (${staleChild.profileName}) for ${Math.round(elapsedMs / 1000)}s (window ${Math.round(this.#childStaleMs / 1000)}s)`,
        },
      }
    }

    if (this.#pendingDelegation && nowMs - this.#pendingDelegation.ts > this.#delegationMissingMs) {
      const elapsedMs = Math.max(0, nowMs - this.#pendingDelegation.ts)
      return {
        agentState: 'unverifiable',
        waitEvidence: {
          source: 'missing_child_evidence',
          target: this.#pendingDelegation.target,
          elapsedMs,
          reason: `Delegated work (${this.#pendingDelegation.target}) missing child progress or result for ${Math.round(elapsedMs / 1000)}s`,
        },
      }
    }

    const latestRunningProgressTs = unfinishedChildren.reduce((max, s) => Math.max(max, s.lastProgressTs), 0)
    if (this.#explicitEvidence?.state === 'unverifiable' && this.#explicitEvidence.ts >= Math.max(this.#lastVerifiedWorkTs, latestRunningProgressTs)) {
      const ev = this.#explicitEvidence
      return {
        agentState: 'unverifiable',
        waitEvidence: ev.waitEvidence
          ? {
              ...ev.waitEvidence,
              elapsedMs: ev.waitEvidence.elapsedMs ?? Math.max(0, nowMs - ev.ts),
            }
          : {
              source: 'wire',
              elapsedMs: Math.max(0, nowMs - ev.ts),
              reason: 'Unverifiable execution state reported by wire event',
            },
      }
    }

    const runningChildren = unfinishedChildren.filter(s => s.status === 'running')
    if (
      runningChildren.length > 0 &&
      (!this.#activeTurnRunning || this.#pendingDelegation !== null || this.#lastVerifiedWorkTs <= runningChildren[runningChildren.length - 1].lastProgressTs)
    ) {
      const latest = runningChildren[runningChildren.length - 1]
      return {
        agentState: 'monitoring_child',
        waitEvidence: {
          source: 'subagent.update',
          target: latest.agentId,
          elapsedMs: Math.max(0, nowMs - latest.lastProgressTs),
          reason: `Monitoring running child ${latest.agentId} (${latest.profileName})`,
        },
      }
    }

    if (this.#pendingDelegation) {
      return {
        agentState: 'monitoring_child',
        waitEvidence: {
          source: this.#pendingDelegation.source,
          target: this.#pendingDelegation.target,
          elapsedMs: Math.max(0, nowMs - this.#pendingDelegation.ts),
          reason: this.#pendingDelegation.reason,
        },
      }
    }

    if (this.#activeTurnRunning || (this.#explicitEvidence?.state === 'verified_working' && this.#explicitEvidence.ts >= this.#updatedAt)) {
      if (this.#lastVerifiedWorkTs > 0 && nowMs - this.#lastVerifiedWorkTs > this.#childStaleMs * 2) {
        const elapsedMs = Math.max(0, nowMs - this.#lastVerifiedWorkTs)
        return {
          agentState: 'unverifiable',
          waitEvidence: {
            source: 'stale_turn_evidence',
            elapsedMs,
            reason: `Active turn has no fresh tool or telemetry progress for ${Math.round(elapsedMs / 1000)}s`,
          },
        }
      }
      return { agentState: 'verified_working' }
    }

    return { agentState: 'idle' }
  }

  #computeAuditorChecks(nowMs = Date.now()): GateCheck[] {
    const preCode: GateCheck =
      this.#weighCalls > 0
        ? { stage: 'pre_code', label: '实现前：方案权衡/契约', status: 'pass', detail: `weigh/damn=${this.#weighCalls}` }
        : this.#writeCalls > 0
          ? { stage: 'pre_code', label: '实现前：方案权衡/契约', status: 'warn', detail: '未先走 rsi-weigh 直接写码' }
          : { stage: 'pre_code', label: '实现前：方案权衡/契约', status: 'pending', detail: '待决策' }

    const staleSubagent = [...this.#subagents.values()].some(
      s =>
        (s.status === 'running' && nowMs - s.lastProgressTs > this.#childStaleMs) ||
        (s.status === 'idle' && this.#lastVerifiedWorkTs <= s.lastProgressTs),
    )
    const hasReview = this.#subagents.size > 0 || this.#rsiSkillCalls > 0
    const hasL4 = this.#l4BrowserCalls > 0 || this.#evalUltraCalls > 0
    let preClaimStatus: GateStatus = 'pending'
    let preClaimDetail = '待测试/L4/独审'
    if (this.#writeCalls > 0) {
      if (hasL4 && hasReview) {
        if (staleSubagent) {
          preClaimStatus = 'unverifiable'
          preClaimDetail = '独审子代理心跳超窗，状态不可验证'
        } else {
          preClaimStatus = this.#sleepPollCalls >= 2 ? 'warn' : 'pass'
          preClaimDetail = `L4=${this.#l4BrowserCalls} eval=${this.#evalUltraCalls} rev=${this.#subagents.size}`
        }
      } else if (hasL4 || hasReview || this.#testRuns > 0) {
        if (!hasL4 && this.#testRuns === 0 && staleSubagent) {
          preClaimStatus = 'unverifiable'
          preClaimDetail = '独审子代理失联且缺 L4/单测，状态不可验证'
        } else {
          preClaimStatus = 'warn'
          preClaimDetail = `缺 ${!hasL4 ? 'L4验收 ' : ''}${!hasReview ? '独审' : ''}`.trim()
        }
      } else if (this.#pendingDelegation && nowMs - this.#pendingDelegation.ts > this.#delegationMissingMs) {
        preClaimStatus = 'unverifiable'
        preClaimDetail = '委托验证缺证据回执，状态不可验证'
      } else {
        preClaimStatus = 'fail'
        preClaimDetail = '已改码但零验证/零独审'
      }
    }
    const preClaim: GateCheck = {
      stage: 'pre_claim',
      label: '声称完成时：L4+独审',
      status: preClaimStatus,
      detail: preClaimDetail,
    }

    let preCommitStatus: GateStatus = 'pending'
    let preCommitDetail = `脏文件=${this.#dirtyFiles} 提交=${this.#commits}`
    if (this.#dirtyFiles >= 10 && this.#commits === 0) {
      preCommitStatus = 'warn'
      preCommitDetail = `越界(${this.#dirtyFiles}文件/0提交)`
    } else if (this.#lastRepoEvent === null && this.#writeCalls > 0 && this.#commits === 0) {
      preCommitStatus = 'unverifiable'
      preCommitDetail = '未采集仓库快照，提交/账本不可验证'
    } else if (!this.#ledgerExists && this.#writeCalls >= 3) {
      preCommitStatus = 'warn'
      preCommitDetail = '缺 RSI sqlite 观测账本'
    } else if (this.#commits > 0) {
      preCommitStatus = 'pass'
      preCommitDetail = `已切片提交 ${this.#commits} 次`
    }
    const preCommit: GateCheck = {
      stage: 'pre_commit',
      label: '提交前：切片/账本/交接',
      status: preCommitStatus,
      detail: preCommitDetail,
    }
    return [preCode, preClaim, preCommit]
  }

  #buildTimeline(nowMs: number): TimelineRow[] {
    const start = this.#startedAt || nowMs
    const end = Math.max(start + 1000, this.#updatedAt || nowMs)
    const span = end - start
    const ids: TimelineRow['id'][] = ['auditor', 'main', 'browser', 'reviewer', 'human']
    const labels: Record<TimelineRow['id'], string> = {
      auditor: 'auditor',
      main: 'main',
      browser: 'L4/web',
      reviewer: 'review',
      human: 'human',
    }
    const grid = new Map<TimelineRow['id'], string[]>()
    for (const id of ids) grid.set(id, Array.from({ length: TIMELINE_BUCKETS }, () => '..'))

    const priority: Record<string, number> = { '..': 0, '||': 1, '##': 2, '==': 3, '<>': 4, XX: 5 }
    for (const pt of this.#timelinePoints) {
      const idx = Math.max(0, Math.min(TIMELINE_BUCKETS - 1, Math.floor(((pt.ts - start) / span) * TIMELINE_BUCKETS)))
      const cells = grid.get(pt.row)!
      if ((priority[pt.marker] ?? 0) >= (priority[cells[idx]] ?? 0)) {
        cells[idx] = pt.marker
      }
    }
    return ids.map(id => ({ id, label: labels[id], cells: grid.get(id)! }))
  }

  #tokenBreakdown(): TokenBreakdown {
    const totalInput = this.#inputUncached + this.#inputCacheRead + this.#inputCacheCreation
    const cacheHitPct = totalInput > 0 ? clampPct((this.#inputCacheRead / totalInput) * 100) : 0
    return {
      inputUncached: this.#inputUncached,
      inputCacheRead: this.#inputCacheRead,
      inputCacheCreation: this.#inputCacheCreation,
      outputTokens: this.#outputTokens,
      totalTokens: this.#totalTokensUsed,
      cacheHitPct,
    }
  }

  #computeActionBanner(
    alerts: AntiPatternAlert[],
    reviewers: SubagentState[],
    evidence: { agentState: AgentEvidenceState; waitEvidence?: WaitEvidence },
  ): ActionBanner {
    const crit = alerts.find(a => a.severity === 'crit')
    if (this.#sleepPollCalls >= 3) {
      return {
        level: 'crit',
        headlineZh: `建议介入：主会话 sleep 轮询 ${this.#sleepPollCalls} 次`,
        headlineEn: `INTERVENE: sleep polling x${this.#sleepPollCalls}`,
        detailZh: `空烧 ~${Math.round(this.#estimatedSleepWastedTokens / 1000)}k input，建议改异步通知`,
        detailEn: `~${Math.round(this.#estimatedSleepWastedTokens / 1000)}k input wasted; wait async`,
      }
    }
    if (crit) {
      return {
        level: 'crit',
        headlineZh: `高风险告警：${crit.message}`,
        headlineEn: `ACTION NEEDED: ${crit.code}`,
        detailZh: `上下文 ${Math.round(this.#latestContextTokens / 1000)}k · 脏文件 ${this.#dirtyFiles}`,
        detailEn: `ctx ${Math.round(this.#latestContextTokens / 1000)}k · dirty ${this.#dirtyFiles}`,
      }
    }
    const runningRev = reviewers.find(r => r.status === 'running')
    if (runningRev && runningRev.durationSec >= 300) {
      return {
        level: 'warn',
        headlineZh: `关注：${runningRev.agentId} 已运行 ${Math.round(runningRev.durationSec / 60)}m`,
        headlineEn: `WATCH: ${runningRev.agentId} running ${Math.round(runningRev.durationSec / 60)}m`,
        detailZh: `盲读 ${(runningRev.bytes / 1_000_000).toFixed(2)}MB，建议投喂 scoped diff`,
        detailEn: `read ${(runningRev.bytes / 1_000_000).toFixed(2)}MB; feed scoped diff`,
      }
    }
    if (this.#humanRescuePrompts > 0 && this.#humanPrompts > 0 && this.#humanRescuePrompts / this.#humanPrompts >= 0.35) {
      return {
        level: 'warn',
        headlineZh: `注意：人工救火率 ${Math.round((this.#humanRescuePrompts / this.#humanPrompts) * 100)}%`,
        headlineEn: `WATCH: rescue rate ${Math.round((this.#humanRescuePrompts / this.#humanPrompts) * 100)}%`,
        detailZh: `近 ${this.#humanPrompts} 轮人类提问中有 ${this.#humanRescuePrompts} 次纠偏/催促`,
        detailEn: `${this.#humanRescuePrompts} of ${this.#humanPrompts} prompts were rescues`,
      }
    }
    if (alerts.length > 0) {
      return {
        level: 'warn',
        headlineZh: `可继续，有 ${alerts.length} 项治理提醒`,
        headlineEn: `OK with ${alerts.length} alert(s)`,
        detailZh: alerts[0].message,
        detailEn: alerts[0].code,
      }
    }
    if (evidence.agentState === 'unverifiable') {
      return {
        level: 'warn',
        headlineZh: '状态不可验证：子代理或委托缺新鲜进展',
        headlineEn: 'UNVERIFIABLE: stale or missing child evidence',
        detailZh: evidence.waitEvidence?.reason ?? '等待窗口内无新鲜进展，不可误判为健康',
        detailEn: evidence.waitEvidence?.reason ?? 'no fresh progress within evidence window',
      }
    }
    if (evidence.agentState === 'waiting_user') {
      return {
        level: 'ok',
        headlineZh: '等待用户输入中',
        headlineEn: 'WAITING: awaiting user response',
        detailZh: evidence.waitEvidence?.reason ?? '等待回答问题后继续',
        detailEn: evidence.waitEvidence?.reason ?? 'awaiting user input',
      }
    }
    if (evidence.agentState === 'monitoring_child') {
      return {
        level: 'ok',
        headlineZh: '异步监控子代理推进中',
        headlineEn: `MONITORING: ${evidence.waitEvidence?.target ?? 'child'}`,
        detailZh: evidence.waitEvidence?.reason ?? '等待子代理异步回执',
        detailEn: evidence.waitEvidence?.reason ?? 'monitoring delegated child',
      }
    }
    return {
      level: 'ok',
      headlineZh: this.#activeTurnRunning ? '运行健康：可继续自动推进' : '状态健康：当前无阻断告警',
      headlineEn: this.#activeTurnRunning ? 'HEALTHY: autonomous run normal' : 'HEALTHY: no blocking alerts',
      detailZh: `阶段 ${this.#currentPhase} · 轮次 ${this.#turnsTotal} · 脏文件 ${this.#dirtyFiles}`,
      detailEn: `phase ${this.#currentPhase} · turns ${this.#turnsTotal} · dirty ${this.#dirtyFiles}`,
    }
  }

  #sliceEngine(scope: WindowScope, nowMs: number): WatchEngine {
    if (scope === 'all' || !this.#recordHistory || this.#history.length === 0) return this
    const cached = this.#sliceCache.get(scope)
    if (cached && cached.version === this.#historyVersion) return cached.engine

    let startIdx = 0
    if (scope === 'last_30m') {
      const cutoff = (this.#updatedAt || nowMs) - 30 * 60_000
      startIdx = this.#history.findIndex(e => e.ts >= cutoff)
      if (startIdx < 0) startIdx = Math.max(0, this.#history.length - 1)
    } else if (scope === 'current_task') {
      let found = -1
      for (let i = this.#history.length - 1; i >= 0; i--) {
        const e = this.#history[i]
        if (e.type === 'user.prompt' && !e.isSkillActivation && e.text.trim().length >= 8) {
          found = i
          break
        }
      }
      if (found < 0) {
        for (let i = this.#history.length - 1; i >= 0; i--) {
          const e = this.#history[i]
          if (e.type === 'user.prompt' && !e.isSkillActivation) {
            found = i
            break
          }
        }
      }
      startIdx =
        found >= 0
          ? found > 0 && this.#history[found - 1]?.type === 'turn.start'
            ? found - 1
            : found
          : Math.max(0, this.#history.length - 150)
    }

    const sub = new WatchEngine({
      sessionId: this.#sessionId,
      sessionTitle: this.#sessionTitle,
      host: this.#host,
      repoRoot: this.#repoRoot,
      recordHistory: false,
      childStaleMs: this.#childStaleMs,
      delegationMissingMs: this.#delegationMissingMs,
    })

    // Seed prior context tokens & model from before startIdx
    let seedModel = ''
    let seedCtx = 0
    for (let i = 0; i < startIdx; i++) {
      const e = this.#history[i]
      if (e.type === 'turn.end' && e.model) seedModel = e.model
      if (e.type === 'context.tokens' && (!e.agentId || e.agentId === 'main')) seedCtx = e.tokens
    }
    const sliceStartTs = this.#history[startIdx]?.ts ?? nowMs
    if (seedModel) sub.ingest({ type: 'turn.end', ts: sliceStartTs, turnId: '0', model: seedModel })
    if (seedCtx > 0) sub.ingest({ type: 'context.tokens', ts: sliceStartTs, agentId: 'main', tokens: seedCtx })

    for (let i = startIdx; i < this.#history.length; i++) {
      const e = this.#history[i]
      if (e.type === 'subagent.update') {
        if (e.ts < sliceStartTs && e.status !== 'running') continue
      }
      sub.ingest(e)
    }
    if (this.#lastRepoEvent) sub.ingest(this.#lastRepoEvent)
    if (this.#ai) sub.ingest({ type: 'ai.assessment', ts: this.#ai.triggeredAt, assessment: this.#ai })

    this.#sliceCache.set(scope, { version: this.#historyVersion, engine: sub })
    return sub
  }

  buildAiDigest(scope: WindowScope = 'all', nowMs = Date.now()): ObserverDigest {
    const target = this.#sliceEngine(scope, nowMs)
    if (target !== this) return target.buildAiDigest('all', nowMs)

    const evidence = this.#computeAgentEvidence(nowMs)
    const reviewers = [...this.#subagents.values()].filter(s => s.profileName.includes('review'))
    const activeReviewers = reviewers.filter(r => r.status === 'running').length
    const latestRev = reviewers.find(r => r.status === 'running') ?? reviewers[reviewers.length - 1]
    const activeReviewerDetail: ReviewerDetail | null = latestRev
      ? {
          agentId: latestRev.agentId,
          status: latestRev.status,
          bytes: latestRev.bytes,
          durationSec: Math.round(latestRev.durationSec),
        }
      : null
    const elapsedSec = this.#startedAt > 0 ? Math.max(0, Math.round(((this.#updatedAt || this.#startedAt) - this.#startedAt) / 1000)) : 0
    return {
      sessionId: this.#sessionId,
      host: this.#host,
      model: this.#model,
      windowScope: scope,
      currentPhase: this.#currentPhase,
      elapsedSec,
      turnsTotal: this.#turnsTotal,
      humanPrompts: this.#humanPrompts,
      humanRescuePrompts: this.#humanRescuePrompts,
      goalContinuations: this.#goalContinuations,
      toolCallsTotal: this.#toolCallsTotal,
      writeCalls: this.#writeCalls,
      testRuns: this.#testRuns,
      l4BrowserCalls: this.#l4BrowserCalls,
      evalUltraCalls: this.#evalUltraCalls,
      rsiSkillCalls: this.#rsiSkillCalls,
      rsiCliCalls: this.#rsiCliCalls,
      reviewerSubagents: reviewers.length,
      activeReviewers,
      activeReviewerDetail,
      sleepPollCalls: this.#sleepPollCalls,
      coordPollCalls: this.#coordPollCalls,
      estimatedSleepWastedTokens: this.#estimatedSleepWastedTokens,
      startContextTokens: this.#startContextTokens,
      peakContextTokens: this.#peakContextTokens,
      compactionCount: this.#compactionCount,
      latestContextTokens: this.#latestContextTokens,
      totalTokensUsed: this.#totalTokensUsed,
      tokenBreakdown: this.#tokenBreakdown(),
      dirtyFiles: this.#dirtyFiles,
      dirtySamples: this.#dirtySamples,
      dirtyGroups: this.#dirtyGroups.slice(0, 5),
      commits: this.#commits,
      ledgerExists: this.#ledgerExists,
      ledgerRuns: this.#ledgerRuns,
      lockMatches: this.#lockMatches,
      auditorChecks: this.#computeAuditorChecks(nowMs),
      agentState: evidence.agentState,
      ...(evidence.waitEvidence ? { waitEvidence: evidence.waitEvidence } : {}),
      alerts: this.#computeAlerts(),
      recentUserPrompts: [...this.#recentUserPrompts],
      recentLogs: this.#logs.slice(-10).map(l => `[${l.actor}] ${l.text}`),
    }
  }

  getSnapshot(nowMs = Date.now(), scope: WindowScope = 'all'): WatchSnapshot {
    const target = this.#sliceEngine(scope, nowMs)
    if (target !== this) {
      const snap = target.getSnapshot(nowMs, 'all')
      return { ...snap, windowScope: scope }
    }

    const start = this.#startedAt || nowMs
    const end = this.#updatedAt || nowMs
    const elapsedSec = Math.max(0, Math.round((end - start) / 1000))
    const evidence = this.#computeAgentEvidence(nowMs)
    const checks = this.#computeAuditorChecks(nowMs)
    const alerts = this.#computeAlerts()

    const gateSummary = summarizeGateChecks(checks)
    const applicable = checks.filter(c => c.status !== 'pending' && c.status !== 'unverifiable')
    const passed = applicable.filter(c => c.status === 'pass').length
    const warned = applicable.filter(c => c.status === 'warn').length
    const gateCompliancePct =
      applicable.length === 0
        ? gateSummary.unverifiable > 0
          ? 0
          : 100
        : clampPct(((passed + warned * 0.5) / applicable.length) * 100)

    const govCalls = this.#rsiSkillCalls + this.#rsiCliCalls + this.#evalUltraCalls + this.#handoffCalls + this.#coordPollCalls
    const governanceTaxPct = this.#toolCallsTotal === 0 ? 0 : clampPct((govCalls / this.#toolCallsTotal) * 100)
    const humanRescuePct = this.#humanPrompts === 0 ? 0 : clampPct((this.#humanRescuePrompts / this.#humanPrompts) * 100)
    const contextPressurePct = clampPct((this.#latestContextTokens / 400_000) * 100)

    const phaseIdx = PHASE_ORDER.indexOf(this.#currentPhase)
    const phaseProgressPct = clampPct(((phaseIdx + (this.#activeTurnRunning ? 0.6 : 1)) / PHASE_ORDER.length) * 100)

    const reviewers = [...this.#subagents.values()].filter(s => s.profileName.includes('review'))
    const activeRev = reviewers.find(r => r.status === 'running') ?? reviewers[reviewers.length - 1]
    const revRunning = reviewers.some(r => r.status === 'running')
    const revWarn = activeRev ? activeRev.bytes >= 1_000_000 || activeRev.durationSec >= 300 : false

    const mainLane: LaneState = {
      id: 'main',
      label: 'main · 主开发',
      role: this.#model,
      status: this.#sleepPollCalls >= 3 ? 'warn' : this.#activeTurnRunning ? 'running' : 'done',
      progressPct: phaseProgressPct,
      currentAction: this.#lastMainAction,
      detail: `T${this.#activeTurnId}.s${this.#currentStep} 改${this.#writeCalls} 测${this.#testRuns}`,
      tokens: this.#latestContextTokens,
      durationSec: elapsedSec,
    }

    const l4Lane: LaneState = {
      id: 'l4',
      label: 'L4 · eval-ultra',
      role: '真实交互 + 证据门禁',
      status:
        this.#l4BrowserCalls > 0 || this.#evalUltraCalls > 0
          ? this.#activeTurnRunning && this.#currentPhase === 'verify_l4'
            ? 'running'
            : 'done'
          : this.#writeCalls >= 3
            ? 'warn'
            : 'idle',
      progressPct: this.#l4BrowserCalls > 0 && this.#evalUltraCalls > 0 ? 100 : this.#l4BrowserCalls > 0 || this.#evalUltraCalls > 0 ? 68 : 0,
      currentAction: this.#lastL4Action,
      detail: `浏览器 ${this.#l4BrowserCalls} 次 · pack ${this.#evalUltraCalls} 次`,
      tokens: 0,
      durationSec: 0,
    }

    const revLane: LaneState = {
      id: 'reviewer',
      label: 'rsi-reviewer · 独审',
      role: `${reviewers.length} 席只读`,
      status: activeRev ? (revRunning ? (revWarn ? 'warn' : 'running') : 'done') : this.#writeCalls >= 3 ? 'warn' : 'idle',
      progressPct: activeRev ? (revRunning ? 75 : 100) : 0,
      currentAction: activeRev
        ? `${activeRev.agentId} ${(activeRev.bytes / 1024).toFixed(0)}KB${revWarn ? ' [盲读重]' : ''}`
        : '尚未派发独立审查员',
      detail: activeRev ? `${activeRev.status} · ${Math.round(activeRev.durationSec)}s` : '缺独审回执',
      tokens: this.#reviewerTokens,
      durationSec: activeRev ? Math.round(activeRev.durationSec) : 0,
      agentId: activeRev?.agentId,
    }

    const codingCount = this.#writeCalls + this.#readCalls
    const testsL4Count = this.#testRuns + this.#l4BrowserCalls
    const reviewerCount = reviewers.length * 10
    const attrSum = Math.max(1, codingCount + testsL4Count + govCalls + reviewerCount)
    const attribution: AttributionItem[] = [
      { id: 'coding', label: '读/写码', count: codingCount, pct: clampPct((codingCount / attrSum) * 100) },
      { id: 'tests_l4', label: '测试/L4', count: testsL4Count, pct: clampPct((testsL4Count / attrSum) * 100) },
      { id: 'governance', label: 'RSI治理', count: govCalls, pct: clampPct((govCalls / attrSum) * 100) },
      { id: 'reviewer', label: '独审席位', count: reviewers.length, pct: clampPct((reviewerCount / attrSum) * 100) },
    ]

    const reviewerList: ReviewerDetail[] = reviewers.slice(-4).map(r => ({
      agentId: r.agentId,
      status: r.status,
      bytes: r.bytes,
      durationSec: Math.round(r.durationSec),
    }))

    return {
      sessionId: this.#sessionId,
      sessionTitle: this.#sessionTitle,
      host: this.#host,
      repoRoot: this.#repoRoot,
      branch: this.#branch,
      model: this.#model,
      windowScope: scope,
      actionBanner: this.#computeActionBanner(alerts, reviewers, evidence),
      startedAt: this.#startedAt,
      updatedAt: this.#updatedAt,
      elapsedSec,
      currentPhase: this.#currentPhase,
      phaseProgressPct,
      phasesVisited: [...this.#phasesVisited],
      turnsTotal: this.#turnsTotal,
      activeTurnId: this.#activeTurnId,
      activeTurnRunning: this.#activeTurnRunning,
      currentStep: this.#currentStep,
      humanPrompts: this.#humanPrompts,
      humanRescuePrompts: this.#humanRescuePrompts,
      goalContinuations: this.#goalContinuations,
      toolCallsTotal: this.#toolCallsTotal,
      writeCalls: this.#writeCalls,
      testRuns: this.#testRuns,
      l4BrowserCalls: this.#l4BrowserCalls,
      evalUltraCalls: this.#evalUltraCalls,
      rsiSkillCalls: this.#rsiSkillCalls,
      rsiCliCalls: this.#rsiCliCalls,
      commits: this.#commits,
      sleepPollCalls: this.#sleepPollCalls,
      coordPollCalls: this.#coordPollCalls,
      estimatedSleepWastedTokens: this.#estimatedSleepWastedTokens,
      startContextTokens: this.#startContextTokens,
      peakContextTokens: this.#peakContextTokens,
      compactionCount: this.#compactionCount,
      latestContextTokens: this.#latestContextTokens,
      totalTokensUsed: this.#totalTokensUsed,
      tokenBreakdown: this.#tokenBreakdown(),
      dirtyFiles: this.#dirtyFiles,
      dirtySamples: this.#dirtySamples,
      dirtyGroups: this.#dirtyGroups,
      ledgerExists: this.#ledgerExists,
      ledgerRuns: this.#ledgerRuns,
      lockMatches: this.#lockMatches,
      auditorChecks: checks,
      agentState: evidence.agentState,
      ...(evidence.waitEvidence ? { waitEvidence: evidence.waitEvidence } : {}),
      gauges: {
        gateCompliancePct,
        governanceTaxPct,
        humanRescuePct,
        contextPressurePct,
      },
      alerts,
      lanes: [mainLane, l4Lane, revLane],
      reviewers: reviewerList,
      timeline: this.#buildTimeline(nowMs),
      logs: [...this.#logs],
      attribution,
      defectCatch: {
        weighPreCheck: this.#weighCalls,
        unitTest: this.#testFailures,
        l4Browser: this.#l4FixCycles > 0 ? this.#l4FixCycles : this.#l4BrowserCalls > 0 && this.#writeCalls > 0 ? 1 : 0,
        rsiReviewer: reviewers.length,
        humanRescue: this.#humanRescuePrompts,
      },
      brands: {
        harness: toBrandRef(resolveHarnessBrand(this.#host)),
        model: toBrandRef(resolveModelBrand(this.#model)),
        aiModel: this.#ai ? toBrandRef(resolveModelBrand(this.#ai.model)) : undefined,
      },
      ai: this.#ai,
    }
  }
}
