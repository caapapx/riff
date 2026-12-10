import { fileURLToPath } from 'node:url'
import { RIFF_BARS, RIFF_BAR_SHAPE, RIFF_BEAT, RIFF_COLORS, RIFF_STEPS } from './riff-mark.mts'

/**
 * Generates assets/architecture.svg: a pixel-art, step-animated architecture
 * diagram of riff's outer loop, hooks, and out-of-band observability.
 *
 * Pure CSS @keyframes SVG (no JavaScript, works directly in GitHub README
 * <img> tags and honors prefers-reduced-motion).
 */

const W = 960
const H = 540

const PALETTE = {
  bg: RIFF_COLORS.ink,
  gridDot: '#181B22',
  panelBg: '#111318',
  panelBgAccent: '#16140F',
  border: '#2A2E38',
  borderAccent: '#6E5524',
  ivory: RIFF_COLORS.ivory,
  brass: RIFF_COLORS.brass,
  muted: '#8E94A4',
  dim: '#585E6E',
  cyan: '#5CE1E6',
  green: '#6BE29B',
  red: '#E86C6C',
  wire: '#343946',
  wireBrass: '#6E5524',
  wireCyan: '#23555A',
} as const

function esc(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

/** 5x5 pixel glyph helper, rendered as crisp 2px or 3px squares. */
function pixelIcon(x: number, y: number, rows: readonly string[], color: string, px = 2): string {
  const rects: string[] = []
  rows.forEach((row, r) => {
    for (let c = 0; c < row.length; c++) {
      if (row[c] === '#') {
        rects.push(`<rect x="${x + c * px}" y="${y + r * px}" width="${px}" height="${px}" fill="${color}"/>`)
      }
    }
  })
  return rects.join('')
}

const ICONS = {
  motif: ['..#..', '.###.', '#.#.#', '..#..', '.###.'],
  dials: ['#...#', '###.#', '#...#', '#.###', '#...#'],
  auto: ['.##..', '#..#.', '#..#.', '.##.#', '....#'],
  lock: ['.###.', '#...#', '#####', '##.##', '#####'],
  ratchet: ['..#..', '.###.', '#####', '.#.#.', '#...#'],
  memory: ['#####', '#...#', '#####', '#...#', '#####'],
  inbox: ['#...#', '#...#', '#.#.#', '#####', '.###.'],
  hook: ['..##.', '...#.', '..#..', '#.#..', '.#...'],
  watch: ['.###.', '#.#.#', '#.###', '#.#.#', '.###.'],
} as const

type CardSpec = {
  id: string
  x: number
  y: number
  w: number
  h: number
  tag: string
  title: string
  lines: readonly string[]
  icon: readonly string[]
  accent?: 'ivory' | 'brass' | 'cyan' | 'green'
  ledClass?: string
  extra?: string
}

function renderCard(c: CardSpec): string {
  const accentColor =
    c.accent === 'brass'
      ? PALETTE.brass
      : c.accent === 'cyan'
        ? PALETTE.cyan
        : c.accent === 'green'
          ? PALETTE.green
          : PALETTE.ivory
  const border = c.accent === 'brass' ? PALETTE.borderAccent : c.accent === 'cyan' ? PALETTE.wireCyan : PALETTE.border
  const bg = c.accent === 'brass' ? PALETTE.panelBgAccent : PALETTE.panelBg

  const corners = [
    [c.x - 1, c.y - 1],
    [c.x + c.w - 2, c.y - 1],
    [c.x - 1, c.y + c.h - 2],
    [c.x + c.w - 2, c.y + c.h - 2],
  ]
    .map(([cx, cy]) => `<rect x="${cx}" y="${cy}" width="3" height="3" fill="${accentColor}" opacity="0.85"/>`)
    .join('')

  const led = c.ledClass
    ? `<rect class="led ${c.ledClass}" x="${c.x + c.w - 14}" y="${c.y + 10}" width="5" height="5" fill="${accentColor}"/>`
    : `<rect x="${c.x + c.w - 14}" y="${c.y + 10}" width="5" height="5" fill="${accentColor}" opacity="0.45"/>`

  const textLines = c.lines
    .map(
      (line, i) =>
        `<text x="${c.x + 12}" y="${c.y + 44 + i * 15}" class="mono sub">${esc(line)}</text>`,
    )
    .join('')

  return [
    `<g id="card-${c.id}">`,
    `<rect x="${c.x}" y="${c.y}" width="${c.w}" height="${c.h}" fill="${bg}" stroke="${border}" stroke-width="1"/>`,
    corners,
    pixelIcon(c.x + 12, c.y + 10, c.icon, accentColor, 2),
    `<text x="${c.x + 28}" y="${c.y + 16}" class="mono tag" fill="${accentColor}">${esc(c.tag)}</text>`,
    `<text x="${c.x + 12}" y="${c.y + 30}" class="mono title">${esc(c.title)}</text>`,
    led,
    textLines,
    c.extra ?? '',
    `</g>`,
  ].join('')
}

/** Mini 4-bar riff mark in the top-left header, pulsing to the same swing beat. */
function renderMiniMark(ox: number, oy: number): string {
  const cell = 1.6
  const bars = RIFF_BARS.map((bar, b) => {
    const fill = bar.accent ? PALETTE.brass : PALETTE.ivory
    const top = bar.bottom - RIFF_BAR_SHAPE.length + 1
    const rects: string[] = []
    RIFF_BAR_SHAPE.forEach(([c0, c1], row) => {
      for (let c = c0; c <= c1; c++) {
        const px = +(ox + (bar.x + c) * cell).toFixed(1)
        const py = +(oy + (top + row) * cell).toFixed(1)
        rects.push(`<rect x="${px}" y="${py}" width="1.3" height="1.3" fill="${fill}"/>`)
      }
    })
    return `<g class="mb mb${b}">${rects.join('')}</g>`
  }).join('')
  return `<g aria-hidden="true">${bars}</g>`
}

/** 6 tiny pixel dial sliders inside the INTAKE & DIALS card. */
function renderMiniDials(x: number, y: number): string {
  const levels = [0.65, 0.45, 0.5, 0.8, 0.6, 0.7]
  return levels
    .map((lv, i) => {
      const dx = x + i * 26
      const fillW = Math.round(18 * lv)
      const color = i === 1 || i === 2 ? PALETTE.brass : PALETTE.ivory
      return [
        `<rect x="${dx}" y="${y}" width="18" height="4" fill="#1F232C"/>`,
        `<rect x="${dx}" y="${y}" width="${fillW}" height="4" fill="${color}" opacity="0.85"/>`,
        `<rect x="${dx + fillW - 1}" y="${y - 1}" width="2" height="6" fill="${PALETTE.ivory}"/>`,
      ].join('')
    })
    .join('')
}

/** Orthogonal polyline wire with a small pixel arrowhead at the end. */
function wire(
  pts: ReadonlyArray<readonly [number, number]>,
  color: string,
  dashed = false,
  arrowDir?: 'right' | 'left' | 'up' | 'down',
): string {
  const d = pts.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x},${y}`).join(' ')
  const dashAttr = dashed ? ' stroke-dasharray="3 3"' : ''
  const [ex, ey] = pts[pts.length - 1]
  let arrow = ''
  if (arrowDir === 'right') {
    arrow = `<polygon points="${ex},${ey} ${ex - 6},${ey - 3} ${ex - 6},${ey + 3}" fill="${color}"/>`
  } else if (arrowDir === 'left') {
    arrow = `<polygon points="${ex},${ey} ${ex + 6},${ey - 3} ${ex + 6},${ey + 3}" fill="${color}"/>`
  } else if (arrowDir === 'down') {
    arrow = `<polygon points="${ex},${ey} ${ex - 3},${ey - 6} ${ex + 3},${ey - 6}" fill="${color}"/>`
  } else if (arrowDir === 'up') {
    arrow = `<polygon points="${ex},${ey} ${ex - 3},${ey + 6} ${ex + 3},${ey + 6}" fill="${color}"/>`
  }
  return `<path d="${d}" fill="none" stroke="${color}" stroke-width="1.5"${dashAttr}/>${arrow}`
}

/** Animated 5x5 pixel packet traveling along a straight segment or keyframes. */
function buildCss(): string {
  const miniBeatCss: string[] = ['.mb{animation:1.8s step-end infinite}']
  RIFF_BEAT.forEach((beat, b) => {
    const frames = beat
      .map((l, s) => {
        const pct = +((s / RIFF_STEPS) * 100).toFixed(2)
        const dy = -Math.max(0, l) * 1.6
        return `${pct}%{transform:translateY(${dy.toFixed(1)}px)}`
      })
      .join('')
    miniBeatCss.push(`@keyframes mb${b}{${frames}100%{transform:translateY(0px)}}.mb${b}{animation-name:mb${b}}`)
  })

  return `
    .mono{font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace}
    .hdr{font-size:11px;font-weight:700;letter-spacing:1.6px;fill:${PALETTE.ivory}}
    .hdr-sub{font-size:10px;fill:${PALETTE.muted};letter-spacing:0.6px}
    .zone{font-size:9.5px;font-weight:700;letter-spacing:1.4px;fill:${PALETTE.muted}}
    .tag{font-size:9px;font-weight:700;letter-spacing:1.1px}
    .title{font-size:11.5px;font-weight:700;fill:${PALETTE.ivory}}
    .sub{font-size:9.5px;fill:${PALETTE.muted}}
    .lbl{font-size:8.5px;font-weight:600;fill:${PALETTE.dim};letter-spacing:0.4px}
    .lbl-brass{font-size:8.5px;font-weight:700;fill:${PALETTE.brass};letter-spacing:0.4px}
    .lbl-red{font-size:8.5px;font-weight:700;fill:${PALETTE.red};letter-spacing:0.4px}
    .lbl-cyan{font-size:8.5px;font-weight:700;fill:${PALETTE.cyan};letter-spacing:0.4px}
    ${miniBeatCss.join('')}

    .led{animation:ledPulse 4.8s step-end infinite;opacity:0.25}
    .led-1{animation-delay:0s}
    .led-2{animation-delay:0.8s}
    .led-3{animation-delay:1.6s}
    .led-4{animation-delay:2.4s}
    .led-5{animation-delay:3.2s}
    .led-6{animation-delay:4.0s}
    @keyframes ledPulse{
      0%,16%{opacity:1}
      17%,100%{opacity:0.25}
    }

    .pkt{opacity:0;animation-timing-function:linear;animation-iteration-count:infinite}
    /* Input -> Intake (vertical along x=112) */
    .p-in{animation:pIn 4.8s infinite}
    @keyframes pIn{
      0%{transform:translate(109.5px,150px);opacity:0}
      3%{transform:translate(109.5px,150px);opacity:1}
      13%{transform:translate(109.5px,193px);opacity:1}
      16%,100%{transform:translate(109.5px,193px);opacity:0}
    }
    /* Intake -> Autopilot (orthogonal wire: 200,238 -> 226,238 -> 226,140 -> 252,140) */
    .p-to-ap{animation:pToAp 4.8s infinite}
    @keyframes pToAp{
      0%,14%{transform:translate(198px,235.5px);opacity:0}
      16%{transform:translate(198px,235.5px);opacity:1}
      20%{transform:translate(223.5px,235.5px);opacity:1}
      26%{transform:translate(223.5px,137.5px);opacity:1}
      30%{transform:translate(247px,137.5px);opacity:1}
      32%,100%{transform:translate(247px,137.5px);opacity:0}
    }
    /* Autopilot -> Driver (454,140 -> 490,140) */
    .p-ap-dr{animation:pApDr 4.8s infinite}
    @keyframes pApDr{
      0%,29%{transform:translate(454px,137.5px);opacity:0}
      32%{transform:translate(454px,137.5px);opacity:1}
      43%{transform:translate(485px,137.5px);opacity:1}
      46%,100%{transform:translate(485px,137.5px);opacity:0}
    }
    /* Driver -> Judge/Ratchet (692,140 -> 728,140) */
    .p-dr-jg{animation:pDrJg 4.8s infinite}
    @keyframes pDrJg{
      0%,44%{transform:translate(692px,137.5px);opacity:0}
      47%{transform:translate(692px,137.5px);opacity:1}
      59%{transform:translate(723px,137.5px);opacity:1}
      62%,100%{transform:translate(723px,137.5px);opacity:0}
    }
    /* Judge/Ratchet -> Memory (pass, brass along x=830) */
    .p-jg-mem{animation:pJgMem 4.8s infinite}
    @keyframes pJgMem{
      0%,60%{transform:translate(827.5px,192px);opacity:0}
      63%{transform:translate(827.5px,192px);opacity:1}
      74%{transform:translate(827.5px,245px);opacity:1}
      77%,100%{transform:translate(827.5px,245px);opacity:0}
    }
    /* Judge/Ratchet -> Inbox (746,192 -> 746,222 -> 560,222 -> 560,250) */
    .p-jg-ib{animation:pJgIb 4.8s infinite}
    @keyframes pJgIb{
      0%,62%{transform:translate(743.5px,192px);opacity:0}
      65%{transform:translate(743.5px,192px);opacity:1}
      69%{transform:translate(743.5px,219.5px);opacity:1}
      77%{transform:translate(557.5px,219.5px);opacity:1}
      81%{transform:translate(557.5px,245px);opacity:1}
      84%,100%{transform:translate(557.5px,245px);opacity:0}
    }
    /* Inbox -> Memory (taste feedback along y=298) */
    .p-ib-mem{animation:pIbMem 4.8s infinite}
    @keyframes pIbMem{
      0%,82%{transform:translate(664px,296px);opacity:0}
      85%{transform:translate(664px,296px);opacity:1}
      95%{transform:translate(706px,296px);opacity:1}
      98%,100%{transform:translate(706px,296px);opacity:0}
    }
    /* Memory -> Autopilot recall feedback (820,352 -> 820,366 -> 366,366 -> 366,192) */
    .p-mem-ap{animation:pMemAp 4.8s infinite}
    @keyframes pMemAp{
      0%,76%{transform:translate(818px,352px);opacity:0}
      79%{transform:translate(818px,364px);opacity:0.95}
      89%{transform:translate(364px,364px);opacity:0.95}
      96%{transform:translate(364px,194px);opacity:0.95}
      99%,100%{transform:translate(364px,194px);opacity:0}
    }
    /* Hook pulse -> Autopilot (along x=332) */
    .p-hk{animation:pHk 3.6s infinite}
    @keyframes pHk{
      0%,10%{transform:translate(330px,396px);opacity:0}
      18%{transform:translate(330px,396px);opacity:1}
      45%{transform:translate(330px,194px);opacity:1}
      52%,100%{transform:translate(330px,194px);opacity:0}
    }
    /* Watch out-of-band scanner pulse (along y=460) */
    .p-watch{animation:pWatch 3.2s infinite}
    @keyframes pWatch{
      0%{transform:translate(28px,458.5px);opacity:0}
      8%{transform:translate(60px,458.5px);opacity:1}
      92%{transform:translate(896px,458.5px);opacity:1}
      100%{transform:translate(924px,458.5px);opacity:0}
    }

    @media (prefers-reduced-motion:reduce){
      .mb,.led,.pkt{animation:none !important}
      .led{opacity:0.75}
      .pkt{opacity:0}
    }
  `.replace(/\n\s+/g, '\n')
}

export function buildRiffArchitectureSvg(): string {
  const cards: CardSpec[] = [
    // Left column: Intake & Control
    {
      id: 'input',
      x: 24,
      y: 84,
      w: 176,
      h: 66,
      tag: 'MOTIF',
      title: 'Heterogeneous Input',
      lines: ['Prompt · Sketch · Spec', 'HTML · Reference Repo'],
      icon: ICONS.motif,
      accent: 'ivory',
      ledClass: 'led-1',
    },
    {
      id: 'intake',
      x: 24,
      y: 198,
      w: 176,
      h: 138,
      tag: 'COMPILE',
      title: 'intake & dials',
      lines: ['.rsi/intent.json', '.rsi/backlog.json', '.rsi/dials.json (6D)', 'EffectiveGate = min()'],
      icon: ICONS.dials,
      accent: 'ivory',
      ledClass: 'led-1',
      extra: renderMiniDials(36, 314),
    },
    // Center Outer Loop top row
    {
      id: 'autopilot',
      x: 252,
      y: 86,
      w: 202,
      h: 106,
      tag: '01 SCHEDULE',
      title: 'autopilot',
      lines: ['AutoAdvanceController', 'BoundedGrant budget', 'DiscoveryScheduler', 'Best-of-K fan-out'],
      icon: ICONS.auto,
      accent: 'ivory',
      ledClass: 'led-2',
    },
    {
      id: 'driver',
      x: 490,
      y: 86,
      w: 202,
      h: 106,
      tag: '02 ISOLATE',
      title: 'driver',
      lines: ['fresh git worktree', 'macOS Seatbelt sandbox', 'ImmutableLockGuard', 'Claude · Codex · Kimi'],
      icon: ICONS.lock,
      accent: 'ivory',
      ledClass: 'led-3',
    },
    {
      id: 'ratchet',
      x: 728,
      y: 86,
      w: 204,
      h: 106,
      tag: '03 VERIFY',
      title: 'judge & ratchet',
      lines: ['hard metrics + 4 vetoes', 'code-enforced verdict', 'dev / held-out gate', 'keep -> pass | revert'],
      icon: ICONS.ratchet,
      accent: 'brass',
      ledClass: 'led-4',
    },
    // Center Outer Loop bottom row
    {
      id: 'inbox',
      x: 454,
      y: 250,
      w: 210,
      h: 102,
      tag: '04 HUMAN GATE',
      title: 'inbox (SQLite WAL)',
      lines: ['approval & rework cards', 'Best-of-K side-by-side', 'redline / high ambiguity', 'wakes autopilot daemon'],
      icon: ICONS.inbox,
      accent: 'brass',
      ledClass: 'led-5',
    },
    {
      id: 'memory',
      x: 710,
      y: 250,
      w: 222,
      h: 102,
      tag: '05 EVOLVE',
      title: 'memory (FTS5)',
      lines: ['procedural: A/B patches', 'one-click index rollback', 'semantic_taste profile', 'pipeline_fault isolated'],
      icon: ICONS.memory,
      accent: 'green',
      ledClass: 'led-6',
    },
    // Bottom buses
    {
      id: 'hook',
      x: 24,
      y: 396,
      w: 410,
      h: 52,
      tag: 'OPTIONAL HOOK',
      title: './rsi hook (thin adapter)',
      lines: ['Stop · PreCompact · Failure -> issues · PreToolUse guard'],
      icon: ICONS.hook,
      accent: 'ivory',
    },
    {
      id: 'lock',
      x: 454,
      y: 396,
      w: 478,
      h: 52,
      tag: 'PORTABLE BOUNDARY',
      title: '.rsi/lock.json + 12 Agent Skills',
      lines: ['SHA-256 verified before execv · contracts, grants & secrets stay in target repo'],
      icon: ICONS.lock,
      accent: 'green',
    },
    {
      id: 'watch',
      x: 24,
      y: 468,
      w: 908,
      h: 52,
      tag: 'OUT-OF-BAND OBSERVABILITY · ZERO CONTEXT TAX',
      title: './rsi watch -> ANSI TUI & 127.0.0.1 SSE Web Control Tower',
      lines: ['tails host logs + .git + SQLite · 7 views: Ops · Cost · Retro · Inbox · Dials · Intake · Attr/Mem · unknown stays unverifiable'],
      icon: ICONS.watch,
      accent: 'cyan',
    },
  ]

  const wires = [
    // Input -> Intake
    wire([[112, 150], [112, 198]], PALETTE.wire, false, 'down'),
    // Intake -> Autopilot
    wire([[200, 238], [226, 238], [226, 140], [252, 140]], PALETTE.wire, false, 'right'),
    // Autopilot -> Driver
    wire([[454, 140], [490, 140]], PALETTE.wire, false, 'right'),
    // Driver -> Judge/Ratchet
    wire([[692, 140], [728, 140]], PALETTE.wire, false, 'right'),
    // Judge/Ratchet -> Memory (pass)
    wire([[830, 192], [830, 250]], PALETTE.wireBrass, false, 'down'),
    // Judge/Ratchet -> Inbox (human gate / Best-of-K)
    wire([[746, 192], [746, 222], [560, 222], [560, 250]], PALETTE.wireBrass, false, 'down'),
    // Inbox -> Memory (taste feedback)
    wire([[664, 298], [710, 298]], PALETTE.wireBrass, true, 'right'),
    // Memory -> Autopilot (recall feedback, routed cleanly beneath cards)
    wire([[820, 352], [820, 366], [366, 366], [366, 192]], PALETTE.wire, true, 'up'),
    // Hook -> Autopilot (wakeup signal)
    wire([[332, 396], [332, 192]], PALETTE.wire, true, 'up'),
    // Watch observation rail (top edge of watch bar)
    `<line x1="24" y1="460" x2="932" y2="460" stroke="${PALETTE.wireCyan}" stroke-width="1" stroke-dasharray="2 4"/>`,
  ].join('')

  const labels = [
    `<text x="205" y="132" class="mono lbl">backlog</text>`,
    `<text x="458" y="132" class="mono lbl">task</text>`,
    `<text x="696" y="132" class="mono lbl">diff</text>`,
    `<text x="838" y="226" class="mono lbl-brass">keep</text>`,
    `<text x="626" y="216" class="mono lbl-brass">Best-of-K / gate</text>`,
    `<text x="932" y="76" text-anchor="end" class="mono lbl-red">revert on drift</text>`,
    `<text x="668" y="290" class="mono lbl-brass">taste</text>`,
    `<text x="374" y="360" class="mono lbl">recall lessons</text>`,
    `<text x="272" y="382" class="mono lbl">wakeup</text>`,
    `<text x="794" y="456" class="mono lbl-cyan">read-only tail</text>`,
  ].join('')

  const packets = [
    `<rect class="pkt p-in" width="5" height="5" fill="${PALETTE.ivory}"/>`,
    `<rect class="pkt p-to-ap" width="5" height="5" fill="${PALETTE.ivory}"/>`,
    `<rect class="pkt p-ap-dr" width="5" height="5" fill="${PALETTE.ivory}"/>`,
    `<rect class="pkt p-dr-jg" width="5" height="5" fill="${PALETTE.ivory}"/>`,
    `<rect class="pkt p-jg-mem" width="5" height="5" fill="${PALETTE.brass}"/>`,
    `<rect class="pkt p-jg-ib" width="5" height="5" fill="${PALETTE.brass}"/>`,
    `<rect class="pkt p-ib-mem" width="4" height="4" fill="${PALETTE.brass}"/>`,
    `<rect class="pkt p-mem-ap" width="4" height="4" fill="${PALETTE.green}"/>`,
    `<rect class="pkt p-hk" width="4" height="4" fill="${PALETTE.ivory}"/>`,
    `<rect class="pkt p-watch" width="6" height="3" fill="${PALETTE.cyan}"/>`,
  ].join('')

  const statusDots = [
    { x: 660, color: PALETTE.green, label: 'LOCKED' },
    { x: 726, color: PALETTE.ivory, label: 'SEATBELT' },
    { x: 804, color: PALETTE.brass, label: 'RATCHET' },
    { x: 876, color: PALETTE.cyan, label: 'WATCH' },
  ]
    .map(
      d =>
        `<rect x="${d.x}" y="23" width="5" height="5" fill="${d.color}"/>` +
        `<text x="${d.x + 9}" y="29" class="mono hdr-sub">${d.label}</text>`,
    )
    .join('')

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="riff outer-loop pixel architecture diagram">`,
    `<defs>`,
    `<pattern id="px-grid" width="16" height="16" patternUnits="userSpaceOnUse">`,
    `<rect x="0" y="0" width="1" height="1" fill="${PALETTE.gridDot}"/>`,
    `</pattern>`,
    `</defs>`,
    `<style>${buildCss()}</style>`,
    `<rect width="${W}" height="${H}" rx="14" fill="${PALETTE.bg}"/>`,
    `<rect x="1" y="1" width="${W - 2}" height="${H - 2}" rx="13" fill="url(#px-grid)" stroke="#1E222B" stroke-width="1"/>`,
    // Header strip
    `<line x1="24" y1="46" x2="${W - 24}" y2="46" stroke="#1E222B" stroke-width="1"/>`,
    renderMiniMark(18, 5),
    `<text x="66" y="29" class="mono hdr">RIFF // OUTER-LOOP ARCHITECTURE</text>`,
    statusDots,
    // Outer Loop dashed enclosure
    `<rect x="238" y="62" width="706" height="314" fill="none" stroke="#242934" stroke-width="1" stroke-dasharray="4 4"/>`,
    `<text x="250" y="76" class="mono zone">OUTER LOOP (./rsi) · ONE TASK = ONE WORKTREE = ONE RATCHET</text>`,
    // Left column label
    `<text x="24" y="74" class="mono zone">INTENT &amp; DIALS</text>`,
    // Wires & labels
    wires,
    labels,
    // Cards
    cards.map(renderCard).join(''),
    // Animated pixel packets on top of wires
    packets,
    `</svg>`,
    '',
  ].join('\n')
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.stdout.write(buildRiffArchitectureSvg())
}
