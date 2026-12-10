import { spawn } from 'node:child_process'
import type { AiAssessment, AiTriggerReason, ObserverDigest, WatchEngine } from './watch-model.mts'

export const DEFAULT_AI_BASE_URL = 'http://127.0.0.1:3425/v1'
export const DEFAULT_FAST_MODEL = 'qwen4-local/local/Qwen4-35B-A3B-6bit'
export const DEFAULT_DEEP_MODEL = 'qwen4-local/local/Qwen4-35B-A3B-6bit'

export type GatewayProbeResult = {
  reachable: boolean
  baseUrl: string
  models: string[]
}

export interface AiJudgePort {
  readonly name: string
  readonly model: string
  evaluate(digest: ObserverDigest, reason: AiTriggerReason, signal?: AbortSignal, lang?: 'zh' | 'en'): Promise<AiAssessment>
}

export type OpenAiCompatOptions = {
  baseUrl?: string
  apiKey?: string
  model?: string
  timeoutMs?: number
  maxTokens?: number
  reasoningEffort?: string
}

export type DshHeadlessOptions = {
  profile?: string
  executable?: string
  timeoutMs?: number
}

const SYSTEM_PROMPT = [
  'You are an out-of-band RSI (Recursive Self-Improvement) engineering auditor.',
  'Analyze the compact session telemetry digest and respond ONLY with valid JSON matching:',
  '{"intent_class":"new_feature|bugfix|design_rework|human_rescue|review_wait|acceptance","drift_risk":"low|medium|high","diagnosis":"concise diagnosis","kit_recommendations":["actionable RSI kit fix 1","fix 2"],"confidence":0.0}',
  'Rules: judge strictly from telemetry facts; highlight governance tax, sleep polling, blind reviewer reads, or missing L4/weigh gates.',
].join('\n')

function buildPrompt(digest: ObserverDigest, reason: AiTriggerReason, lang: 'zh' | 'en' = 'en'): string {
  const modeNote =
    reason === 'retro_deep'
      ? 'Deep RSI Kit Retro Mode: pinpoint root-cause rule/harness defects (missing weigh/review/L4/ledger/sleep polling/blind diff) and give concrete kit fixes.'
      : 'Fast Live Audit Mode: classify user intent/rework, assess drift risk, and surface concise live bottleneck.'
  const langRule =
    lang === 'en'
      ? 'Language: write diagnosis (<=60 chars) and kit_recommendations (<=48 chars each) strictly in concise English.'
      : 'Language: write diagnosis (<=45 Chinese chars) and kit_recommendations (<=38 Chinese chars each) strictly in concise Chinese.'
  return `${SYSTEM_PROMPT}\n${modeNote}\n${langRule}\n\nTrigger: ${reason}\nTelemetry Digest:\n${JSON.stringify(digest)}`
}

export function parseAiJudgeResponse(raw: string, backend: string, model: string, reason: AiTriggerReason, latencyMs: number): AiAssessment {
  const withoutThink = raw.replace(/<think>[\s\S]*?<\/think>/gi, '')
  const stripped = withoutThink
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim()
  const jsonStart = stripped.indexOf('{')
  const jsonEnd = stripped.lastIndexOf('}')
  const candidate = jsonStart >= 0 && jsonEnd > jsonStart ? stripped.slice(jsonStart, jsonEnd + 1) : stripped
  const obj = JSON.parse(candidate) as Record<string, unknown>
  const drift = obj.drift_risk === 'high' || obj.drift_risk === 'medium' ? obj.drift_risk : 'low'
  const recs = Array.isArray(obj.kit_recommendations)
    ? obj.kit_recommendations.filter((x): x is string => typeof x === 'string').slice(0, 3)
    : []
  const confRaw = typeof obj.confidence === 'number' ? obj.confidence : 0.7
  return {
    triggeredAt: Date.now(),
    reason,
    backend,
    model,
    latencyMs,
    intentClass: typeof obj.intent_class === 'string' ? obj.intent_class : 'unknown',
    driftRisk: drift,
    diagnosis: typeof obj.diagnosis === 'string' ? obj.diagnosis.slice(0, 120) : 'No clear diagnosis',
    kitRecommendations: recs,
    confidence: Math.max(0, Math.min(1, confRaw)),
  }
}

