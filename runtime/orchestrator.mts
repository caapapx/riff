import { createHash } from 'node:crypto'

export type DispatchStatus = 'active' | 'accepted' | 'rejected' | 'completed' | 'stale'

export type DispatchRecord = {
  taskId: string
  dispatchId: string
  candidateSha: string
  seatId: string
  targetRepo: string
  issuedAtIso: string
  status: DispatchStatus
}

export type TypedInboxMessageType = 'dispatch' | 'receipt' | 'escalation' | 'wakeup'

export type TypedInboxMessage = {
  type: TypedInboxMessageType
  dispatchId: string
  taskId: string
  candidateSha: string
  seatId: string
  payload: Record<string, unknown>
  sentAtIso: string
}

export type DispatchRejectionReason =
  | 'unknown_dispatch'
  | 'dispatch_not_active'
  | 'mismatched_task'
  | 'mismatched_seat'
  | 'stale_candidate_sha'
  | 'missing_candidate_sha'
  | 'invalid_receipt'

export type IncomingReceipt = {
  type?: string
  dispatchId: string
  taskId?: string
  candidateSha: string
  seatId: string
  verdict?: string
  payload?: Record<string, unknown>
  sentAtIso?: string
}

export type ReceiptValidationResult =
  | {
      accepted: true
      reason: 'accepted'
      record: DispatchRecord
      message: TypedInboxMessage
    }
  | {
      accepted: false
      reason: DispatchRejectionReason
      detail: string
      expected?: {
        dispatchId: string
        taskId: string
        candidateSha: string
        seatId: string
        status: DispatchStatus
      }
      actual: {
        dispatchId: string
        taskId?: string
        candidateSha: string
        seatId: string
      }
      message: TypedInboxMessage
    }

export type WakeupTransitionReason =
  | 'accepted_receipt'
  | 'rejected_receipt'
  | 'blocked_gate'
  | 'unverifiable_stall'
  | 'sleep_poll_escalation'
  | 'dispatch_issued'
  | 'manual_wakeup'

export type WakeupMode = 'followup' | 'steer' | 'auto'

export type WakeupNotification = {
  kind: 'rsi_wakeup'
  reason: WakeupTransitionReason
  coordinatorId: string
  taskId: string
  dispatchId: string
  candidateSha: string
  seatId: string
  summary: string
  inboxMessage: TypedInboxMessage
  sentAtIso: string
}

export type WakeupDeliveryResult = {
  delivered: boolean
  channel: 'followup' | 'steer' | 'none'
  coordinatorId: string
  reason: WakeupTransitionReason
  notification: WakeupNotification
  error?: string
}

export type SleepPollTickInput = {
  taskId: string
  dispatchId?: string
  candidateSha?: string
  seatId?: string
  summary?: string
  command?: string
  ts?: number
}

export type SleepPollState = {
  key: string
  taskId: string
  dispatchId: string
  consecutiveSleepPolls: number
  escalated: boolean
  lastTickAtIso: string | null
  lastProgressAtIso: string | null
}

export type SleepPollTickResult = {
  key: string
  taskId: string
  dispatchId: string
  consecutiveSleepPolls: number
  threshold: number
  escalated: boolean
  justEscalated: boolean
  escalationMessage?: TypedInboxMessage
  wakeup?: Promise<WakeupDeliveryResult>
}

// ── Un-hobbled Orchestration Primitives ──────────────────────────────────

export type CollaborationTopology = 'direct' | 'blackboard' | 'supervisor' | 'handoff' | 'debate'

export type DelegationBasis = 'single_agent' | 'context_isolation' | 'parallel_independent' | 'independent_verification'

export type EffortLevel = 'low' | 'medium' | 'high' | 'xhigh'

export type ResourceSignal = {
  elapsedSec: number
  timeBudgetSec?: number
  tokensUsed?: number
  tokenBudget?: number
  reworkRound: number
  maxReworkRounds: number
  pacing?: 'finish_fast' | 'use_available_budget'
  estimatedCostMultiplier?: number
}

