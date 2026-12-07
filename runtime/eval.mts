import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { type Fields, type Value, choice, fields, fingerprint, identifiers, isObject, label, parse, readJson, sha } from './wire.mts'

const LEVELS = ['L0_static', 'L1_unit_contract', 'L2_plan_or_preview', 'L3_executed', 'L4_observable', 'L5_pass_k']
const EFFECTS = ['none', 'probe_only', 'isolated_write']
const PROBE = '.agents/skills/eval-ultra/scripts/eval-ultra'

function projectPath(root: string, input: Value): string {
  if (typeof input !== 'string' || !input || isAbsolute(input) || input.startsWith('-')) throw Error('expected a project-relative file')
  const path = realpathSync(resolve(root, input))
  const rel = relative(root, path)
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel) || !statSync(path).isFile()) throw Error('expected a file within the project')
  return path
}

export function gateConfig(root: string) {
  const file = '.rsi/eval.json'
  if (!existsSync(resolve(root, file))) return null
  const keys = ['contracts', 'environments', 'required_claim', 'allowed_effects']
  const config = fields(readJson(projectPath(root, file)), keys, keys)
  if (!isObject(config.contracts) || !isObject(config.environments)) throw Error('invalid project evaluation bindings')
  const level = LEVELS.indexOf(choice(config.required_claim, LEVELS))
  const effects = identifiers(config.allowed_effects).map(value => choice(value, EFFECTS))
  if (!effects.length) throw Error('project evaluation requires at least one allowed effect')
  return { config, level, effects, contracts: config.contracts, environments: config.environments }
}

type Config = NonNullable<ReturnType<typeof gateConfig>>
export function binding(root: string, gate: Config, run: Fields) {
  if (!isObject(run.input) || !isObject(run.decision) || !isObject(run.policy)) throw Error('invalid frozen run')
  const subject = label(run.input.candidate)
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(subject)) throw Error('formal evaluation needs a frozen commit or artifact digest')
  const id = label(run.input.contract)
  const environment = gate.environments[String(run.decision.environment)]
  const variants = gate.contracts[id]
  const version = label(run.policy.version)
  const contract = isObject(variants) ? variants[version] : variants
  if (typeof contract !== 'string' || typeof environment !== 'string' || !environment) throw Error('evaluation contract or environment is not bound by the project')
  const runId = label(run.id)
  const contractFile = projectPath(root, contract)
  const contractHash = sha(readFileSync(contractFile))
  return { runId, subject, environment, contract, contractHash,
    expected: fingerprint({ config: gate.config, contractHash, subject, environment, run: runId }) }
}

function gateReport(root: string, b: ReturnType<typeof binding>, receipts: string[]) {
  const command = projectPath(root, PROBE)
  const tool = spawnSync(process.env.RSI_VERIFIER_PYTHON || (process.platform === 'win32' ? 'python' : 'python3'),
    ['-B', command, 'gate', '--root', root, '--contract', b.contract, ...receipts, '--json'],
    { cwd: root, encoding: 'utf8', timeout: 15000, maxBuffer: 2 * 1024 * 1024 })
  if (tool.error || (tool.status !== 0 && tool.status !== 1)) throw Error('Eval-Ultra did not produce a gate result')
  const result = parse(tool.stdout)
  if (!isObject(result) || result.schema !== 'eval-ultra-gate/v1' || result.subject !== b.subject ||
      typeof result.policy_sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(result.policy_sha256) ||
      !Array.isArray(result.cases) || !result.cases.length || result.status !== (tool.status === 0 ? 'MET' : 'HOLD')) {
    throw Error('evaluation subject, schema, or exit code does not match')
  }
  for (const row of result.cases) {
    if (!isObject(row) || !isObject(row.scope) || row.scope.env !== b.environment || row.scope.rsi_run !== b.runId) {
      throw Error('evaluation cases must bind the environment and exact frozen RSI run')
    }
  }
  return { result, cases: result.cases, met: tool.status === 0, digest: sha(tool.stdout) }
}

export function currentBinding(root: string, gate: Config, run: Fields): string {
  const b = binding(root, gate, run)
  const { result } = gateReport(root, b, [])
  return fingerprint([b.expected, result.policy_sha256])
}

export function evaluate(root: string, gate: Config, run: Fields, input: Value): Fields {
  const request = fields(input, ['receipts'], ['receipts'])
  if (!Array.isArray(request.receipts) || !request.receipts.length || request.receipts.length > 64) throw Error('evaluation requires 1–64 receipts')
  const b = binding(root, gate, run)
  const receipts = request.receipts.flatMap(receipt => ['--receipt', relative(root, projectPath(root, receipt))])
  const report = gateReport(root, b, receipts)
  const cases = report.cases.map(row => {
    if (!isObject(row) || !isObject(row.scope) || row.scope.env !== b.environment || !Array.isArray(row.evidence)) throw Error('evaluation case has the wrong environment or evidence shape')
    const seen = row.evidence.filter(isObject).filter(attempt => attempt.shadow === false)
    const sufficient = row.status === 'MET' && seen.some(attempt => attempt.status === 'MET' &&
      gate.effects.includes(String(attempt.side_effect)) && LEVELS.indexOf(String(attempt.achieved)) >= gate.level)
    return { case: label(row.case), status: String(row.status), achieved: typeof row.achieved === 'string' ? row.achieved : null,
      required: String(row.required), sufficient }
  })
  return { schema: 'rsi-eval/v1', run: label(run.id), subject: b.subject, contract: b.contract, contract_sha256: b.contractHash,
    binding: fingerprint([b.expected, report.result.policy_sha256]), environment: b.environment,
    policy_sha256: report.result.policy_sha256, report_sha256: report.digest,
    status: report.met && cases.every(row => row.sufficient) ? 'MET' : 'HOLD', cases, execution_authorized: false }
}