export function createInjectedLlmJudge(
  name: string,
  model: string,
  invokeFn: (prompt: string, signal?: AbortSignal) => Promise<string>,
): AiJudgePort {
  return {
    name,
    model,
    async evaluate(digest, reason, signal, lang = 'en') {
      const started = Date.now()
      try {
        const text = await invokeFn(buildPrompt(digest, reason, lang), signal)
        return parseAiJudgeResponse(text, name, model, reason, Date.now() - started)
      } catch (err) {
        return {
          triggeredAt: Date.now(),
          reason,
          backend: name,
          model,
          latencyMs: Date.now() - started,
          intentClass: 'unknown',
          driftRisk: 'low',
          diagnosis: lang === 'en' ? 'AI unavailable (deterministic fallback)' : 'AI 判读不可用（已降级为纯确定性观测）',
          kitRecommendations: [],
          confidence: 0,
          error: err instanceof Error ? err.message : String(err),
        }
      }
    },
  }
}

export async function probeOpenAiCompatGateway(
  baseUrl = process.env.RSI_OBSERVER_API_BASE || process.env.OPENAI_BASE_URL || DEFAULT_AI_BASE_URL,
  timeoutMs = 400,
  apiKey = process.env.RSI_OBSERVER_API_KEY ?? process.env.OPENAI_API_KEY ?? '',
): Promise<GatewayProbeResult> {
  const base = baseUrl.replace(/\/+$/, '')
  try {
    const headers: Record<string, string> = {}
    if (apiKey) headers.authorization = `Bearer ${apiKey}`
    const res = await fetch(`${base}/models`, { headers, signal: AbortSignal.timeout(timeoutMs) })
    if (!res.ok) return { reachable: false, baseUrl: base, models: [] }
    const body = (await res.json()) as { data?: Array<{ id?: unknown }> }
    const models = Array.isArray(body.data) ? body.data.map(m => (typeof m?.id === 'string' ? m.id : '')).filter(Boolean) : []
    return { reachable: true, baseUrl: base, models }
  } catch {
    return { reachable: false, baseUrl: base, models: [] }
  }
}

export function createOpenAiCompatJudge(opts: OpenAiCompatOptions = {}): AiJudgePort {
  const baseUrl = (opts.baseUrl || process.env.RSI_OBSERVER_API_BASE || process.env.OPENAI_BASE_URL || DEFAULT_AI_BASE_URL).replace(/\/+$/, '')
  const apiKey = opts.apiKey ?? process.env.RSI_OBSERVER_API_KEY ?? process.env.OPENAI_API_KEY ?? ''
  const model = opts.model || process.env.RSI_OBSERVER_MODEL || DEFAULT_FAST_MODEL
  const timeoutMs = opts.timeoutMs ?? 20_000
  const maxTokens = opts.maxTokens ?? 1000
  const reasoningEffort = opts.reasoningEffort ?? (model.includes('hy4') ? 'none' : undefined)

  return createInjectedLlmJudge('openai-compat', model, async (prompt, signal) => {
    const headers: Record<string, string> = { 'content-type': 'application/json' }
    if (apiKey) headers.authorization = `Bearer ${apiKey}`
    const combinedSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs)
    const body: Record<string, unknown> = {
      model,
      temperature: 0.1,
      max_tokens: maxTokens,
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: prompt.slice(SYSTEM_PROMPT.length).trim() },
      ],
    }
    if (reasoningEffort) body.reasoning_effort = reasoningEffort
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers,
      signal: combinedSignal,
      body: JSON.stringify(body),
    })
    if (!res.ok) throw Error(`HTTP ${res.status} from ${baseUrl}`)
    const payload = (await res.json()) as {
      choices?: Array<{ finish_reason?: string; message?: { content?: string; reasoning_content?: string } }>
    }
    const msg = payload.choices?.[0]?.message
    const content = msg?.content?.trim() ? msg.content : msg?.reasoning_content
    if (typeof content !== 'string' || !content.trim()) {
      const reason = payload.choices?.[0]?.finish_reason ?? 'unknown'
      throw Error(`empty chat/completions response (finish=${reason})`)
    }
    return content
  })
}