export type TaskPacket = {
  taskId: string
  goal: string
  why: string
  owns: string[]
  mustNotTouch: string[]
  doneMeans: string[]
  topology?: CollaborationTopology
  delegationBasis?: DelegationBasis
  effort?: EffortLevel
  maxReworkRounds?: number
  scopedDiffRef?: string
  resourceSignal?: ResourceSignal
}

export type OwnershipConflict = {
  kind: 'owns_overlap' | 'owns_vs_forbidden'
  taskA: string
  taskB: string
  pathA: string
  pathB: string
}

export type CommandEvidence = {
  command: string
  exitCode: number
  outputTail: string
}

export type VerifierFinding = {
  id: string
  severity: 'P0' | 'P1' | 'P2'
  fileLine: string
  summary: string
  blocksCompletion: boolean
}

export type VerifierVerdict = {
  taskId: string
  candidateSha: string
  round: number
  verdict: 'pass' | 'rework' | 'escalate'
  coderModelFamily?: string
  verifierModelFamily?: string
  touchesUserSurface?: boolean
  l4SurfaceEvidence?: string[]
  requiredInvariants?: string[]
  contractInvariantsChecked?: string[]
  commandEvidence: CommandEvidence[]
  findings: VerifierFinding[]
  unverifiedItems?: string[]
  summary: string
}

export type VerifierGateResult = {
  valid: boolean
  effectiveVerdict: 'pass' | 'rework' | 'escalate'
  violations: string[]
  escalatedDueToRetryCap: boolean
  crossModelVerified: boolean | null
  l4SurfaceVerified: boolean | null
  invariantsVerified: boolean | null
}

export type ExecutionDriver = {
  readonly name: string
  dispatch(packet: TaskPacket, record: DispatchRecord): Promise<{ accepted: boolean; handleId?: string; error?: string }>
  wakeup?(notification: WakeupNotification, mode?: WakeupMode): Promise<WakeupDeliveryResult>
  dispose?(): Promise<void> | void
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

export function extractModelFamily(raw: string): string {
  const cleaned = String(raw ?? '').trim().toLowerCase()
  if (!cleaned) return ''
  const slashIdx = cleaned.lastIndexOf('/')
  const modelId = slashIdx >= 0 ? cleaned.slice(slashIdx + 1) : cleaned
  if (modelId.startsWith('gemini')) return 'gemini'
  if (modelId.startsWith('claude')) return 'claude'
  if (/^(?:gpt|o1|o3|o4|codex)(?:[-._]|$)/.test(modelId)) return 'openai'
  if (modelId.startsWith('hy4') || modelId.startsWith('hunyuan')) return 'hunyuan'
  if (modelId.startsWith('kimi')) return 'kimi'
  if (modelId.startsWith('qwen')) return 'qwen'
  if (modelId.startsWith('deepseek')) return 'deepseek'
  if (modelId.startsWith('glm')) return 'glm'
  const dashIdx = modelId.indexOf('-')
  return dashIdx > 0 ? modelId.slice(0, dashIdx) : modelId
}

const SLEEP_DURATION_RE = /\bsleep\s+(\d+(?:\.\d+)?)\b/gi
const LOOP_CONSTRUCT_RE = /\b(?:while|until|for)\b/i
const RESTART_PROBE_MARKER_RE =
  /\b(?:uvicorn|gunicorn|systemctl|launchctl|docker|nginx|pm2|pkill|kill|healthz|curl|nc|lsof|ssh|restart|reload)\b/i

export function isBenignRestartProbe(command: string): boolean {
  const cmd = String(command ?? '')
  if (!cmd || LOOP_CONSTRUCT_RE.test(cmd) || !RESTART_PROBE_MARKER_RE.test(cmd)) return false
  SLEEP_DURATION_RE.lastIndex = 0
  let count = 0
  let m: RegExpExecArray | null
  while ((m = SLEEP_DURATION_RE.exec(cmd)) !== null) {
    count += 1
    const secs = Number(m[1])
    if (!Number.isFinite(secs) || secs > 8) return false
  }
  return count > 0
}

function isoFromMs(ts?: number): string {
  return new Date(typeof ts === 'number' && Number.isFinite(ts) ? ts : Date.now()).toISOString()
}

function normalizeScopePath(raw: string): string {
  return raw
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/\/+$/, '')
}

