import { createHash } from 'node:crypto'
import { closeSync, openSync, readSync, realpathSync, statSync } from 'node:fs'
import { extname } from 'node:path'

export class Float {
  value: number
  constructor(value: number) { this.value = value }
}
export type Value = null | boolean | string | number | bigint | Float | Value[] | Fields
export type Fields = { [key: string]: Value }
export const sha = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex')

export function parse(text: string): Value {
  return JSON.parse(text, (_key, value: unknown, context?: { source: string }) => {
    if (typeof value !== 'number') return value
    if (!context) throw Error('Node.js 24 or later is required for lossless JSON parsing')
    if (/[.eE]/.test(context.source)) return new Float(value)
    return Number.isSafeInteger(value) ? value : BigInt(context.source)
  }) as Value
}

export function readJson(path: string): Value {
  const file = path === '-' ? null : realpathSync(path)
  if (file && (extname(file) !== '.json' || !statSync(file).isFile())) throw Error('input must be a regular JSON file')
  const fd = file ? openSync(file, 'r') : 0
  const bytes = Buffer.alloc(262145)
  let length = 0
  try {
    while (length < bytes.length) {
      const count = readSync(fd, bytes, length, bytes.length - length, null)
      if (!count) break
      length += count
    }
  } finally {
    if (file) closeSync(fd)
  }
  if (length > 262144) throw Error('input exceeds 256 KiB')
  return parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length)))
}

export function compareText(left: string, right: string): number {
  const a = Array.from(left, c => c.codePointAt(0)!)
  const b = Array.from(right, c => c.codePointAt(0)!)
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i] !== b[i]) return a[i] - b[i]
  }
  return a.length - b.length
}

function floatText(n: number): string {
  if (!Number.isFinite(n)) throw Error('non-finite JSON number')
  if (Object.is(n, -0)) return '-0.0'
  if (n !== 0) {
    const [digits, exponent] = n.toExponential().split('e')
    const power = Number(exponent)
    if (power < -4 || power >= 16) {
      return `${digits}e${power < 0 ? '-' : '+'}${String(Math.abs(power)).padStart(2, '0')}`
    }
  }
  return Number.isInteger(n) ? `${n}.0` : String(n)
}

export function canonical(value: Value, spaced = false): string {
  const comma = spaced ? ', ' : ','
  const colon = spaced ? ': ' : ':'
  if (value instanceof Float) return floatText(value.value)
  if (typeof value === 'bigint') return String(value)
  if (Array.isArray(value)) return `[${value.map(item => canonical(item, spaced)).join(comma)}]`
  if (isObject(value)) {
    return `{${Object.keys(value).sort(compareText).map(key => `${canonical(key)}${colon}${canonical(value[key], spaced)}`).join(comma)}}`
  }
  if (typeof value === 'string' && !value.isWellFormed()) throw Error('invalid Unicode scalar in JSON')
  if (typeof value === 'number' && !Number.isFinite(value)) throw Error('non-finite JSON number')
  return JSON.stringify(value)
}

export const fingerprint = (value: Value) => sha(canonical(value))
export const same = (left: Value, right: Value) => canonical(left) === canonical(right)
export const isObject = (value: Value): value is Fields => value !== null && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Float)

export function fields(value: Value, allowed: readonly string[], required: readonly string[] = []): Fields {
  if (!isObject(value) || required.some(key => !Object.hasOwn(value, key)) || Object.keys(value).some(key => !allowed.includes(key))) {
    throw Error(`expected object with required fields [${[...required].sort()}] and allowed fields [${[...allowed].sort()}]`)
  }
  return value
}
export function choice<T extends string>(value: Value | undefined, options: readonly T[]): T {
  if (typeof value !== 'string' || !options.includes(value as T)) throw Error(`expected one of ${options.join(', ')}`)
  return value as T
}
export function label(value: Value): string {
  if (typeof value !== 'string' || !/^[\p{L}\p{N}_][\p{L}\p{N}_.:/@+\-]{0,127}$/u.test(value) || /[\r\n]$/.test(value)) {
    throw Error('expected a short identifier')
  }
  return value
}
export function integer(value: Value, low: number, high: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || !(low <= value && value <= high)) throw Error(`expected integer in [${low}, ${high}]`)
  return value
}
export function flag(value: Value): boolean {
  if (typeof value !== 'boolean') throw Error('expected boolean')
  return value
}
export function identifiers(value: Value): string[] {
  if (!Array.isArray(value) || value.length > 64) throw Error('expected bounded identifier list')
  const ids = value.map(label)
  if (new Set(ids).size !== ids.length) throw Error('duplicate identifiers')
  return ids
}
export function get(data: Fields, key: string, fallback: Value): Value {
  return Object.hasOwn(data, key) ? data[key] : fallback
}
