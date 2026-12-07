import { type Fields, type Value, Float, choice, compareText, fields, fingerprint, flag, get, identifiers, integer, label } from './wire.mts'

const DEFAULT = { version: 'baseline', pilot_percent: 0, max_seats: 3, max_latency_ms: 120000 }
const PHASES = ['explore', 'validate', 'operate', 'retire']
const ACTIVITIES = ['implement', 'assess', 'diagnose', 'review', 'retro', 'commit', 'deploy']
const BOUNDARIES = ['none', 'value', 'identity', 'visibility', 'irreversible', 'authority', 'unknown']
const ROLES = ['implement', 'retrieve', 'analyze', 'counterexample', 'verify']
const TIERS = ['fast', 'general', 'frontier']
const TARGETS = ['test', 'production']
const WRITES = ['commit', 'deploy']
const CORE = ['project', 'module', 'candidate', 'phase', 'environment', 'activity', 'risk', 'boundary', 'project_review']
const FLAGS = ['freeze', 'live_effect', 'external_unknown', 'conflict', 'skills_verified', 'pilot_eligible']

export function policy(raw: Value) {
  const cfg = { ...DEFAULT, ...fields(raw, Object.keys(DEFAULT)) }
  return { version: label(cfg.version), pilot_percent: integer(cfg.pilot_percent, 0, 100),
    max_seats: integer(cfg.max_seats, 1, 8), max_latency_ms: integer(cfg.max_latency_ms, 1, 3600000) }
}

function instant(input: Value): bigint {
  if (typeof input !== 'string') throw Error('expected timestamp with timezone')
  const match = /^(\d{4})(-?)(\d{2})\2(\d{2}).(\d{2}(?::\d{2}(?::\d{2})?|\d{2}(?:\d{2})?)?)(?:[.,](\d+))?(Z|[+-]\d{2}(?::\d{2}(?::\d{2})?|\d{2}(?:\d{2})?)?(?:[.,]\d+)?)$/u.exec(input)
  if (!match || match[0] !== input) throw Error('expected timestamp with timezone')
  const [, y, , m, d, digitsTime, fraction = '', zone] = match
  const parts = digitsTime.replace(/:/g, '')
  const [h, mi, s] = [Number(parts.slice(0, 2)), Number(parts.slice(2, 4)), Number(parts.slice(4, 6))]
  const date = new Date(0)
  date.setUTCFullYear(+y, +m - 1, +d)
  if (+y < 1 || date.getUTCFullYear() !== +y || date.getUTCMonth() !== +m - 1 || date.getUTCDate() !== +d || +h > 23 || +mi > 59 || +s > 59) throw Error('invalid timestamp')
  const micros = (digits: string) => BigInt(digits.padEnd(6, '0').slice(0, 6))
  const second = 1_000_000n
  const time = BigInt(date.valueOf()) * 1000n + BigInt(+h * 3600 + +mi * 60 + +s) * second + micros(fraction)
  if (zone === 'Z') return time
  const [digits, extra = ''] = zone.slice(1).replace(/:/g, '').split(/[.,]/)
  const offsetSeconds = Number(digits.slice(0, 2)) * 3600 + Number(digits.slice(2, 4)) * 60 + Number(digits.slice(4, 6))
  const delta = offsetSeconds ? BigInt(offsetSeconds) * second + micros(extra) : 0n
  if (delta >= 86400n * second) throw Error('invalid timezone offset')
  return time + (zone[0] === '+' ? -delta : delta)
}

function windowMatches(req: Fields, environment: Value): boolean {
  const raw = get(req, 'window', null)
  if (raw === null) return false
  const keys = ['project', 'module', 'environment', 'actions', 'candidate', 'ref', 'start', 'end', 'as_of', 'revoked']
  const window = fields(raw, keys, keys)
  for (const key of ['project', 'module', 'candidate', 'ref']) label(window[key])
  choice(window.environment, TARGETS)
  const actions = identifiers(window.actions).map(action => choice(action, WRITES))
  const [start, end, at] = ['start', 'end', 'as_of'].map(key => instant(window[key]))
  if (end <= start) throw Error('window end must follow start')
  return !flag(window.revoked) && start <= at && at < end && window.environment === environment &&
    actions.includes(String(req.activity)) && ['project', 'module', 'candidate'].every(key => window[key] === req[key])
}

function validateModels(value: Value) {
  if (!Array.isArray(value) || value.length > 128) throw Error('expected bounded model profile list')
  const keys = ['model', 'tier', 'role', 'effort', 'qualified', 'cost', 'latency_ms']
  return value.map(raw => {
    const row = fields(raw, keys, keys)
    const cost = row.cost instanceof Float ? row.cost.value : row.cost
    if (!(typeof cost === 'number' || typeof cost === 'bigint') || !Number.isFinite(Number(cost)) || cost < 0) throw Error('cost must be finite and nonnegative')
    return { model: label(row.model), tier: choice(row.tier, TIERS), role: choice(row.role, ROLES),
      effort: row.effort === null ? null : label(row.effort), qualified: flag(row.qualified), cost,
      latency_ms: integer(row.latency_ms, 0, 3600000) }
  })
}