function pathsOverlap(aRaw: string, bRaw: string): boolean {
  const a = normalizeScopePath(aRaw)
  const b = normalizeScopePath(bRaw)
  if (!a || !b) return false
  if (a === '.' || b === '.' || a === b) return true
  return a.startsWith(`${b}/`) || b.startsWith(`${a}/`)
}

export function detectOwnershipConflicts(packets: readonly TaskPacket[]): OwnershipConflict[] {
  const conflicts: OwnershipConflict[] = []
  for (let i = 0; i < packets.length; i++) {
    const a = packets[i]
    for (const own of a.owns) {
      for (const forbid of a.mustNotTouch) {
        if (pathsOverlap(own, forbid)) {
          conflicts.push({ kind: 'owns_vs_forbidden', taskA: a.taskId, taskB: a.taskId, pathA: own, pathB: forbid })
        }
      }
    }
    for (let j = i + 1; j < packets.length; j++) {
      const b = packets[j]
      for (const ownA of a.owns) {
        for (const ownB of b.owns) {
          if (pathsOverlap(ownA, ownB)) {
            conflicts.push({ kind: 'owns_overlap', taskA: a.taskId, taskB: b.taskId, pathA: ownA, pathB: ownB })
          }
        }
      }
    }
  }
  return conflicts
}

/**
 * Un-hobbled delegation selector: defaults to single-agent execution and only
 * recommends delegation when context isolation, independent parallel paths,
 * or independent final verification actually justify coordination overhead.
 */
export function evaluateDelegationNeed(input: {
  independentWorkstreams: number
  needsContextIsolation?: boolean
  requiresIndependentVerification?: boolean
  highRiskDecisionConflict?: boolean
  reworkRound?: number
}): {
  delegate: boolean
  basis: DelegationBasis
  topology: CollaborationTopology
  recommendedEffort: EffortLevel
  rationale: string
} {
  const round = Math.max(0, input.reworkRound ?? 0)
  const escalatedEffort: EffortLevel = round >= 2 ? 'xhigh' : round === 1 ? 'high' : 'medium'

  if (input.highRiskDecisionConflict) {
    return {
      delegate: true,
      basis: 'independent_verification',
      topology: 'debate',
      recommendedEffort: 'high',
      rationale: 'High-risk design conflict justifies bounded adversarial debate with a neutral judge.',
    }
  }
  if (input.independentWorkstreams >= 2) {
    return {
      delegate: true,
      basis: 'parallel_independent',
      topology: input.needsContextIsolation ? 'blackboard' : 'supervisor',
      recommendedEffort: escalatedEffort,
      rationale: `${input.independentWorkstreams} disjoint workstreams can run in parallel without shared-file contention.`,
    }
  }
  if (input.needsContextIsolation) {
    return {
      delegate: true,
      basis: 'context_isolation',
      topology: 'blackboard',
      recommendedEffort: escalatedEffort,
      rationale: 'Read-heavy exploration isolated in a separate context prevents polluting the main working context.',
    }
  }
  if (input.requiresIndependentVerification) {
    return {
      delegate: true,
      basis: 'independent_verification',
      topology: 'handoff',
      recommendedEffort: round >= 1 ? 'high' : 'medium',
      rationale: 'Single final completion verification in fresh context avoids self-confirmation without per-step review overhead.',
    }
  }
  return {
    delegate: false,
    basis: 'single_agent',
    topology: 'direct',
    recommendedEffort: escalatedEffort,
    rationale: 'Single cohesive scope: direct execution avoids mandatory delegation overhead.',
  }
}

