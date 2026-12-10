import { fileURLToPath } from 'node:url'

/**
 * riff mark: one pixel map and one swing beat, shared by the README SVG,
 * the Watch Web brand canvas and the Watch TUI strip.
 *
 * The beat runs on a 12-step triplet grid (two swung beats). Hits land on
 * steps 0, 4, 6 and 10, so gaps alternate long-short like swung eighths.
 * A lift > 0 raises a bar by that many pixels; -1 drops its top row for one
 * step (the landing squash). Bar 3 is the brass accent and throws a spark.
 */

export const RIFF_COLORS = {
  ink: '#0B0C0E',
  ivory: '#F4F3EE',
  brass: '#E5A93C',
} as const

export const RIFF_GRID = 28
export const RIFF_STEPS = 12
export const RIFF_STEP_MS = 150

/** Rows top to bottom as inclusive [start, end] columns: the ratchet notch. */
export const RIFF_BAR_SHAPE: ReadonlyArray<readonly [number, number]> = [
  [1, 3],
  [1, 3],
  [1, 3],
  [1, 3],
  [0, 3],
  [0, 3],
  [0, 2],
  [0, 2],
  [0, 2],
  [0, 2],
]

export type RiffBar = { x: number; bottom: number; accent: boolean }

export const RIFF_BARS: readonly RiffBar[] = [0, 1, 2, 3].map(i => ({
  x: 3 + i * 6,
  bottom: 21 - i * 2,
  accent: i === 3,
}))

export const RIFF_BEAT: ReadonlyArray<readonly number[]> = [
  [2, 1, 0, -1, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 2, 1, 0, -1, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 2, 1, 0, -1, 0, 0],
  [1, 0, -1, 0, 0, 0, 0, 0, 0, 0, 3, 2],
]

/** Spark over the brass bar: step, cells above its resting top row, opacity. */
export const RIFF_SPARK: ReadonlyArray<{ step: number; dy: number; alpha: number }> = [
  { step: 10, dy: 4, alpha: 1 },
  { step: 11, dy: 5, alpha: 0.6 },
  { step: 0, dy: 5, alpha: 0.25 },
]

/** Spark column and resting row: one cell into the brass bar's upper part. */
export function riffSparkOrigin(): { x: number; y: number } {
  const brass = RIFF_BARS[3]
  return { x: brass.x + 1, y: brass.bottom - RIFF_BAR_SHAPE.length + 1 }
}

export type RiffPixel = { x: number; y: number; bar: number; row: number }

export function riffPixels(): RiffPixel[] {
  const out: RiffPixel[] = []
  RIFF_BARS.forEach((bar, b) => {
    const top = bar.bottom - RIFF_BAR_SHAPE.length + 1
    RIFF_BAR_SHAPE.forEach(([c0, c1], row) => {
      for (let c = c0; c <= c1; c++) out.push({ x: bar.x + c, y: top + row, bar: b, row })
    })
  })
  return out
}

export function riffStep(step: number): number {
  return ((Math.floor(step) % RIFF_STEPS) + RIFF_STEPS) % RIFF_STEPS
}

export function riffLift(bar: number, step: number): number {
  return RIFF_BEAT[bar]?.[riffStep(step)] ?? 0
}

/** Compact data for the browser client, which cannot import modules. */
export function riffMarkClientData(): Record<string, unknown> {
  return {
    grid: RIFF_GRID,
    steps: RIFF_STEPS,
    stepMs: RIFF_STEP_MS,
    colors: RIFF_COLORS,
    shape: RIFF_BAR_SHAPE,
    bars: RIFF_BARS,
    beat: RIFF_BEAT,
    spark: RIFF_SPARK,
    sparkOrigin: riffSparkOrigin(),
  }
}

function pct(step: number): string {
  return `${+((step / RIFF_STEPS) * 100).toFixed(3)}%`
}

/** Hold-frame keyframes: each step keeps its value until the next one. */
function keyframes(name: string, values: readonly string[]): string {
  const frames = values.map((v, s) => `${pct(s)}{${v}}`).join('')
  return `@keyframes ${name}{${frames}100%{${values[0]}}}`
}

export type RiffSvgOptions = { animated?: boolean; cell?: number }

export function buildRiffMarkSvg(opts: RiffSvgOptions = {}): string {
  const animated = opts.animated ?? true
  const cell = opts.cell ?? 8
  const size = RIFF_GRID * cell
  const dot = cell - 1
  const loop = `${(RIFF_STEPS * RIFF_STEP_MS) / 1000}s`
  const pixels = riffPixels()

  const css: string[] = []
  if (animated) {
    css.push(`.b,.t,.s{animation:${loop} step-end infinite}`)
    RIFF_BEAT.forEach((beat, b) => {
      css.push(keyframes(`b${b}`, beat.map(l => `transform:translateY(${-Math.max(0, l) * cell}px)`)))
      css.push(keyframes(`t${b}`, beat.map(l => `opacity:${l < 0 ? 0 : 1}`)))
      css.push(`.b${b}{animation-name:b${b}}.t${b}{animation-name:t${b}}`)
    })
    const spark = Array.from({ length: RIFF_STEPS }, (_, s) => {
      const hit = RIFF_SPARK.find(k => k.step === s)
      return hit ? `opacity:${hit.alpha};transform:translateY(${-hit.dy * cell}px)` : 'opacity:0;transform:translateY(0px)'
    })
    css.push(keyframes('sp', spark), '.s{animation-name:sp}')
    css.push('@media (prefers-reduced-motion:reduce){.b,.t,.s{animation:none}.s{opacity:0}}')
  }

  const rect = (p: { x: number; y: number }, fill: string) =>
    `<rect x="${p.x * cell}" y="${p.y * cell}" width="${dot}" height="${dot}" rx="1" fill="${fill}"/>`

  const groups = RIFF_BARS.map((bar, b) => {
    const fill = bar.accent ? RIFF_COLORS.brass : RIFF_COLORS.ivory
    const own = pixels.filter(p => p.bar === b)
    const top = own.filter(p => p.row === 0).map(p => rect(p, fill)).join('')
    const rest = own.filter(p => p.row > 0).map(p => rect(p, fill)).join('')
    return `<g class="b b${b}"><g class="t t${b}">${top}</g>${rest}</g>`
  }).join('')

  const sparkPixel = riffSparkOrigin()
  const spark = animated ? `<g class="s" opacity="0">${rect(sparkPixel, RIFF_COLORS.brass)}</g>` : ''
  const style = css.length ? `<style>${css.join('')}</style>` : ''

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" role="img" aria-label="riff">`,
    style,
    `<rect width="${size}" height="${size}" rx="${cell * 5}" fill="${RIFF_COLORS.ink}"/>`,
    groups,
    spark,
    '</svg>',
    '',
  ].join('\n')
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const mode = process.argv[2] ?? 'svg'
  if (mode === 'svg' || mode === 'svg-static') {
    process.stdout.write(buildRiffMarkSvg({ animated: mode === 'svg' }))
  } else {
    process.stderr.write('usage: node runtime/riff-mark.mts [svg|svg-static]\n')
    process.exit(2)
  }
}
