import { existsSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { type Fields, type Value, canonical, choice, fields, fingerprint, flag, identifiers, integer, isObject, label, parse, same } from './wire.mts'
import { EXPERIMENT_OUTCOMES, REPLAY_SCHEMA, STAGES, readReplay } from './replay-contract.mts'

export { REPLAY_SCHEMA }
const transitions: Readonly<Record<string, readonly string[]>> = {
  '': ['proposed'], proposed: ['compared', 'concluded'], compared: ['pilot', 'concluded'], pilot: ['concluded'], concluded: [],
}
const STUCK = ['failed', 'unknown', 'partial', 'pending']
const now = () => new Date().toISOString().replace(/Z$/, '000+00:00')

function jsonObject(body: unknown): Fields {
  if (typeof body !== 'string') throw Error('invalid stored body')
  const data = parse(body)
  if (!isObject(data)) throw Error('stored body is not an object')
  return data
}

export function withDb<T>(path: string, write: boolean, operation: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(path, { readOnly: !write })
  try {
    db.exec('PRAGMA busy_timeout=10000; PRAGMA foreign_keys=ON')
    if (write) {
      db.exec(`CREATE TABLE IF NOT EXISTS decisions (id TEXT PRIMARY KEY, body TEXT NOT NULL, recorded TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS observations (run TEXT REFERENCES decisions(id), event TEXT NOT NULL, body TEXT NOT NULL, recorded TEXT NOT NULL, PRIMARY KEY(run,event))`)
    }
    db.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN')
    const result = operation(db)
    db.exec('COMMIT')
    return result
  } finally {
    db.close()
  }
}

export function record(path: string, run: Fields) {
  return withDb(path, true, db => {
    db.prepare('INSERT OR IGNORE INTO decisions VALUES (?,?,?)').run(label(run.id), canonical(run), now())
    return run
  })
}

export function observe(path: string, run: string, raw: Value): Fields {
  const required = ['id', 'kind', 'status', 'refs', 'actor']
  const optional = ['actual_seats', 'model', 'effort', 'human_minutes', 'latency_ms', 'cost_micros', 'missed_severe', 'phase', 'outcome', 'retrieval', 'index_state', 'source_verified']
  const event = fields(raw, [...required, ...optional], required)
  const id = label(event.id)
  choice(event.kind, ['assessment', 'seat', 'validation', 'execution', 'feedback', 'recovery'])
  choice(event.actor, ['host', 'maintainer', 'observer'])
  const status = choice(event.status, [...STUCK, 'completed', 'corrected'])
  if (!identifiers(event.refs).length && ['completed', 'corrected', 'failed'].includes(status)) throw Error('observed outcome requires an evidence reference')
  for (const key of ['actual_seats', 'human_minutes', 'latency_ms', 'cost_micros']) if (Object.hasOwn(event, key)) integer(event[key], 0, Number.MAX_SAFE_INTEGER)
  for (const key of ['missed_severe', 'source_verified']) if (Object.hasOwn(event, key)) flag(event[key])
  for (const key of ['retrieval', 'model', 'effort']) if (Object.hasOwn(event, key)) label(event[key])
  if (Object.hasOwn(event, 'phase')) choice(event.phase, ['frame', 'plan-sources', 'collect', 'challenge', 'judge'])
  if (Object.hasOwn(event, 'outcome')) choice(event.outcome, ['adopt', 'reject', 'insufficient', 'needs-owner'])
  if (Object.hasOwn(event, 'index_state')) choice(event.index_state, ['ready', 'missing', 'stale', 'unknown', 'unavailable'])
  return withDb(path, true, db => {
    if (!db.prepare('SELECT 1 FROM decisions WHERE id=?').get(run)) throw Error('unknown run')
    const prior = db.prepare('SELECT body FROM observations WHERE run=? AND event=?').get(run, id)
    if (prior && !same(jsonObject(prior.body), event)) throw Error('event id already has a different payload')
    if (!prior) db.prepare('INSERT INTO observations VALUES (?,?,?,?)').run(run, id, canonical(event, true), now())
    return { id: run, event: id, duplicate: Boolean(prior) }
  })
}

function runFor(db: DatabaseSync, id: Value): Fields {
  const row = db.prepare('SELECT body FROM decisions WHERE id=?').get(label(id))
  if (!row) throw Error('unknown paired run')
  return jsonObject(row.body)
}

export function saveVerdict(path: string, runId: string, build: (run: Fields) => Fields): Fields {
  const run = withDb(path, false, db => runFor(db, runId))
  const verdict = build(run)
  return withDb(path, true, db => {
    db.exec('CREATE TABLE IF NOT EXISTS eval_verdicts (id TEXT PRIMARY KEY, run TEXT NOT NULL REFERENCES decisions(id), body TEXT NOT NULL, recorded TEXT NOT NULL)')
    const id = fingerprint(verdict)
    db.prepare('INSERT OR IGNORE INTO eval_verdicts VALUES (?,?,?,?)').run(id, runId, canonical(verdict), now())
    return { id, ...verdict }
  })
}

function hasVerdicts(db: DatabaseSync) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='eval_verdicts'").get())
}