export function validateVerifierVerdict(
  verdict: VerifierVerdict,
  options: {
    maxReworkRounds?: number
    requireCrossModelFamily?: boolean
    requireCommandEvidence?: boolean
    requireL4SurfaceWhenTouched?: boolean
    requireInvariantsChecked?: boolean
  } = {},
): VerifierGateResult {
  const maxReworkRounds = Math.max(1, options.maxReworkRounds ?? 2)
  const requireCommandEvidence = options.requireCommandEvidence ?? true
  const requireL4SurfaceWhenTouched = options.requireL4SurfaceWhenTouched ?? true
  const requireInvariantsChecked = options.requireInvariantsChecked ?? true
  const violations: string[] = []

  if (!isNonEmptyString(verdict.taskId)) violations.push('missing taskId')
  if (!isNonEmptyString(verdict.candidateSha)) violations.push('missing candidateSha')

  if (requireCommandEvidence) {
    if (!Array.isArray(verdict.commandEvidence) || verdict.commandEvidence.length === 0) {
      violations.push('missing commandEvidence: completion claims must include executed command output')
    } else {
      for (const ev of verdict.commandEvidence) {
        if (!isNonEmptyString(ev.command) || !isNonEmptyString(ev.outputTail)) {
          violations.push(`incomplete commandEvidence for "${ev.command || 'unknown'}"`)
        }
        if (verdict.verdict === 'pass' && ev.exitCode !== 0) {
          violations.push(`cannot return pass when command "${ev.command}" exited with ${ev.exitCode}`)
        }
      }
    }
  }

  for (const finding of verdict.findings ?? []) {
    if (!isNonEmptyString(finding.fileLine)) {
      violations.push(`finding ${finding.id} is missing file:line citation`)
    }
    if (verdict.verdict === 'pass' && finding.blocksCompletion) {
      violations.push(`cannot return pass with blocking finding ${finding.id}`)
    }
  }

  let crossModelVerified: boolean | null = null
  if (isNonEmptyString(verdict.coderModelFamily) && isNonEmptyString(verdict.verifierModelFamily)) {
    const coderFam = extractModelFamily(verdict.coderModelFamily)
    const verifierFam = extractModelFamily(verdict.verifierModelFamily)
    crossModelVerified = Boolean(coderFam && verifierFam && coderFam !== verifierFam)
    if (options.requireCrossModelFamily && !crossModelVerified) {
      violations.push(`verifier model family (${verifierFam || verdict.verifierModelFamily}) matches coder family (${coderFam || verdict.coderModelFamily})`)
    }
  } else if (options.requireCrossModelFamily) {
    violations.push('cross-model verification required but coder/verifier model families were not declared')
  }

  let l4SurfaceVerified: boolean | null = null
  if (verdict.touchesUserSurface) {
    l4SurfaceVerified = Array.isArray(verdict.l4SurfaceEvidence) && verdict.l4SurfaceEvidence.some(isNonEmptyString)
    if (verdict.verdict === 'pass' && requireL4SurfaceWhenTouched && !l4SurfaceVerified) {
      violations.push('missing_l4_surface_evidence: user-surface change cannot pass without L4/browser/live-surface evidence')
    }
  }

  let invariantsVerified: boolean | null = null
  if (Array.isArray(verdict.requiredInvariants) && verdict.requiredInvariants.length > 0) {
    const required = verdict.requiredInvariants.map(s => s.trim()).filter(Boolean)
    if (required.length > 0) {
      const checkedSet = new Set((verdict.contractInvariantsChecked ?? []).map(s => s.trim()).filter(Boolean))
      const missing = required.filter(req => !checkedSet.has(req))
      invariantsVerified = missing.length === 0
      if (verdict.verdict === 'pass' && requireInvariantsChecked && missing.length > 0) {
        violations.push(`unverified_contract_invariant: ${missing.join(', ')}`)
      }
    }
  }

  let effectiveVerdict = verdict.verdict
  let escalatedDueToRetryCap = false
  if (verdict.verdict === 'rework' && verdict.round >= maxReworkRounds) {
    effectiveVerdict = 'escalate'
    escalatedDueToRetryCap = true
  }

  return {
    valid: violations.length === 0,
    effectiveVerdict,
    violations,
    escalatedDueToRetryCap,
    crossModelVerified,
    l4SurfaceVerified,
    invariantsVerified,
  }
}

