import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { REPLAY_SCHEMA, experiment, now, observe, record, replay, saveVerdict } from './ledger.mts'
import { currentBinding, evaluate, gateConfig } from './eval.mts'
import { decide, policy } from './policy.mts'
import { weigh } from './weigh.mts'
import { type Fields, type Value, canonical, fingerprint, label, readJson, same, sha } from './wire.mts'

const PACKAGE = dirname(dirname(fileURLToPath(import.meta.url)))
const readGit = (root: string, ...args: string[]) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trimEnd()

function release() {
  const names: string[] = JSON.parse(readFileSync(join(PACKAGE, 'integration/release-files.json'), 'utf8'))
  const files = Object.fromEntries(names.map(name => [name, sha(readFileSync(join(PACKAGE, name)))]))
  return { package: 'rsi', receipt_schema: REPLAY_SCHEMA, bundle_sha256: fingerprint(files), files }
}

function freeze(input: Value, raw: Value, attempt: string, bundle: string) {
  const cfg = policy(raw)
  const value = { attempt: label(attempt), bundle_sha256: bundle,
    input_digest: fingerprint(input), policy_digest: fingerprint(cfg), input, policy: cfg, decision: decide(input, cfg) }
  return { id: fingerprint(value), ...value }
}

const options = {
  root: { type: 'string' }, input: { type: 'string' }, policy: { type: 'string' }, 'candidate-policy': { type: 'string' },
  record: { type: 'boolean' }, attempt: { type: 'string' }, run: { type: 'string' }, help: { type: 'boolean', short: 'h' },
} as const
const accepted: Readonly<Record<string, string[]>> = {
  version: [], decide: ['input', 'policy', 'record', 'attempt'], compare: ['input', 'policy', 'candidate-policy'],
  observe: ['input', 'run'], experiment: ['input'], eval: ['input', 'run'], weigh: ['input', 'policy'], export: [],
}
const usage = 'Usage: node runtime/session.mts [--root REPO] session {version,decide,compare,observe,experiment,eval,weigh,export} [options]'
function requireOption(value: string | undefined, name: string) {
  if (value === undefined) throw Error(`--${name} is required`)
  return value
}

function run(argv: string[]): Fields | undefined {
  if (Number(process.versions.node.split('.')[0]) < 24) throw Error('RSI TypeScript runtime requires Node.js 24 or later')
  const { values, positionals } = parseArgs({ options, args: argv, allowPositionals: true })
  if (values.help) {
    process.stdout.write(`${usage}\n`)
    return
  }
  const [, command] = positionals
  if (positionals[0] !== 'session' || positionals.length !== 2 || !Object.hasOwn(accepted, command)) throw Error(usage)
  for (const key of Object.keys(values)) if (key !== 'root' && !accepted[command].includes(key)) throw Error(`--${key} is not available for session ${command}`)
  const pin = release()
  if (command === 'version') return { schema: REPLAY_SCHEMA, bundle_sha256: pin.bundle_sha256 }
  const root = realpathSync(readGit(values.root ?? '.', 'rev-parse', '--show-toplevel'))
  const lockPath = join(root, '.rsi/lock.json')
  if (existsSync(lockPath) && !same(readJson(lockPath), pin)) throw Error('RSI release does not match project lock')
  const database = () => join(readGit(root, 'rev-parse', '--path-format=absolute', '--git-common-dir'), 'rsi-observations.sqlite3')
  if (command === 'export') return replay(database())
  if (command === 'observe') return observe(database(), requireOption(values.run, 'run'), readJson(requireOption(values.input, 'input')))
  if (command === 'experiment' || command === 'eval') {
    const gate = gateConfig(root)
    const input = readJson(requireOption(values.input, 'input'))
    if (command === 'experiment') return experiment(database(), input, gate ? run => currentBinding(root, gate, run) : undefined)
    if (!gate) throw Error('project has no formal .rsi/eval.json contract')
    return saveVerdict(database(), requireOption(values.run, 'run'), run => evaluate(root, gate, run, input))
  }

  const input = readJson(requireOption(values.input, 'input'))
  const projectPolicy = join(root, '.rsi/project.json')
  const policyPath = values.policy || (existsSync(projectPolicy) ? projectPolicy : undefined)
  const config = policyPath ? readJson(policyPath) : {}
  if (command === 'weigh') return weigh(input, config)
  const baseline = freeze(input, config, values.attempt ?? 'initial', pin.bundle_sha256)
  if (command === 'decide') return values.record ? record(database(), baseline) : baseline
  const candidate = freeze(input, readJson(requireOption(values['candidate-policy'], 'candidate-policy')), 'initial', pin.bundle_sha256)
  const time = now()
  const runs = [...new Map([baseline, candidate].map(item => [item.id, item])).values()]
    .map(item => ({ ...item, recorded: time, observations: [] }))
  const changed = Object.keys(baseline.decision).filter(key => !same(baseline.decision[key], candidate.decision[key]))
  return { schema: REPLAY_SCHEMA, baseline, candidate, runs, changed }
}

try {
  const result = run(process.argv.slice(2))
  if (result) process.stdout.write(`${canonical({ ok: true, ...result })}\n`)
} catch (error) {
  process.stdout.write(`${canonical({ ok: false, error: error instanceof Error ? error.message : String(error) })}\n`)
  process.exitCode = 2
}