export function createDshHeadlessJudge(opts: DshHeadlessOptions = {}): AiJudgePort {
  const executable = opts.executable || 'dsh'
  const profile = opts.profile ?? process.env.RSI_OBSERVER_DSH_PROFILE
  const timeoutMs = opts.timeoutMs ?? 25_000
  const labelModel = profile ? `dsh:${profile}` : 'dsh:headless'

  return createInjectedLlmJudge('dsh-headless', labelModel, (prompt, signal) => {
    return new Promise((resolve, reject) => {
      const args = ['headless', ...(profile ? ['--profile', profile] : []), prompt]
      const child = spawn(executable, args, { stdio: ['ignore', 'pipe', 'pipe'] })
      let stdout = ''
      let stderr = ''
      const timer = setTimeout(() => {
        child.kill('SIGTERM')
        reject(Error(`dsh headless timed out after ${timeoutMs}ms`))
      }, timeoutMs)
      const onAbort = () => {
        clearTimeout(timer)
        child.kill('SIGTERM')
        reject(Error('aborted'))
      }
      if (signal) {
        if (signal.aborted) {
          onAbort()
          return
        }
        signal.addEventListener('abort', onAbort, { once: true })
      }
      child.stdout.on('data', (chunk: Buffer) => {
        stdout += chunk.toString('utf8')
      })
      child.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8')
      })
      child.on('error', err => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        reject(err)
      })
      child.on('close', code => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        if (code !== 0) reject(Error(`dsh exited ${code}: ${stderr.slice(0, 120)}`))
        else resolve(stdout)
      })
    })
  })
}

export class AiJudgeController {
  #port: AiJudgePort
  #deepPort: AiJudgePort | null
  #engine: WatchEngine
  #cooldownMs: number
  #lang: 'zh' | 'en' = 'zh'
  #inFlight = false
  #inFlightPromise: Promise<AiAssessment | null> | null = null
  #lastRunAt = 0
  #disposed = false

  constructor(port: AiJudgePort, engine: WatchEngine, cooldownMs = 15_000, deepPort?: AiJudgePort, lang: 'zh' | 'en' = 'zh') {
    this.#port = port
    this.#deepPort = deepPort ?? null
    this.#engine = engine
    this.#cooldownMs = cooldownMs
    this.#lang = lang
  }

  get inFlight(): boolean {
    return this.#inFlight
  }

  setLang(lang: 'zh' | 'en'): void {
    this.#lang = lang
  }

  dispose(): void {
    this.#disposed = true
  }

  async trigger(reason: AiTriggerReason, force = false, lang?: 'zh' | 'en'): Promise<AiAssessment | null> {
    if (this.#disposed) return null
    if (this.#inFlight) {
      if (!force) return null
      await this.#inFlightPromise?.catch(() => null)
      if (this.#disposed || this.#inFlight) return null
    }
    const now = Date.now()
    if (!force && now - this.#lastRunAt < this.#cooldownMs) return null
    this.#inFlight = true
    this.#lastRunAt = now
    const useLang = lang ?? this.#lang
    const selectedPort = reason === 'retro_deep' ? (this.#deepPort ?? this.#port) : this.#port
    const run = (async (): Promise<AiAssessment | null> => {
      try {
        const digest = this.#engine.buildAiDigest()
        const assessment = await selectedPort.evaluate(digest, reason, undefined, useLang)
        if (!this.#disposed) {
          this.#engine.ingest({ type: 'ai.assessment', ts: Date.now(), assessment })
          this.#engine.notify()
        }
        return assessment
      } finally {
        this.#inFlight = false
        this.#inFlightPromise = null
      }
    })()
    this.#inFlightPromise = run
    return run
  }
}