export function formatResourceSignal(signal: ResourceSignal): string {
  const parts: string[] = []
  if (typeof signal.timeBudgetSec === 'number' && signal.timeBudgetSec > 0) {
    parts.push(`time=${Math.round(signal.elapsedSec)}s/${Math.round(signal.timeBudgetSec)}s`)
  } else {
    parts.push(`elapsed=${Math.round(signal.elapsedSec)}s`)
  }
  if (typeof signal.tokensUsed === 'number' && typeof signal.tokenBudget === 'number' && signal.tokenBudget > 0) {
    parts.push(`tokens=${signal.tokensUsed}/${signal.tokenBudget}`)
  } else if (typeof signal.tokensUsed === 'number') {
    parts.push(`tokens=${signal.tokensUsed}`)
  }
  parts.push(`round=${signal.reworkRound}/${signal.maxReworkRounds}`)
  if (signal.pacing) parts.push(`pacing=${signal.pacing}`)
  if (typeof signal.estimatedCostMultiplier === 'number' && signal.estimatedCostMultiplier >= 4) {
    parts.push(`cost_warning=${signal.estimatedCostMultiplier.toFixed(1)}x`)
  }
  return `[resource_signal] ${parts.join(' | ')}`
}

/**
 * Keeps immutable rules strictly at the front of the prompt so implicit KV
 * prompt caching hits across turns and subagents, placing dynamic state last.
 */
export function buildCacheFriendlyPrompt(input: {
  staticPrefix: string
  frozenBaseline?: string
  dynamicTurn: string
  resourceSignal?: ResourceSignal
}): { prompt: string; staticPrefixSha256: string; sections: { staticBytes: number; baselineBytes: number; dynamicBytes: number } } {
  const staticPart = input.staticPrefix.trim()
  const baselinePart = (input.frozenBaseline ?? '').trim()
  const signalLine = input.resourceSignal ? formatResourceSignal(input.resourceSignal) : ''
  const dynamicPart = [signalLine, input.dynamicTurn.trim()].filter(Boolean).join('\n\n')
  const segments = [staticPart, baselinePart, dynamicPart].filter(Boolean)
  const staticPrefixSha256 = createHash('sha256').update(staticPart, 'utf8').digest('hex')
  return {
    prompt: segments.join('\n\n---\n\n'),
    staticPrefixSha256,
    sections: {
      staticBytes: Buffer.byteLength(staticPart, 'utf8'),
      baselineBytes: Buffer.byteLength(baselinePart, 'utf8'),
      dynamicBytes: Buffer.byteLength(dynamicPart, 'utf8'),
    },
  }
}

export function createTypedInboxMessage(input: {
  type: TypedInboxMessageType
  dispatchId: string
  taskId: string
  candidateSha: string
  seatId: string
  payload?: Record<string, unknown>
  sentAtIso?: string
}): TypedInboxMessage {
  return {
    type: input.type,
    dispatchId: input.dispatchId,
    taskId: input.taskId,
    candidateSha: input.candidateSha,
    seatId: input.seatId,
    payload: { ...(input.payload ?? {}) },
    sentAtIso: input.sentAtIso ?? new Date().toISOString(),
  }
}

export class DispatchAuthority {
  #defaultTargetRepo: string
  #now: () => number
  #onInboxMessage?: (message: TypedInboxMessage) => void
  #records = new Map<string, DispatchRecord>()
  #activeShaByTask = new Map<string, string>()
  #inbox: TypedInboxMessage[] = []

  constructor(options: { defaultTargetRepo?: string; now?: () => number; onInboxMessage?: (message: TypedInboxMessage) => void } = {}) {
    this.#defaultTargetRepo = options.defaultTargetRepo ?? process.cwd()
    this.#now = options.now ?? (() => Date.now())
    this.#onInboxMessage = options.onInboxMessage
  }

