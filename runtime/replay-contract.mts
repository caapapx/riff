export const REPLAY_SCHEMA = 'rsi-replay/v1'
export const STAGES = ['proposed', 'compared', 'pilot', 'concluded']
export const EXPERIMENT_OUTCOMES = ['adopt', 'reject', 'insufficient']

export type ReplayRun = {
  id: string
  input_digest: string
  policy_digest: string
  recorded: string
  input: { project: string; module: string; phase: string; candidate: string; activity: string }
  policy: { version: string }
  decision: { human_required: boolean; mode: string; environment: string; review: string; attention: string; reasons: string[]; seats: unknown[] }
  observations: { id: string; kind: string; status: string; refs: string[]; recorded: string; human_minutes?: number }[]
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
function textFields(value: unknown, keys: string[]) {
  return object(value) && keys.every(key => typeof value[key] === 'string')
}
function texts(value: unknown) {
  return Array.isArray(value) && value.every(x => typeof x === 'string')
}
function isRun(value: unknown): value is ReplayRun {
  if (!object(value) || !object(value.decision) || !Array.isArray(value.observations)) return false
  const d = value.decision
  return textFields(value, ['id', 'recorded', 'input_digest', 'policy_digest']) &&
    textFields(value.input, ['project', 'module', 'phase', 'candidate', 'activity']) && textFields(value.policy, ['version']) &&
    textFields(d, ['mode', 'environment', 'review', 'attention']) && typeof d.human_required === 'boolean' && texts(d.reasons) &&
    Array.isArray(d.seats) && value.observations.every(e => object(e) && textFields(e, ['id', 'kind', 'status', 'recorded']) && texts(e.refs) &&
      (e.human_minutes === undefined || (typeof e.human_minutes === 'number' && Number.isSafeInteger(e.human_minutes) && e.human_minutes >= 0)))
}

export type ExperimentEvent = { experiment: string; stage: string; revision: number; recorded: string; outcome?: string; refs: string[]; baseline: string; candidate: string }
function experimentEvents(value: unknown, ids: Set<string>): ExperimentEvent[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || !value.every(e => object(e) && textFields(e, ['experiment', 'stage', 'recorded', 'baseline', 'candidate']) &&
    typeof e.revision === 'number' && Number.isSafeInteger(e.revision) && e.revision > 0 && texts(e.refs) &&
    ids.has(String(e.baseline)) && ids.has(String(e.candidate)) &&
    STAGES.includes(String(e.stage)) &&
    (e.stage === 'concluded' ? EXPERIMENT_OUTCOMES.includes(String(e.outcome)) && typeof e.outcome === 'string' : e.outcome === undefined))) throw Error('Experiment history does not match the replay entry.')
  return value as ExperimentEvent[]
}

export type EvalVerdict = { id: string; run: string; status: 'MET' | 'HOLD'; environment: string; recorded: string;
  cases: { case: string; status: string; required: string; achieved: string | null; sufficient: boolean }[] }

function evaluationVerdicts(value: unknown, ids: Set<string>): EvalVerdict[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || !value.every(v => object(v) && v.schema === 'rsi-eval/v1' &&
    textFields(v, ['id', 'run', 'environment', 'recorded']) && ids.has(String(v.run)) &&
    (v.status === 'MET' || v.status === 'HOLD') && Array.isArray(v.cases) && v.cases.length > 0 &&
    v.cases.every(c => object(c) && textFields(c, ['case', 'status', 'required']) &&
      (c.achieved === null || typeof c.achieved === 'string') && typeof c.sufficient === 'boolean'))) throw Error('Verification verdict does not match the replay entry.')
  return value as EvalVerdict[]
}

export function readReplay(value: unknown) {
  if (!object(value) || value.schema !== REPLAY_SCHEMA || !Array.isArray(value.runs) || !value.runs.every(isRun)) {
    throw Error('File is not valid RSI replay format.')
  }
  const ids = new Set(value.runs.map(run => run.id))
  if (ids.size !== value.runs.length) throw Error('File is not valid RSI replay format.')
  return { runs: value.runs, experiments: experimentEvents(value.experiments, ids), verdicts: evaluationVerdicts(value.verdicts, ids) }
}