function validateRequest(raw: Value) {
  const optional = [...FLAGS, 'independent_sources', 'skills', 'models', 'pinned_model', 'contract', 'host_seats', 'experiment', 'manual_roles', 'sync_review', 'window', 'outcome_state']
  const req = fields(raw, [...CORE, ...optional], CORE)
  for (const key of ['project', 'module', 'candidate', 'contract', 'pinned_model']) if (Object.hasOwn(req, key)) label(req[key])
  choice(req.phase, PHASES)
  choice(req.environment, TARGETS)
  choice(req.activity, ACTIVITIES)
  choice(req.risk, ['low', 'medium', 'high', 'unknown'])
  choice(req.boundary, BOUNDARIES)
  choice(req.project_review, ['self', 'independent', 'joint'])
  choice(get(req, 'experiment', 'observe'), ['observe', 'shadow', 'pilot'])
  choice(get(req, 'sync_review', 'none'), ['none', 'waivable', 'required'])
  choice(get(req, 'outcome_state', 'new'), ['new', 'unknown'])
  for (const key of FLAGS) if (Object.hasOwn(req, key)) flag(req[key])
  const sources = integer(get(req, 'independent_sources', 1), 1, 8)
  const host = integer(get(req, 'host_seats', 1), 1, 64)
  const skills = identifiers(get(req, 'skills', []))
  let manual: string[] | undefined
  if (Object.hasOwn(req, 'manual_roles')) {
    if (!Array.isArray(req.manual_roles) || !req.manual_roles.length || req.manual_roles.length > 8) throw Error('manual_roles must contain 1–8 seats')
    manual = req.manual_roles.map(role => choice(role, ROLES))
  }
  return { req, sources, host, skills, manual, models: validateModels(get(req, 'models', [])) }
}

function team(req: Fields, sources: number, manual?: string[]): [string, string[]] {
  if (manual) return ['manual', manual]
  if (req.activity === 'review') return ['independent-review', ['verify']]
  if (req.activity === 'retro') return ['paired-replay', ['analyze', 'counterexample', 'verify']]
  if (req.conflict) return ['challenge', ['analyze', 'counterexample', 'verify']]
  if (sources > 1) return ['parallel-evidence', ['retrieve', 'verify']]
  return ['single', [req.activity === 'assess' || req.activity === 'diagnose' ? 'analyze' : 'implement']]
}

function selectModel(req: Fields, models: ReturnType<typeof validateModels>, role: string, limit: number): Fields {
  const options = models.filter(m => m.role === role && m.qualified && m.latency_ms <= limit && (!Object.hasOwn(req, 'pinned_model') || m.model === req.pinned_model))
  options.sort((a, b) => a.cost < b.cost ? -1 : a.cost > b.cost ? 1 : a.latency_ms - b.latency_ms || compareText(a.model, b.model) || compareText(a.effort ?? '', b.effort ?? ''))
  const best = options[0]
  if (!best) return { role, selection: models.length || Object.hasOwn(req, 'pinned_model') ? 'unavailable' : 'host-default', model: null, effort: null }
  return { role, selection: 'requested', model: best.model, effort: best.effort, tier: best.tier }
}

export function decide(raw: Value, rawPolicy: Value): Fields {
  const { req, sources, host, skills, manual, models } = validateRequest(raw)
  const cfg = policy(rawPolicy)
  const environment = req.live_effect ? 'production' : req.environment
  const activity = String(req.activity)
  const reasons: string[] = []
  if (req.freeze && WRITES.includes(activity)) reasons.push('frozen')
  if (req.phase === 'retire' && activity === 'deploy') reasons.push('retirement-plan-required')
  if (req.phase === 'explore' && environment === 'production' && activity === 'deploy') reasons.push('exposure-decision-required')
  if (req.boundary !== 'none' || req.risk === 'unknown' || req.risk === 'high') reasons.push('owner-decision')
  if (req.project_review === 'joint' || req.sync_review === 'required') reasons.push('project-human-review')
  const matchingWindow = windowMatches(req, environment)
  if (WRITES.includes(activity)) {
    if (!matchingWindow) reasons.push('scoped-grant-needed')
    reasons.push('verify-scoped-grant-at-execution')
    if (req.outcome_state === 'unknown') reasons.push('reconcile-before-retry')
  }
  let provider: string | null = null
  if (activity === 'assess' || req.external_unknown) {
    if (req.skills_verified && skills.includes('damn')) provider = 'damn'
    else reasons.push('assessment-provider-unavailable')
  }
  const [mode, roles] = team(req, sources, manual)
  const capacity = Math.min(cfg.max_seats, host)
  if (roles.length > capacity) reasons.push(mode === 'manual' ? 'manual-seats-unavailable' : 'insufficient-seat-capacity')
  const seats = roles.slice(0, capacity).map(role => selectModel(req, models, role, cfg.max_latency_ms))
  if (seats.some(seat => seat.selection === 'unavailable')) reasons.push('model-profile-unavailable')
  const cohort = Number(BigInt(`0x${fingerprint([req.project, req.module, req.candidate]).slice(0, 16)}`) % 100n)
  const waivable = req.sync_review === 'waivable'
  const eligible = waivable && req.pilot_eligible === true && req.experiment === 'pilot' && environment === 'test' &&
    req.risk === 'medium' && (req.phase === 'validate' || req.phase === 'operate') && !reasons.length && !req.freeze
  const trial = eligible && cohort < cfg.pilot_percent
  const attention = waivable ? (trial ? 'post-audit' : 'before-action') : 'follow-project'
  const humanReasons = ['owner-decision', 'project-human-review', 'exposure-decision-required', 'retirement-plan-required', 'scoped-grant-needed', 'frozen']
  return { engine: 'rsi-policy/1', environment, review: req.project_review, attention, mode, requested_roles: roles, seats,
    reported_window_matches: matchingWindow, provider, external_research: get(req, 'external_unknown', false), reasons,
    cohort, eligible, trial, human_required: attention === 'before-action' || reasons.some(reason => humanReasons.includes(reason)), execution_authorized: false }
}