  #emitInbox(message: TypedInboxMessage): TypedInboxMessage {
    this.#inbox.push(message)
    this.#onInboxMessage?.(message)
    return message
  }

  recordInboxMessage(message: TypedInboxMessage): TypedInboxMessage {
    return this.#emitInbox({ ...message, payload: { ...message.payload } })
  }

  issueDispatch(input: {
    taskId: string
    dispatchId: string
    candidateSha: string
    seatId: string
    targetRepo?: string
    issuedAtIso?: string
    payload?: Record<string, unknown>
  }): { record: DispatchRecord; staleDispatchIds: string[]; message: TypedInboxMessage } {
    if (!isNonEmptyString(input.taskId)) throw new Error('issueDispatch requires non-empty taskId')
    if (!isNonEmptyString(input.dispatchId)) throw new Error('issueDispatch requires non-empty dispatchId')
    if (!isNonEmptyString(input.candidateSha)) throw new Error('issueDispatch requires non-empty candidateSha')
    if (!isNonEmptyString(input.seatId)) throw new Error('issueDispatch requires non-empty seatId')
    if (this.#records.has(input.dispatchId)) {
      throw new Error(`Dispatch already exists: ${input.dispatchId}`)
    }

    const staleDispatchIds: string[] = []
    for (const existing of this.#records.values()) {
      if (existing.taskId !== input.taskId || existing.status !== 'active') continue
      if (existing.candidateSha !== input.candidateSha || existing.seatId === input.seatId) {
        existing.status = 'stale'
        staleDispatchIds.push(existing.dispatchId)
      }
    }

    const issuedAtIso = input.issuedAtIso ?? isoFromMs(this.#now())
    const record: DispatchRecord = {
      taskId: input.taskId,
      dispatchId: input.dispatchId,
      candidateSha: input.candidateSha,
      seatId: input.seatId,
      targetRepo: input.targetRepo ?? this.#defaultTargetRepo,
      issuedAtIso,
      status: 'active',
    }
    this.#records.set(record.dispatchId, record)
    this.#activeShaByTask.set(record.taskId, record.candidateSha)

    const message = this.#emitInbox(
      createTypedInboxMessage({
        type: 'dispatch',
        dispatchId: record.dispatchId,
        taskId: record.taskId,
        candidateSha: record.candidateSha,
        seatId: record.seatId,
        sentAtIso: issuedAtIso,
        payload: {
          targetRepo: record.targetRepo,
          staleDispatchIds,
          ...(input.payload ?? {}),
        },
      }),
    )

    return { record: { ...record }, staleDispatchIds, message }
  }

  invalidateStaleDispatches(taskId: string, currentCandidateSha: string): DispatchRecord[] {
    if (!isNonEmptyString(taskId) || !isNonEmptyString(currentCandidateSha)) return []
    this.#activeShaByTask.set(taskId, currentCandidateSha)
    const staled: DispatchRecord[] = []
    for (const record of this.#records.values()) {
      if (record.taskId === taskId && record.status === 'active' && record.candidateSha !== currentCandidateSha) {
        record.status = 'stale'
        staled.push({ ...record })
      }
    }
    return staled
  }

  completeDispatch(dispatchId: string, status: 'completed' | 'rejected' | 'stale' = 'completed'): DispatchRecord | undefined {
    const record = this.#records.get(dispatchId)
    if (!record) return undefined
    record.status = status
    return { ...record }
  }

  getDispatch(dispatchId: string): DispatchRecord | undefined {
    const record = this.#records.get(dispatchId)
    return record ? { ...record } : undefined
  }

  listDispatches(filter?: { taskId?: string; seatId?: string; status?: DispatchStatus }): DispatchRecord[] {
    const out: DispatchRecord[] = []
    for (const record of this.#records.values()) {
      if (filter?.taskId && record.taskId !== filter.taskId) continue
      if (filter?.seatId && record.seatId !== filter.seatId) continue
      if (filter?.status && record.status !== filter.status) continue
      out.push({ ...record })
    }
    return out
  }

  validateReceipt(
    receipt: IncomingReceipt,
    options?: { targetStatus?: 'accepted' | 'completed'; sentAtIso?: string },
  ): ReceiptValidationResult {
    const sentAtIso = options?.sentAtIso ?? receipt?.sentAtIso ?? isoFromMs(this.#now())
    const actual = {
      dispatchId: typeof receipt?.dispatchId === 'string' ? receipt.dispatchId : '',
      taskId: typeof receipt?.taskId === 'string' ? receipt.taskId : undefined,
      candidateSha: typeof receipt?.candidateSha === 'string' ? receipt.candidateSha : '',
      seatId: typeof receipt?.seatId === 'string' ? receipt.seatId : '',
    }

    const reject = (
      reason: DispatchRejectionReason,
      detail: string,
      record?: DispatchRecord,
    ): Extract<ReceiptValidationResult, { accepted: false }> => {
      const expected = record
        ? {
            dispatchId: record.dispatchId,
            taskId: record.taskId,
            candidateSha: record.candidateSha,
            seatId: record.seatId,
            status: record.status,
          }
        : undefined
      const message = this.#emitInbox(
        createTypedInboxMessage({
          type: 'receipt',
          dispatchId: actual.dispatchId,
          taskId: actual.taskId ?? record?.taskId ?? '',
          candidateSha: actual.candidateSha,
          seatId: actual.seatId,
          sentAtIso,
          payload: {
            ...(receipt?.payload ?? {}),
            accepted: false,
            reason,
            detail,
            ...(expected ? { expected } : {}),
            actual,
          },
        }),
      )
      return {
        accepted: false,
        reason,
        detail,
        ...(expected ? { expected } : {}),
        actual,
        message,
      }
    }

    if (!receipt || typeof receipt !== 'object' || !isNonEmptyString(actual.dispatchId) || !isNonEmptyString(actual.seatId)) {
      return reject('invalid_receipt', 'Receipt requires non-empty dispatchId and seatId')
    }
    if (!isNonEmptyString(actual.candidateSha)) {
      const maybeRecord = this.#records.get(actual.dispatchId)
      return reject('missing_candidate_sha', 'Receipt is missing candidateSha', maybeRecord)
    }

    const record = this.#records.get(actual.dispatchId)
    if (!record) {
      return reject('unknown_dispatch', `Unknown dispatchId: ${actual.dispatchId}`)
    }

    if (isNonEmptyString(actual.taskId) && actual.taskId !== record.taskId) {
      return reject('mismatched_task', `Task mismatch: expected ${record.taskId}, got ${actual.taskId}`, record)
    }

    if (actual.seatId !== record.seatId) {
      return reject('mismatched_seat', `Seat mismatch: expected ${record.seatId}, got ${actual.seatId}`, record)
    }

    const currentTaskSha = this.#activeShaByTask.get(record.taskId)
    if (currentTaskSha && currentTaskSha !== record.candidateSha && record.status === 'active') {
      record.status = 'stale'
    }

    if (actual.candidateSha !== record.candidateSha || record.status === 'stale' || (currentTaskSha && actual.candidateSha !== currentTaskSha)) {
      return reject(
        'stale_candidate_sha',
        `Stale candidateSha: dispatch=${record.candidateSha}, activeTaskSha=${currentTaskSha ?? record.candidateSha}, receipt=${actual.candidateSha}`,
        record,
      )
    }

    if (record.status !== 'active') {
      return reject('dispatch_not_active', `Dispatch ${record.dispatchId} is ${record.status}, not active`, record)
    }

    record.status = options?.targetStatus ?? 'accepted'
    const message = this.#emitInbox(
      createTypedInboxMessage({
        type: 'receipt',
        dispatchId: record.dispatchId,
        taskId: record.taskId,
        candidateSha: record.candidateSha,
        seatId: record.seatId,
        sentAtIso,
        payload: {
          ...(receipt.payload ?? {}),
          accepted: true,
          reason: 'accepted',
          verdict: receipt.verdict ?? 'accepted',
        },
      }),
    )

    return {
      accepted: true,
      reason: 'accepted',
      record: { ...record },
      message,
    }
  }

  getInboxMessages(filter?: { type?: TypedInboxMessageType; taskId?: string; dispatchId?: string }): TypedInboxMessage[] {
    return this.#inbox
      .filter(msg => {
        if (filter?.type && msg.type !== filter.type) return false
        if (filter?.taskId && msg.taskId !== filter.taskId) return false
        if (filter?.dispatchId && msg.dispatchId !== filter.dispatchId) return false
        return true
      })
      .map(msg => ({ ...msg, payload: { ...msg.payload } }))
  }
}