export function experiment(path: string, raw: Value, formal?: (run: Fields) => string): Fields {
  const required = ['experiment', 'event', 'expected_revision', 'stage', 'baseline', 'candidate', 'refs']
  const input = fields(raw, [...required, 'outcome'], required)
  const name = label(input.experiment)
  const event = label(input.event)
  const expected = integer(input.expected_revision, 0, 2 ** 31 - 1)
  const stage = choice(input.stage, STAGES)
  if (stage === 'concluded') choice(input.outcome, EXPERIMENT_OUTCOMES)
  else if (Object.hasOwn(input, 'outcome')) throw Error('outcome belongs to a concluded experiment')
  if (!identifiers(input.refs).length && stage !== 'proposed') throw Error('stage needs prior evidence references')

  return withDb(path, true, (db): Fields => {
    db.exec(`CREATE TABLE IF NOT EXISTS experiments (
      experiment TEXT NOT NULL, revision INTEGER NOT NULL, event TEXT NOT NULL,
      body TEXT NOT NULL, recorded TEXT NOT NULL, PRIMARY KEY(experiment,revision), UNIQUE(experiment,event))`)
    const prior = db.prepare('SELECT revision,body FROM experiments WHERE experiment=? AND event=?').get(name, event)
    if (prior) {
      if (!same(jsonObject(prior.body), input)) throw Error('experiment event conflicts with original')
      return { experiment: name, revision: Number(prior.revision), duplicate: true }
    }
    const latest = db.prepare('SELECT revision,body FROM experiments WHERE experiment=? ORDER BY revision DESC LIMIT 1').get(name)
    const old = latest ? jsonObject(latest.body) : {}
    if (expected !== (latest ? Number(latest.revision) : 0) || !transitions[String(old.stage ?? '')]?.includes(stage)) throw Error('stale revision or invalid experiment transition')
    if (latest && (old.baseline !== input.baseline || old.candidate !== input.candidate)) throw Error('cannot replace a frozen experiment pair')
    const base = runFor(db, input.baseline)
    const trial = runFor(db, input.candidate)
    if (base.input_digest !== trial.input_digest || base.bundle_sha256 !== trial.bundle_sha256) throw Error('pair needs identical input and engine build')
    if (!isObject(base.policy) || !isObject(trial.policy) || !isObject(trial.decision)) throw Error('invalid frozen run')
    const left = base.policy
    const right = trial.policy
    if (Object.keys(left).filter(key => key !== 'version' && !same(left[key], right[key])).length !== 1) throw Error('experiment requires one changed policy parameter')
    if (stage === 'pilot' && trial.decision.trial !== true) throw Error('candidate outside test pilot cohort')
    if (input.outcome === 'adopt') {
      if (old.stage !== 'pilot') throw Error('adoption requires a pilot')
      if (formal) {
        if (!hasVerdicts(db)) throw Error('adoption requires formal evaluation for both runs')
        for (const run of [base, trial]) {
          const last = db.prepare('SELECT body FROM eval_verdicts WHERE run=? ORDER BY rowid DESC LIMIT 1').get(label(run.id))
          const verdict = last && jsonObject(last.body)
          if (!verdict || verdict.status !== 'MET' || verdict.binding !== formal(run)) throw Error('adoption requires a current MET evaluation for both runs')
        }
      }
      for (const id of [input.baseline, input.candidate]) {
        const evidence = db.prepare('SELECT body FROM observations WHERE run=?').all(label(id)).map(row => jsonObject(row.body))
        if (!evidence.some(observation => observation.kind === 'validation' && observation.status === 'completed')) throw Error('both runs need validation observations')
        if (evidence.some(observation => observation.missed_severe || STUCK.includes(String(observation.status)))) throw Error('unresolved observations require adjudication in a new experiment')
      }
    }
    db.prepare('INSERT INTO experiments VALUES (?,?,?,?,?)').run(name, expected + 1, event, canonical(input, true), now())
    return { experiment: name, stage, revision: expected + 1, duplicate: false }
  })
}

export function replay(path: string): Fields {
  if (!existsSync(path)) return { schema: REPLAY_SCHEMA, runs: [] }
  return withDb(path, false, db => {
    const records = new Map<string, Fields & { observations: Fields[] }>()
    for (const row of db.prepare('SELECT id,body,recorded FROM decisions ORDER BY recorded,id').iterate()) {
      records.set(String(row.id), { ...jsonObject(row.body), recorded: String(row.recorded), observations: [] })
    }
    for (const row of db.prepare('SELECT run,body,recorded FROM observations ORDER BY recorded,rowid').iterate()) {
      const parent = records.get(String(row.run))
      if (!parent) throw Error('orphaned observation')
      parent.observations.push({ ...jsonObject(row.body), recorded: String(row.recorded) })
    }
    const hasExperiments = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='experiments'").get()
    const experiments = hasExperiments ? db.prepare('SELECT revision,body,recorded FROM experiments ORDER BY experiment,revision').all().map(row => ({
      ...jsonObject(row.body), revision: Number(row.revision), recorded: String(row.recorded),
    })) : []
    const value: Fields = { schema: REPLAY_SCHEMA, runs: [...records.values()], experiments }
    if (hasVerdicts(db)) {
      value.verdicts = db.prepare('SELECT id,body,recorded FROM eval_verdicts ORDER BY rowid').all().map(row => ({
        ...jsonObject(row.body), id: String(row.id), recorded: String(row.recorded),
      }))
    }
    readReplay(value)
    return value
  })
}

export { now }
