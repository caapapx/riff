import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type Fields, canonical, isObject, parse } from './wire.mts'

export function probePi(executable = 'pi'): Fields {
  const cwd = mkdtempSync(join(tmpdir(), 'rsi-pi-'))
  try {
    const env: NodeJS.ProcessEnv = { PI_CODING_AGENT_DIR: cwd, PI_OFFLINE: '1', PI_TELEMETRY: '0' }
    for (const name of ['PATH', 'SystemRoot', 'COMSPEC', 'PATHEXT', 'TEMP', 'TMP']) {
      if (process.env[name]) env[name] = process.env[name]
    }
    const id = randomUUID()
    const child = spawnSync(executable, ['--mode', 'rpc', '--no-session', '--offline', '--no-approve', '--no-tools',
      '--no-extensions', '--no-skills', '--no-prompt-templates', '--no-themes', '--no-context-files'], {
      cwd, env, input: `${JSON.stringify({ id, type: 'get_state' })}\n`, encoding: 'utf8', timeout: 8000, maxBuffer: 256 * 1024,
    })
    if (child.error || child.status !== 0) throw Error(`Pi RPC unavailable (${child.error?.name ?? child.status ?? 'unknown'})`)
    const responses = child.stdout.split('\n').filter(line => line.trim().length).map(line => parse(line))
      .filter(isObject).filter(item => item.type === 'response' && item.id === id && item.command === 'get_state')
    if (responses.length !== 1 || responses[0].success !== true || !isObject(responses[0].data)) throw Error('Pi did not return a unique successful get_state response')
    const data = responses[0].data
    const model = data.model
    const selected = (value: unknown) => typeof value === 'string' && value !== 'unknown' ? value : null
    return { schema: 'rsi-host-state/v1', host: 'pi', evidence: `pi/get_state/${id}`,
      observed: { session_id: typeof data.sessionId === 'string' ? data.sessionId : null,
        model: isObject(model) ? selected(model.id) : null,
        provider: isObject(model) ? selected(model.provider) : null,
        effort: selected(data.thinkingLevel),
        streaming: typeof data.isStreaming === 'boolean' ? data.isStreaming : null,
        message_count: Number.isSafeInteger(data.messageCount) && typeof data.messageCount === 'number' ? data.messageCount : null },
      inference_invoked: false, execution_authorized: false }
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}

if (import.meta.main) {
  try {
    process.stdout.write(`${canonical({ ok: true, ...probePi(process.argv[2]) })}\n`)
  } catch (error) {
    process.stdout.write(`${canonical({ ok: false, error: error instanceof Error ? error.message : String(error) })}\n`)
    process.exitCode = 2
  }
}