type MutableSleepPollState = {
  key: string
  taskId: string
  dispatchId: string
  consecutiveSleepPolls: number
  escalated: boolean
  lastTickAtIso: string | null
  lastProgressAtIso: string | null
}

export class SleepPollTracker {
  #threshold: number
  #states = new Map<string, MutableSleepPollState>()

  constructor(threshold = 3) {
    this.#threshold = Math.max(1, Math.floor(threshold))
  }

  static makeKey(taskId: string, dispatchId = ''): string {
    return `${taskId}::${dispatchId || 'none'}`
  }

  get threshold(): number {
    return this.#threshold
  }

  recordTick(input: SleepPollTickInput): {
    state: SleepPollState
    justEscalated: boolean
    ignoredBenignProbe?: boolean
    escalationMessage?: TypedInboxMessage
  } {
    const taskId = input.taskId || 'default-task'
    const dispatchId = input.dispatchId ?? ''
    const key = SleepPollTracker.makeKey(taskId, dispatchId)
    if (input.command && isBenignRestartProbe(input.command)) {
      const existing = this.#states.get(key)
      const state: SleepPollState = existing
        ? { ...existing }
        : {
            key,
            taskId,
            dispatchId,
            consecutiveSleepPolls: 0,
            escalated: false,
            lastTickAtIso: null,
            lastProgressAtIso: null,
          }
      return {
        state,
        justEscalated: false,
        ignoredBenignProbe: true,
      }
    }
    const nowIso = isoFromMs(input.ts)
    let entry = this.#states.get(key)
    if (!entry) {
      entry = {
        key,
        taskId,
        dispatchId,
        consecutiveSleepPolls: 0,
        escalated: false,
        lastTickAtIso: null,
        lastProgressAtIso: null,
      }
      this.#states.set(key, entry)
    }

    entry.consecutiveSleepPolls += 1
    entry.lastTickAtIso = nowIso

    let justEscalated = false
    let escalationMessage: TypedInboxMessage | undefined
    if (entry.consecutiveSleepPolls >= this.#threshold && !entry.escalated) {
      entry.escalated = true
      justEscalated = true
      escalationMessage = createTypedInboxMessage({
        type: 'escalation',
        dispatchId,
        taskId,
        candidateSha: input.candidateSha ?? '',
        seatId: input.seatId ?? '',
        sentAtIso: nowIso,
        payload: {
          reason: 'sleep_poll_escalation',
          consecutiveSleepPolls: entry.consecutiveSleepPolls,
          threshold: this.#threshold,
          summary: input.summary ?? `sleep_poll >= ${this.#threshold} without verifiable progress`,
        },
      })
    }

    return {
      state: { ...entry },
      justEscalated,
      escalationMessage,
    }
  }

  recordProgress(input: { taskId: string; dispatchId?: string; ts?: number }): void {
    const nowIso = isoFromMs(input.ts)
    if (input.dispatchId !== undefined) {
      const key = SleepPollTracker.makeKey(input.taskId, input.dispatchId)
      const entry = this.#states.get(key)
      if (entry) {
        entry.consecutiveSleepPolls = 0
        entry.escalated = false
        entry.lastProgressAtIso = nowIso
      }
      return
    }
    for (const entry of this.#states.values()) {
      if (entry.taskId === input.taskId) {
        entry.consecutiveSleepPolls = 0
        entry.escalated = false
        entry.lastProgressAtIso = nowIso
      }
    }
  }

  getState(taskId: string, dispatchId = ''): SleepPollState | undefined {
    const entry = this.#states.get(SleepPollTracker.makeKey(taskId, dispatchId))
    return entry ? { ...entry } : undefined
  }

  listStates(): SleepPollState[] {
    return [...this.#states.values()].map(entry => ({ ...entry }))
  }
}
