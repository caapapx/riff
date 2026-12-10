import { fileURLToPath } from 'node:url'

/**
 * riff mark: one pixel map and jazz-inspired syncopated phrases, shared by
 * the README SVG, the Watch Web brand canvas, and the Watch TUI strip.
 *
 * The four bars sit at a staggered melodic contour (mid, high, low, brass
 * accent) rather than a monotonic staircase. Motion runs as a 24-step
 * two-phrase syncopated loop mixing solo hits, two-bar comping chords, rests,
 * and a brass turnaround. Each bar's top pixel row (row 0) separates upward
 * under inertia when the body drops, then settles back down.
 */

export const RIFF_COLORS = {
  ink: '#0B0C0E',
  ivory: '#F4F3EE',
  brass: '#E5A93C',
} as const

export const RIFF_GRID = 28
export const RIFF_STEPS = 24
export const RIFF_STEP_MS = 140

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

/** Staggered jazz contour: mid (20), high (16), low bass (22), brass peak (15). */
const BAR_BOTTOMS = [20, 16, 22, 15] as const

export const RIFF_BARS: readonly RiffBar[] = BAR_BOTTOMS.map((bottom, i) => ({
  x: 3 + i * 6,
  bottom,
  accent: i === 3,
}))

/**
 * Three 12-step jazz phrases (bar x 12 steps).
 * Watch Web improvises by rotating/shuffling across these phrases each measure;
 * the README SVG chains Phrase 0 + Phrase 1 into a 24-step loop.
 */
export const RIFF_PHRASES: ReadonlyArray<ReadonlyArray<readonly number[]>> = [
  // Phrase 0: Syncopated bass pickup -> ghost -> high/brass dyad -> offbeat -> brass solo
  [
    [0, 0, 1, 0, 0, 0, 0, 0, 2, 1, 0, 0],
    [0, 0, 0, 0, 2, 1, 0, 0, 0, 0, 0, 0],
    [2, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    [0, 0, 0, 0, 2, 1, 0, 0, 0, 0, 3, 2],
  ],
  // Phrase 1: Breath rest -> reverse run (high -> bass) -> low dyad -> brass chord hit
  [
    [0, 0, 0, 0, 0, 0, 2, 1, 0, 0, 0, 0],
    [0, 0, 2, 1, 0, 0, 0, 0, 2, 1, 0, 0],
    [0, 0, 0, 0, 2, 1, 1, 0, 0, 0, 0, 0],
    [1, 0, 0, 0, 0, 0, 0, 0, 3, 2, 1, 0],
  ],
  // Phrase 2: Call-and-response comping (0+3 chord -> 1+2 answer -> staggered roll)
  [
    [2, 1, 0, 0, 0, 0, 0, 0, 2, 1, 0, 0],
    [0, 0, 0, 0, 2, 1, 0, 0, 0, 0, 2, 1],
    [0, 0, 0, 0, 2, 1, 0, 0, 1, 0, 0, 0],
    [2, 1, 0, 0, 0, 0, 3, 2, 1, 0, 0, 0],
  ],
]

/** Default 24-step two-phrase loop used by the README SVG and TUI strip. */
export const RIFF_BEAT: ReadonlyArray<readonly number[]> = RIFF_BARS.map((_, b) => [
  ...RIFF_PHRASES[0][b],
  ...RIFF_PHRASES[1][b],
])

/**
 * Derive top-row inertia separation (extra cells above the body) from any
 * cyclic lift track. The cap rises with the body, holds for 1 step when the
 * body starts falling, then drops 1 cell per step until it rejoins the body.
 */
export function computeCapGapTrack(beat: readonly number[]): number[] {
  const n = beat.length
  const cap = new Array<number>(n).fill(0)
  let prevCap = 0
  let held = false
  // Run two full cycles so wrap-around inertia at step 0 is seamless.
  for (let pass = 0; pass < 2; pass++) {
    for (let s = 0; s < n; s++) {
      const body = Math.max(0, beat[s] ?? 0)
      if (body >= prevCap) {
        prevCap = body
        held = body > 0
      } else if (held) {
        held = false
      } else {
        prevCap = Math.max(body, prevCap - 1)
      }
      cap[s] = prevCap - body
    }
  }
  return cap
}

export const RIFF_CAP_GAP: ReadonlyArray<readonly number[]> = RIFF_BEAT.map(computeCapGapTrack)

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
    capGap: RIFF_CAP_GAP,
    phrases: RIFF_PHRASES,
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
    css.push(`.b,.t{animation:${loop} step-end infinite}`)
    RIFF_BEAT.forEach((beat, b) => {
      const capGap = RIFF_CAP_GAP[b]
      css.push(keyframes(`b${b}`, beat.map(l => `transform:translateY(${-Math.max(0, l) * cell}px)`)))
      css.push(keyframes(`t${b}`, capGap.map(g => `transform:translateY(${-Math.max(0, g) * cell}px)`)))
      css.push(`.b${b}{animation-name:b${b}}.t${b}{animation-name:t${b}}`)
    })
    css.push('@media (prefers-reduced-motion:reduce){.b,.t{animation:none}}')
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

  const style = css.length ? `<style>${css.join('')}</style>` : ''

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" role="img" aria-label="riff">`,
    style,
    `<rect width="${size}" height="${size}" rx="${cell * 5}" fill="${RIFF_COLORS.ink}"/>`,
    groups,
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
