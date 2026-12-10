import { lerpRgb, resolveHarnessBrand, resolveModelBrand, rgbBg, rgbFg } from './watch-brands.mts'
import type { RgbTuple } from './watch-brands.mts'
import type { DailyTrendSummary } from './watch-daily.mts'
import type { HostKind, MultiHostScanResult } from './watch-hosts.mts'
import type {
  AgentEvidenceState,
  AntiPatternAlert,
  GateCheck,
  GateStatus,
  LaneState,
  LaneStatus,
  PhaseId,
  WatchSnapshot,
  WindowScope,
} from './watch-model.mts'

export type UiLang = 'zh' | 'en'
export type TuiViewMode = 'ops' | 'cost' | 'retro'
export type OverlayTarget = null | 'ai' | 'alerts' | 'lane_main' | 'lane_l4' | 'lane_reviewer'

export type MouseAction =
  | 'trigger_ai'
  | 'trigger_deep'
  | 'toggle_lang'
  | 'toggle_view'
  | 'toggle_pause'
  | 'quit'
  | 'scroll_log_up'
  | 'scroll_log_down'
  | 'view_ops'
  | 'view_cost'
  | 'view_retro'
  | 'cycle_window'
  | 'export_retro'
  | 'inspect_ai'
  | 'inspect_alerts'
  | 'inspect_main'
  | 'inspect_l4'
  | 'inspect_reviewer'
  | 'close_overlay'

export type MouseEvent = {
  button: number
  col: number
  row: number
  release: boolean
}

export type HitRegion = {
  x1: number
  y1: number
  x2: number
  y2: number
  action: MouseAction
}

export type TuiRenderOptions = {
  cols: number
  rows: number
  animate: boolean
  animTick: number
  compactView: 'overview' | 'timeline'
  view?: TuiViewMode
  windowScope?: WindowScope
  overlay?: OverlayTarget
  lang?: UiLang
  logScrollOffset?: number
  paused?: boolean
  aiPending?: boolean
  aiEnabled?: boolean
  statusNotice?: string
  phaseFadeTicks?: Partial<Record<PhaseId, number>>
  hostScan?: MultiHostScanResult | null
  dailyTrend?: DailyTrendSummary | null
}

type Span = {
  text: string
  fg?: string
  bg?: string
  bold?: boolean
  dim?: boolean
  action?: MouseAction
}

const RESET = '\x1b[0m'
const ANSI_RE = /\x1b\[[0-9;?]*[A-Za-z]/g
const SGR_MOUSE_RE = /\x1b\[<(\d+);(\d+);(\d+)([Mm])/g

// Initial TrueColor 24-bit palette tuned to dark high-contrast cyberpunk terminal aesthetics
const C = {
  border: '\x1b[38;2;75;90;116m',
  borderAccent: '\x1b[38;2;86;156;214m',
  borderPurple: '\x1b[38;2;165;120;245m',
  borderGreen: '\x1b[38;2;72;204;142m',
  borderYellow: '\x1b[38;2;235;190;92m',
  borderRed: '\x1b[38;2;235;96;106m',
  pure: '\x1b[38;2;242;248;255m',
  title: '\x1b[38;2;232;240;255m',
  text: '\x1b[38;2;204;214;230m',
  silver: '\x1b[38;2;160;174;196m',
  muted: '\x1b[38;2;120;134;158m',
  line: '\x1b[38;2;75;90;116m',
  cyan: '\x1b[38;2;88;214;238m',
  purple: '\x1b[38;2;186;142;255m',
  green: '\x1b[38;2;92;226;156m',
  yellow: '\x1b[38;2;245;204;102m',
  red: '\x1b[38;2;245;108;118m',
  blue: '\x1b[38;2;114;176;255m',
  tabActiveBg: '\x1b[48;2;46;62;92m',
  tabActiveFg: '\x1b[38;2;242;248;255m',
  chipBg: '\x1b[48;2;32;44;66m',
  chipFgActive: '\x1b[38;2;204;214;230m',
  chipFgSubtle: '\x1b[38;2;120;134;158m',
  alertBg: '\x1b[48;2;235;96;106m',
  alertFg: '\x1b[38;2;20;24;32m',
  modalBorder: '\x1b[38;2;86;156;214m',
} as const

export function parseMouseInput(chunk: string): { events: MouseEvent[]; remainder: string } {
  const events: MouseEvent[] = []
  let remainder = ''
  let lastIndex = 0
  SGR_MOUSE_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = SGR_MOUSE_RE.exec(chunk)) !== null) {
    if (match.index > lastIndex) remainder += chunk.slice(lastIndex, match.index)
    events.push({
      button: Number(match[1]),
      col: Number(match[2]),
      row: Number(match[3]),
      release: match[4] === 'm',
    })
    lastIndex = SGR_MOUSE_RE.lastIndex
  }
  remainder += chunk.slice(lastIndex)
  return { events, remainder }
}

export function hitTest(hits: readonly HitRegion[], col: number, row: number): MouseAction | null {
  for (let i = hits.length - 1; i >= 0; i--) {
    const h = hits[i]
    if (col >= h.x1 && col <= h.x2 && row >= h.y1 && row <= h.y2) return h.action
  }
  return null
}

export function stripAnsi(text: string): string {
  return text.replace(ANSI_RE, '')
}

export function charWidth(cp: number): number {
  if (cp <= 0x1f || (cp >= 0x7f && cp <= 0x9f)) return 0
  if ((cp >= 0x0300 && cp <= 0x036f) || (cp >= 0x200b && cp <= 0x200f) || (cp >= 0xfe00 && cp <= 0xfe0f)) return 0
  if (
    cp >= 0x1100 &&
    (cp <= 0x115f ||
      cp === 0x2329 ||
      cp === 0x232a ||
      (cp >= 0x2e80 && cp <= 0xa4cf && cp !== 0x303f) ||
      (cp >= 0xac00 && cp <= 0xd7a3) ||
      (cp >= 0xf900 && cp <= 0xfaff) ||
      (cp >= 0xfe10 && cp <= 0xfe19) ||
      (cp >= 0xfe30 && cp <= 0xfe6f) ||
      (cp >= 0xff00 && cp <= 0xff60) ||
      (cp >= 0xffe0 && cp <= 0xffe6) ||
      (cp >= 0x1f300 && cp <= 0x1faff) ||
      (cp >= 0x20000 && cp <= 0x3fffd))
  ) {
    return 2
  }
  return 1
}

export function displayWidth(text: string): number {
  const clean = stripAnsi(text)
  let w = 0
  for (const ch of clean) w += charWidth(ch.codePointAt(0) ?? 0)
  return w
}

export function sliceWidth(text: string, maxWidth: number): string {
  if (maxWidth <= 0) return ''
  let w = 0
  let out = ''
  for (const ch of stripAnsi(text)) {
    const cw = charWidth(ch.codePointAt(0) ?? 0)
    if (w + cw > maxWidth) break
    out += ch
    w += cw
  }
  return out
}

export function wrapWidth(text: string, maxWidth: number, maxLines = 6): string[] {
  const clean = stripAnsi(text).replace(/\s+/g, ' ').trim()
  if (!clean || maxWidth <= 1) return ['']
  const lines: string[] = []
  let cur = ''
  let curW = 0
  for (const ch of clean) {
    const cw = charWidth(ch.codePointAt(0) ?? 0)
    if (curW + cw > maxWidth) {
      lines.push(cur)
      if (lines.length >= maxLines) return lines
      cur = ch === ' ' ? '' : ch
      curW = ch === ' ' ? 0 : cw
    } else {
      cur += ch
      curW += cw
    }
  }
  if (cur && lines.length < maxLines) lines.push(cur)
  return lines.length > 0 ? lines : ['']
}

export function padWidth(text: string, targetWidth: number): string {
  const clean = sliceWidth(text, targetWidth)
  const w = displayWidth(clean)
  return w < targetWidth ? clean + ' '.repeat(targetWidth - w) : clean
}

export function diffFrameLines(prevLines: string[], nextLines: string[], fullRedraw = false): string {
  if (fullRedraw || prevLines.length !== nextLines.length) {
    return `\x1b[H\x1b[2J${nextLines.join('\n')}`
  }
  let out = ''
  for (let i = 0; i < nextLines.length; i++) {
    if (prevLines[i] !== nextLines[i]) {
      out += `\x1b[${i + 1};1H${nextLines[i]}\x1b[K`
    }
  }
  return out
}

function paint(text: string, fg?: string, bold?: boolean, dim?: boolean, bg?: string): string {
  if (!text) return ''
  const prefix = `${bold ? '\x1b[1m' : ''}${dim ? '\x1b[2m' : ''}${bg ?? ''}${fg ?? ''}`
  return prefix ? `${prefix}${text}${RESET}` : text
}

function renderSpansWithHits(
  spans: Span[],
  width: number,
  row1: number,
  colOffset0: number,
  hits: HitRegion[],
): string {
  let used = 0
  let out = ''
  for (const s of spans) {
    if (used >= width) break
    const room = width - used
    const w = displayWidth(s.text)
    const take = w <= room ? s.text : sliceWidth(s.text, room)
    const tw = displayWidth(take)
    if (tw > 0) {
      if (s.action && row1 > 0) {
        hits.push({
          x1: colOffset0 + used + 1,
          y1: row1,
          x2: colOffset0 + used + tw,
          y2: row1,
          action: s.action,
        })
      }
      out += paint(take, s.fg, s.bold, s.dim, s.bg)
      used += tw
    }
    if (w > room) break
  }
  if (used < width) out += ' '.repeat(width - used)
  return out
}

function renderSpans(spans: Span[], width: number): string {
  return renderSpansWithHits(spans, width, 0, 0, [])
}

function makeSection(
  width: number,
  height: number,
  icon: string,
  title: string,
  bodyLines: Span[][],
  accentFg: string = C.title,
): string[] {
  const w = Math.max(8, width)
  const h = Math.max(2, height)
  const titleText = sliceWidth(`${icon} ${title}`, Math.max(4, w - 2))
  const titleW = displayWidth(titleText)
  const dashLen = Math.max(0, w - titleW - 2)
  const header =
    dashLen > 0
      ? `${paint(titleText, accentFg, true)}  ${paint('╌'.repeat(dashLen), C.line)}`
      : padWidth(paint(titleText, accentFg, true), w)

  const rows: string[] = [header]
  const contentRows = h - 1
  const innerW = Math.max(4, w - 2)
  for (let i = 0; i < contentRows; i++) {
    const spans = bodyLines[i] ?? []
    rows.push(`  ${renderSpans(spans, innerW)}`)
  }
  return rows
}

function makeModalBox(
  width: number,
  height: number,
  titleSpans: Span[],
  bodyLines: Span[][],
  borderColor: string = C.modalBorder,
): string[] {
  const w = Math.max(10, width)
  const h = Math.max(4, height)
  const inner = w - 2
  const topTitle = titleSpans.length > 0 ? [{ text: ' ' }, ...titleSpans, { text: ' ' }] : []
  let titleStr = ''
  let titleW = 0
  for (const s of topTitle) {
    const rem = inner - 2 - titleW
    if (rem <= 0) break
    const part = sliceWidth(s.text, rem)
    titleStr += paint(part, s.fg, s.bold, s.dim, s.bg)
    titleW += displayWidth(part)
  }
  const remTop = Math.max(0, inner - 1 - titleW)
  const top = `${paint('╭─', borderColor)}${titleStr}${paint(`${'─'.repeat(remTop)}╮`, borderColor)}`
  const rows: string[] = [top]
  const contentRows = h - 2
  for (let i = 0; i < contentRows; i++) {
    const content = renderSpans(bodyLines[i] ?? [], Math.max(4, inner - 2))
    rows.push(`${paint('│', borderColor)} ${content} ${paint('│', borderColor)}`)
  }
  rows.push(paint(`╰${'─'.repeat(inner)}╯`, borderColor))
  return rows
}

function hStack(leftLines: string[], rightLines: string[], gap = 2): string[] {
  const total = Math.max(leftLines.length, rightLines.length)
  const leftW = leftLines[0] ? displayWidth(leftLines[0]) : 0
  const rightW = rightLines[0] ? displayWidth(rightLines[0]) : 0
  const spacer = ' '.repeat(gap)
  const out: string[] = []
  for (let i = 0; i < total; i++) {
    out.push(`${leftLines[i] ?? ' '.repeat(leftW)}${spacer}${rightLines[i] ?? ' '.repeat(rightW)}`)
  }
  return out
}

function formatDuration(sec: number): string {
  const h = Math.floor(sec / 3600)
  const m = Math.floor((sec % 3600) / 60)
  const s = sec % 60
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`
  if (n >= 1000) return `${Math.round(n / 1000)}k`
  return `${n}`
}

function meterBar(pct: number, width: number, fillChar = '█', emptyChar = '░'): { filled: string; empty: string } {
  const clamped = Math.max(0, Math.min(100, pct))
  const fillCount = Math.round((clamped / 100) * width)
  return {
    filled: fillChar.repeat(fillCount),
    empty: emptyChar.repeat(Math.max(0, width - fillCount)),
  }
}

export function computeHealthScore(snap: WatchSnapshot): number {
  let score = 100
  for (const ck of snap.auditorChecks) {
    if (ck.status === 'fail') score -= 12
    else if (ck.status === 'warn') score -= 6
    else if (ck.status === 'unverifiable') score -= 4
  }
  for (const al of snap.alerts) {
    score -= al.severity === 'crit' ? 10 : 5
  }
  score -= Math.min(15, snap.sleepPollCalls * 2)
  score -= Math.round(snap.gauges.humanRescuePct * 0.2)
  return Math.max(0, Math.min(100, Math.round(score)))
}

function healthScoreColor(score: number): string {
  if (score >= 85) return '\x1b[38;2;135;255;135m'
  if (score >= 70) return C.green
  if (score >= 50) return C.yellow
  return C.red
}

function gateIcon(status: GateStatus): { text: string; fg: string; bold?: boolean } {
  switch (status) {
    case 'pass':
      return { text: '[OK]', fg: C.green }
    case 'warn':
      return { text: '[!!]', fg: C.yellow }
    case 'fail':
      return { text: '[XX]', fg: C.red }
    case 'unverifiable':
      return { text: '[??]', fg: C.muted }
    default:
      return { text: '[..]', fg: C.muted }
  }
}

function agentStateBadge(state: AgentEvidenceState, lang: UiLang): { text: string; fg: string; bold?: boolean } {
  switch (state) {
    case 'verified_working':
      return { text: lang === 'en' ? '[WORK]' : '[实干]', fg: C.green }
    case 'waiting_user':
      return { text: lang === 'en' ? '[WAIT-USR]' : '[等用户]', fg: C.cyan }
    case 'monitoring_child':
      return { text: lang === 'en' ? '[MONITOR]' : '[监子]', fg: C.purple }
    case 'unverifiable':
      return { text: lang === 'en' ? '[UNVERIF]' : '[不可验]', fg: C.muted }
    case 'idle':
      return { text: lang === 'en' ? '[IDLE]' : '[空闲]', fg: C.muted }
  }
}

function laneBadge(status: LaneStatus, tick: number, animate: boolean, lang: UiLang): { text: string; fg: string; bold?: boolean } {
  const spinners = ['|', '/', '-', '\\']
  const sp = animate ? spinners[tick % spinners.length] : '*'
  if (lang === 'en') {
    switch (status) {
      case 'running':
        return { text: `[${sp}] RUN`, fg: C.cyan }
      case 'done':
        return { text: '[v] OK', fg: C.green }
      case 'warn':
        return { text: '[!] WARN', fg: C.yellow }
      case 'error':
        return { text: '[x] ERR', fg: C.red }
      default:
        return { text: '[ ] IDLE', fg: C.muted }
    }
  }
  switch (status) {
    case 'running':
      return { text: `[${sp}] 运行`, fg: C.cyan }
    case 'done':
      return { text: '[v] 覆盖', fg: C.green }
    case 'warn':
      return { text: '[!] 告警', fg: C.yellow }
    case 'error':
      return { text: '[x] 异常', fg: C.red }
    default:
      return { text: '[ ] 待命', fg: C.muted }
  }
}

const PHASE_LABELS: Record<UiLang, Array<{ id: PhaseId; num: string; name: string }>> = {
  zh: [
    { id: 'plan', num: '1', name: '规划' },
    { id: 'weigh', num: '2', name: '权衡' },
    { id: 'code', num: '3', name: '编码' },
    { id: 'test', num: '4', name: '单测' },
    { id: 'verify_l4', num: '5', name: 'L4验收' },
    { id: 'review', num: '6', name: '独审' },
    { id: 'deliver', num: '7', name: '交付' },
  ],
  en: [
    { id: 'plan', num: '1', name: 'Plan' },
    { id: 'weigh', num: '2', name: 'Weigh' },
    { id: 'code', num: '3', name: 'Code' },
    { id: 'test', num: '4', name: 'Test' },
    { id: 'verify_l4', num: '5', name: 'L4' },
    { id: 'review', num: '6', name: 'Review' },
    { id: 'deliver', num: '7', name: 'Ship' },
  ],
}

const PHASE_SPINNERS = ['/', '-', '\\', '|'] as const
const SETTLED_SILVER_RGB: RgbTuple = [92, 226, 156]
const FADE_BRIGHT_RGB: RgbTuple = [225, 255, 240]
const FADE_MID_RGB: RgbTuple = [185, 248, 215]
const ACTIVE_PILL_BG_RGB: RgbTuple = [46, 62, 92]
const ACTIVE_PILL_FG_RGB: RgbTuple = [242, 248, 255]
const BAR_GRAD_START: RgbTuple = [116, 155, 255]
const BAR_GRAD_MID: RgbTuple = [88, 214, 238]
const BAR_GRAD_END: RgbTuple = [92, 226, 156]

const BRAILLE_L_BITS = [0x01, 0x02, 0x04, 0x40] as const
const BRAILLE_R_BITS = [0x08, 0x10, 0x20, 0x80] as const

/**
 * Prometheus-inspired holographic Braille dot-matrix DNA double helix.
 * Uses strictly EAW='N' Unicode Braille Patterns (2x4 subpixels per cell) with
 * sinusoidal 3D depth shading and a slow monochrome luminance sweep.
 */
export function buildDnaHelixBanner(cols: number, rowCount: 1 | 2, tick: number, animate: boolean): string[] {
  const safeCols = Math.max(8, cols)
  const hDots = rowCount * 4
  const wDots = safeCols * 2
  const bits = Array.from({ length: rowCount }, () => new Uint8Array(safeCols))
  const maxZ = Array.from({ length: rowCount }, () => new Float32Array(safeCols).fill(-2))
  const hasStrand = Array.from({ length: rowCount }, () => new Uint8Array(safeCols))

  const freq = rowCount === 2 ? 0.135 : 0.11
  const phaseShift = animate ? tick * 0.12 : 0
  const center = (hDots - 1) / 2
  const amp = Math.max(0.8, center - 0.12)

  for (let px = 0; px < wDots; px++) {
    const col = px >> 1
    const colBits = (px & 1) === 0 ? BRAILLE_L_BITS : BRAILLE_R_BITS
    const ph = px * freq - phaseShift

    const s1 = Math.sin(ph)
    const s2 = -s1
    const y1 = Math.round(center + amp * s1)
    const y2 = Math.round(center + amp * s2)
    const z1 = Math.cos(ph)
    const z2 = -z1

    if (y1 >= 0 && y1 < hDots) {
      const r = y1 >> 2
      bits[r][col] |= colBits[y1 & 3]
      hasStrand[r][col] = 1
      if (z1 > maxZ[r][col]) maxZ[r][col] = z1
    }
    if (y2 >= 0 && y2 < hDots) {
      const r = y2 >> 2
      bits[r][col] |= colBits[y2 & 3]
      hasStrand[r][col] = 1
      if (z2 > maxZ[r][col]) maxZ[r][col] = z2
    }

    // Periodic base-pair rungs linking the intertwined helices
    const rungSlot = ph / (Math.PI / 3)
    if (Math.abs(rungSlot - Math.round(rungSlot)) < 0.085) {
      const lo = Math.min(y1, y2)
      const hi = Math.max(y1, y2)
      for (let y = lo + 1; y < hi; y++) {
        if ((y + px) % 2 === 0 && y >= 0 && y < hDots) {
          const r = y >> 2
          bits[r][col] |= colBits[y & 3]
          if (maxZ[r][col] < -1.5) maxZ[r][col] = 0
        }
      }
    }
  }

  // Slow traveling specular pulse across the matrix when animated
  const sweepCycle = Math.max(1, safeCols * 2)
  const sweepRaw = animate ? (tick * 2) % sweepCycle : -100
  const sweepCol = animate ? (sweepRaw < safeCols ? sweepRaw : sweepCycle - 1 - sweepRaw) : -100

  const lines: string[] = []
  for (let r = 0; r < rowCount; r++) {
    let rowOut = ''
    for (let c = 0; c < safeCols; c++) {
      const mask = bits[r][c]
      if (mask === 0) {
        rowOut += ' '
        continue
      }
      const ch = String.fromCodePoint(0x2800 | mask)
      const z = maxZ[r][c]
      const strand = hasStrand[r][c] === 1
      let lum: number
      if (!strand) {
        lum = 114
      } else if (z > 0.35) {
        lum = Math.round(212 + ((z - 0.35) / 0.65) * 34)
      } else if (z < -0.35) {
        lum = Math.round(78 + ((z + 1) / 0.65) * 26)
      } else {
        lum = Math.round(148 + (z + 0.35) * 36)
      }

      if (animate) {
        const dist = Math.abs(c - sweepCol)
        if (dist <= 6) {
          lum = Math.min(252, lum + Math.round(((7 - dist) / 7) * 24))
        }
      }
      const rgb: RgbTuple = [lum, lum, Math.min(255, lum + 3)]
      rowOut += paint(ch, rgbFg(rgb), strand && z > 0.72)
    }
    lines.push(rowOut)
  }
  return lines
}

function buildGradientBarSpans(filledLen: number, totalBarW: number, animate: boolean, animTick: number): Span[] {
  if (filledLen <= 0) return []
  const spans: Span[] = []
  const denom = Math.max(1, totalBarW - 1)
  for (let i = 0; i < filledLen; i++) {
    const ratio = i / denom
    const rgb =
      ratio < 0.5
        ? lerpRgb(BAR_GRAD_START, BAR_GRAD_MID, ratio * 2)
        : lerpRgb(BAR_GRAD_MID, BAR_GRAD_END, (ratio - 0.5) * 2)
    spans.push({ text: '█', fg: rgbFg(rgb), bold: animate && i === filledLen - 1 && animTick % 2 === 0 })
  }
  return spans
}

function localizeGate(ck: GateCheck, snap: WatchSnapshot, lang: UiLang): { label: string; detail: string } {
  if (lang === 'zh') return { label: ck.label, detail: ck.detail }
  if (ck.stage === 'pre_code') {
    const label = 'Pre-Code: Weigh & Spec'
    if (ck.status === 'pass') return { label, detail: `weigh/damn=${snap.defectCatch.weighPreCheck}` }
    if (ck.status === 'warn') return { label, detail: 'edited before rsi-weigh' }
    if (ck.status === 'unverifiable') return { label, detail: 'evidence unverifiable' }
    return { label, detail: 'pending decision' }
  }
  if (ck.stage === 'pre_claim') {
    const label = 'Pre-Claim: L4 + Review'
    if (ck.status === 'fail') return { label, detail: 'edits with 0 tests/review' }
    if (ck.status === 'unverifiable') return { label, detail: 'unverifiable child/review evidence' }
    return { label, detail: `L4=${snap.l4BrowserCalls} eval=${snap.evalUltraCalls} rev=${snap.defectCatch.rsiReviewer}` }
  }
  const label = 'Pre-Commit: Slice/Ledger'
  if (ck.status === 'pass') return { label, detail: `committed ${snap.commits}x` }
  if (ck.status === 'unverifiable') return { label, detail: 'repo/ledger unverifiable' }
  if (snap.dirtyFiles >= 10 && snap.commits === 0) return { label, detail: `unsplit (${snap.dirtyFiles} dirty, 0 commits)` }
  if (!snap.ledgerExists && snap.writeCalls >= 3) return { label, detail: 'missing sqlite ledger' }
  return { label, detail: `dirty=${snap.dirtyFiles} commits=${snap.commits}` }
}

function localizeAlert(a: AntiPatternAlert, lang: UiLang): string {
  if (lang === 'zh') return a.message
  switch (a.code) {
    case 'sleep_polling':
      return `sleep polling x${a.count} (~${formatTokens(a.estimatedWastedTokens ?? 0)} wasted)`
    case 'heavy_reviewer_blind_read':
      return `reviewer blind-read >1MB (no scoped diff)`
    case 'missing_ledger':
      return `missing .git/rsi-observations.sqlite3 ledger`
    case 'dirty_tree_unsplit':
      return `${a.count} dirty files with 0 commits`
    case 'context_bloat':
      return `context bloated to ${formatTokens(a.count)}`
    case 'coord_status_polling':
      return `swarm/board status polling x${a.count}`
    case 'compaction_amnesia_risk':
      return `${a.count} heavy context compactions (contract amnesia risk)`
  }
}

function localizeLane(lane: LaneState, snap: WatchSnapshot, lang: UiLang): { label: string; role: string; action: string; detail: string } {
  if (lang === 'zh') return { label: lane.label, role: lane.role, action: lane.currentAction, detail: lane.detail }
  if (lane.id === 'main') {
    return {
      label: 'main · Coder',
      role: lane.role,
      action: lane.currentAction,
      detail: `T${snap.activeTurnId}.s${snap.currentStep} W:${snap.writeCalls} T:${snap.testRuns}`,
    }
  }
  if (lane.id === 'l4') {
    return {
      label: 'L4 · eval-ultra',
      role: 'Browser + Pack Gate',
      action: snap.l4BrowserCalls === 0 && snap.evalUltraCalls === 0 ? 'awaiting L4 run' : lane.currentAction,
      detail: `browser ${snap.l4BrowserCalls}x · pack ${snap.evalUltraCalls}x`,
    }
  }
  return {
    label: 'rsi-reviewer',
    role: `${snap.defectCatch.rsiReviewer} read-only seats`,
    action: snap.defectCatch.rsiReviewer === 0 ? 'no reviewer yet' : lane.currentAction.replace('[盲读重]', '[heavy-read]'),
    detail: snap.defectCatch.rsiReviewer === 0 ? 'missing review' : `${lane.status} · ${lane.durationSec}s`,
  }
}

function windowChipText(scope: WindowScope, lang: UiLang): string {
  if (lang === 'en') {
    if (scope === 'current_task') return '[W:Task]'
    if (scope === 'last_30m') return '[W:30m]'
    return '[W:All]'
  }
  if (scope === 'current_task') return '[W:本任务]'
  if (scope === 'last_30m') return '[W:近30m]'
  return '[W:全量]'
}

function buildHeader(
  snap: WatchSnapshot,
  cols: number,
  rows: number,
  opts: TuiRenderOptions,
  lang: UiLang,
  view: TuiViewMode,
  scope: WindowScope,
  hits: HitRegion[],
): string[] {
  const score = computeHealthScore(snap)
  const scoreFg = healthScoreColor(score)
  const harnessBrand = resolveHarnessBrand(snap.host)
  const modelBrand = resolveModelBrand(snap.model)
  const harnessSpans: Span[] = harnessBrand.badgeSpans.map(bs => ({
    text: bs.text,
    fg: rgbFg(bs.rgb),
    bold: bs.bold,
  }))

  const headerSpans: Span[] = [
    { text: ' RSI', fg: C.pure, bold: true },
    { text: '  Health ', fg: C.muted },
    { text: `● ${score}`, fg: scoreFg, bold: true },
    { text: '  ' },
    ...harnessSpans,
  ]
  if (cols >= 74) {
    headerSpans.push(
      { text: ' · ', fg: C.line },
      { text: `${modelBrand.glyph} `, fg: rgbFg(modelBrand.fgRgb), bold: true },
      { text: snap.model, fg: C.muted },
    )
  }

  const titleLine = renderSpans(headerSpans, cols)

  const b = snap.actionBanner
  const bannerHeadline = lang === 'en' ? b.headlineEn : b.headlineZh
  const bannerDetail = opts.statusNotice ? opts.statusNotice : lang === 'en' ? b.detailEn : b.detailZh
  const bannerLine =
    b.level === 'ok'
      ? renderSpans(
          [
            { text: ' ● ', fg: C.green, bold: true },
            { text: `${bannerHeadline} `, fg: C.green, bold: true },
            { text: `· ${bannerDetail}`, fg: C.muted },
          ],
          cols,
        )
      : renderSpans(
          [
            { text: ' ' },
            { text: ' ALERT ', fg: C.alertFg, bg: C.alertBg, bold: true },
            { text: ` ${bannerHeadline} `, fg: C.red, bold: true },
            { text: `· ${bannerDetail}`, fg: C.yellow },
          ],
          cols,
        )

  const helixRows: 1 | 2 = rows >= 28 ? 2 : 1
  const helixLines = buildDnaHelixBanner(cols, helixRows, opts.animTick, opts.animate)

  const phaseSpans: Span[] = [{ text: '  ' }]
  const list = PHASE_LABELS[lang]
  for (let i = 0; i < list.length; i++) {
    const p = list[i]
    const isCur = snap.currentPhase === p.id
    const visited = snap.phasesVisited.includes(p.id)
    if (isCur) {
      const sp = !opts.animate ? '*' : opts.paused ? '=' : PHASE_SPINNERS[opts.animTick % PHASE_SPINNERS.length]
      phaseSpans.push({
        text: ` ${sp} ${p.name} `,
        fg: rgbFg(ACTIVE_PILL_FG_RGB),
        bg: rgbBg(ACTIVE_PILL_BG_RGB),
        bold: true,
      })
    } else if (visited) {
      const fade = opts.animate ? Math.max(0, Math.min(6, opts.phaseFadeTicks?.[p.id] ?? 0)) : 0
      if (fade > 0) {
        const t = fade / 6
        const plusFg = rgbFg(lerpRgb(SETTLED_SILVER_RGB, FADE_BRIGHT_RGB, t))
        const labelFg = rgbFg(lerpRgb(SETTLED_SILVER_RGB, FADE_MID_RGB, t))
        const fadeBg = fade >= 4 ? rgbBg(lerpRgb([30, 44, 56], [42, 82, 72], (fade - 3) / 3)) : undefined
        phaseSpans.push({ text: '+', fg: plusFg, bg: fadeBg, bold: true }, { text: ` ${p.name}`, fg: labelFg, bg: fadeBg })
      } else {
        phaseSpans.push({ text: '+', fg: C.green, bold: true }, { text: ` ${p.name}`, fg: C.green })
      }
    } else {
      phaseSpans.push({ text: `${p.num} ${p.name}`, fg: C.muted })
    }
    if (i < list.length - 1) phaseSpans.push({ text: ' › ', fg: C.border })
  }
  const phaseRow = renderSpans(phaseSpans, cols)

  const barW = Math.max(12, cols - 54)
  const bar = meterBar(snap.phaseProgressPct, barW, '█', '░')
  const hasFill = bar.filled.length > 0
  const fillSpans = hasFill
    ? buildGradientBarSpans(bar.filled.length, barW, opts.animate, opts.animTick)
    : [{ text: opts.animate && opts.animTick % 2 === 0 ? '▸' : '░', fg: C.cyan, bold: true }]
  const statePill = agentStateBadge(snap.agentState, lang)
  const runLine = renderSpans(
    [
      { text: '  run  ', fg: C.muted },
      ...fillSpans,
      { text: hasFill ? bar.empty : bar.empty.slice(1), fg: C.line },
      { text: ` ${snap.phaseProgressPct}%  `, fg: C.title, bold: true },
      { text: `${formatDuration(snap.elapsedSec)}  `, fg: C.cyan },
      {
        text: opts.paused ? 'PAUSED' : snap.activeTurnRunning ? 'LIVE' : 'IDLE',
        fg: opts.paused ? C.yellow : snap.activeTurnRunning ? C.green : C.muted,
        bold: true,
      },
      { text: '  ' },
      { text: statePill.text, fg: statePill.fg, bold: true },
      { text: ` · tok:${formatTokens(snap.totalTokensUsed)}`, fg: C.muted },
    ],
    cols,
  )

  return [titleLine, bannerLine, ...helixLines, phaseRow, runLine]
}

function buildAuditorColumn(
  snap: WatchSnapshot,
  width: number,
  height: number,
  opts: TuiRenderOptions,
  lang: UiLang,
  topRow1: number,
  hits: HitRegion[],
): string[] {
  const innerW = Math.max(12, width - 2)
  const lines: Span[][] = []
  for (const ck of snap.auditorChecks) {
    const ic = gateIcon(ck.status)
    const loc = localizeGate(ck, snap, lang)
    lines.push([{ text: ic.text, fg: ic.fg, bold: ic.bold }, { text: ' ' }, { text: loc.label, fg: C.title }])
    lines.push([{ text: `     ${loc.detail}`, fg: ck.status === 'fail' ? C.red : ck.status === 'warn' ? C.yellow : C.muted }])
  }

  if (lang === 'en') {
    lines.push([
      { text: 'Ctx ', fg: C.muted },
      { text: formatTokens(snap.latestContextTokens), fg: snap.latestContextTokens >= 300_000 ? C.red : C.cyan, bold: true },
      { text: ` · T${snap.turnsTotal} · Ledger `, fg: C.muted },
      { text: snap.ledgerExists ? `ok(${snap.ledgerRuns})` : 'none', fg: snap.ledgerExists ? C.green : C.yellow, bold: true },
    ])
  } else {
    lines.push([
      { text: '水位 ', fg: C.muted },
      { text: formatTokens(snap.latestContextTokens), fg: snap.latestContextTokens >= 300_000 ? C.red : C.cyan, bold: true },
      { text: ` · 轮${snap.turnsTotal} · 账本`, fg: C.muted },
      { text: snap.ledgerExists ? `(${snap.ledgerRuns})` : '缺失', fg: snap.ledgerExists ? C.green : C.yellow, bold: true },
    ])
  }

  const stBadge = agentStateBadge(snap.agentState, lang)
  const weHint = snap.waitEvidence
    ? `${snap.waitEvidence.target ? `${snap.waitEvidence.target}: ` : ''}${snap.waitEvidence.reason}`
    : lang === 'en'
      ? snap.agentState === 'verified_working'
        ? 'fresh tool/turn activity'
        : 'no pending wait'
      : snap.agentState === 'verified_working'
        ? '存在新鲜工具/轮次推进证据'
        : '当前无挂起等待'
  lines.push([
    { text: lang === 'en' ? 'State ' : '证据 ', fg: C.muted },
    { text: stBadge.text, fg: stBadge.fg, bold: stBadge.bold },
    { text: ` ${sliceWidth(weHint, Math.max(8, innerW - displayWidth(stBadge.text) - 7))}`, fg: snap.agentState === 'unverifiable' ? C.muted : C.text },
  ])

  const alertStartIdx = lines.length
  if (snap.alerts.length > 0) {
    const firstMsg = localizeAlert(snap.alerts[0], lang)
    const wrapped = wrapWidth(firstMsg, Math.max(10, innerW - 2), 2)
    lines.push([{ text: lang === 'en' ? `Alerts(${snap.alerts.length}) [click]:` : `告警(${snap.alerts.length}) [可点详情]:`, fg: C.red, bold: true }])
    for (const wl of wrapped) {
      lines.push([{ text: `  ${wl}`, fg: snap.alerts[0].severity === 'crit' ? C.red : C.yellow }])
    }
  } else {
    lines.push([{ text: lang === 'en' ? '● No anti-pattern alerts' : '● 暂无反模式告警', fg: C.green }])
  }
  const alertEndIdx = lines.length - 1
  if (snap.alerts.length > 0) {
    hits.push({ x1: 1, y1: topRow1 + 1 + alertStartIdx, x2: width, y2: topRow1 + 1 + alertEndIdx, action: 'inspect_alerts' })
  }

  const aiSubStartIdx = lines.length
  const aiModelShort = snap.ai ? snap.ai.model.split('/').pop() ?? snap.ai.model : ''
  const aiBrand = snap.ai ? resolveModelBrand(snap.ai.model) : null
  if (snap.ai && aiBrand) {
    lines.push([
      { text: '◪ ', fg: C.purple, bold: true },
      { text: `${aiBrand.glyph} `, fg: rgbFg(aiBrand.fgRgb), bold: true },
      { text: `${aiModelShort}  `, fg: C.purple, bold: true },
      { text: '╌╌╌╌╌╌', fg: C.line },
    ])
  } else {
    lines.push([
      { text: lang === 'en' ? '◪ AI Judge  ' : '◪ AI 语义判读  ', fg: C.purple, bold: true },
      { text: '╌╌╌╌╌╌╌╌', fg: C.line },
    ])
  }
  if (opts.aiPending) {
    lines.push([{ text: lang === 'en' ? 'Querying fast/deep judge...' : '正在压缩摘要并请求模型...', fg: C.cyan }])
  } else if (snap.ai) {
    const riskFg = snap.ai.driftRisk === 'high' ? C.red : snap.ai.driftRisk === 'medium' ? C.yellow : C.green
    lines.push([
      { text: `${snap.ai.intentClass}`, fg: C.cyan, bold: true },
      { text: lang === 'en' ? ' · drift:' : ' · 漂移:', fg: C.muted },
      { text: snap.ai.driftRisk, fg: riskFg, bold: true },
      { text: ` (${snap.ai.latencyMs}ms)`, fg: C.muted },
    ])
    for (const dl of wrapWidth(snap.ai.diagnosis, innerW, 2)) {
      lines.push([{ text: dl, fg: C.text }])
    }
    for (const rec of snap.ai.kitRecommendations.slice(0, 2)) {
      for (const rl of wrapWidth(`› ${rec}`, innerW, 2)) {
        lines.push([{ text: rl, fg: C.green }])
      }
    }
  } else {
    lines.push([{ text: lang === 'en' ? 'Click or [A] Audit · [R] Deep' : '点击或按 [A]体检 · [R]深度', fg: C.muted }])
  }

  const y1 = topRow1 + 1 + aiSubStartIdx
  const y2 = topRow1 + height - 1
  if (y2 >= y1) {
    hits.push({ x1: 1, y1, x2: width, y2, action: 'inspect_ai' })
  }

  const sectionTitle = lang === 'en' ? 'RSI Auditor' : '旁路审计'
  return makeSection(width, height, '◉', sectionTitle, lines, C.cyan)
}

function buildHealthBox(snap: WatchSnapshot, width: number, height: number, lang: UiLang): string[] {
  const barW = Math.max(10, Math.min(20, width - 38))
  const rows: Array<{ label: string; pct: number; fg: string; bold?: boolean; extra: string }> = [
    {
      label: lang === 'en' ? 'Gate Pass' : '门禁合规率',
      pct: snap.gauges.gateCompliancePct,
      fg: snap.gauges.gateCompliancePct >= 75 ? C.green : C.yellow,
      extra: `${snap.auditorChecks.filter(c => c.status === 'pass').length}/3`,
    },
    {
      label: lang === 'en' ? 'Gov Tax' : '治理税占比',
      pct: snap.gauges.governanceTaxPct,
      fg: snap.gauges.governanceTaxPct > 35 ? C.red : C.blue,
      extra: `rsi+eval=${snap.rsiSkillCalls + snap.rsiCliCalls + snap.evalUltraCalls}`,
    },
    {
      label: lang === 'en' ? 'Rescue Rate' : '人工救火率',
      pct: snap.gauges.humanRescuePct,
      fg: snap.gauges.humanRescuePct >= 30 ? C.red : C.green,
      bold: snap.gauges.humanRescuePct >= 30,
      extra: lang === 'en' ? `${snap.humanRescuePrompts}/${snap.humanPrompts}` : `${snap.humanRescuePrompts}/${snap.humanPrompts} 次`,
    },
    {
      label: lang === 'en' ? 'KV Cache' : 'Cache 命中',
      pct: snap.tokenBreakdown.cacheHitPct,
      fg: snap.tokenBreakdown.cacheHitPct >= 60 ? C.cyan : C.yellow,
      extra: `tot:${formatTokens(snap.tokenBreakdown.totalTokens)}`,
    },
  ]

  const body: Span[][] = []
  for (const r of rows) {
    const m = meterBar(r.pct, barW, '█', '░')
    body.push([
      { text: `${padWidth(r.label, 11)} `, fg: C.text },
      { text: m.filled, fg: r.fg, bold: r.bold },
      { text: m.empty, fg: C.line },
      { text: ` ${String(r.pct).padStart(3, ' ')}%  `, fg: C.pure, bold: true },
      { text: r.extra, fg: C.muted },
    ])
  }

  const sleepNote =
    snap.sleepPollCalls > 0
      ? lang === 'en'
        ? `sleep x${snap.sleepPollCalls} (~${formatTokens(snap.estimatedSleepWastedTokens)} wasted) · ctx ${formatTokens(snap.latestContextTokens)}`
        : `sleep 轮询 ${snap.sleepPollCalls} 次 (~${formatTokens(snap.estimatedSleepWastedTokens)} 浪费) · ctx ${formatTokens(snap.latestContextTokens)}`
      : lang === 'en'
        ? `goal auto ${snap.goalContinuations}x · commits ${snap.commits} · dirty ${snap.dirtyFiles}`
        : `goal续接 ${snap.goalContinuations} 次 · 提交 ${snap.commits} · 脏文件 ${snap.dirtyFiles}`
  body.push([
    { text: '· ', fg: C.muted },
    { text: sleepNote, fg: snap.sleepPollCalls >= 2 ? C.yellow : C.muted, bold: snap.sleepPollCalls >= 2 },
  ])

  return makeSection(width, height, '◫', lang === 'en' ? 'Gate & Cache Health' : '门禁与缓存健康', body, C.cyan)
}

function buildLaneCard(lane: LaneState, snap: WatchSnapshot, width: number, height: number, opts: TuiRenderOptions, lang: UiLang): string[] {
  const loc = localizeLane(lane, snap, lang)
  const badge = laneBadge(lane.status, opts.animTick, opts.animate, lang)
  const barW = Math.max(8, width - 10)
  const m = meterBar(lane.progressPct, barW, '█', '░')
  const fillFg = lane.status === 'error' ? C.red : lane.status === 'warn' ? C.yellow : lane.status === 'done' ? C.green : C.cyan

  const body: Span[][] = [
    lane.id === 'main'
      ? [
          { text: `${resolveHarnessBrand(snap.host).glyph} `, fg: rgbFg(resolveHarnessBrand(snap.host).fgRgb), bold: true },
          { text: `${resolveModelBrand(snap.model).glyph} `, fg: rgbFg(resolveModelBrand(snap.model).fgRgb), bold: true },
          { text: loc.role, fg: C.title, bold: true },
        ]
      : [{ text: loc.role, fg: C.title, bold: true }],
    [{ text: `$ ${loc.action}`, fg: C.text }],
  ]
  if (lane.id === 'reviewer' && snap.reviewers.length > 1 && height >= 7) {
    const seats = snap.reviewers
      .slice(-3)
      .map(r => `${r.agentId.replace('agent-', 'a')}:${r.status === 'running' ? 'run' : 'ok'}`)
      .join(' ')
    body.push([{ text: seats, fg: C.purple }])
  }
  body.push([
    { text: m.filled, fg: fillFg, bold: true },
    { text: m.empty, fg: C.line },
    { text: ` ${String(lane.progressPct).padStart(2, ' ')}%`, fg: C.title },
  ])
  body.push([{ text: badge.text, fg: badge.fg, bold: badge.bold }, { text: ` · ${loc.detail}`, fg: C.muted }])
  return makeSection(width, height, '◧', loc.label, body, fillFg)
}

function buildLanesRow(
  snap: WatchSnapshot,
  width: number,
  height: number,
  opts: TuiRenderOptions,
  lang: UiLang,
  leftOffset0: number,
  topRow1: number,
  hits: HitRegion[],
): string[] {
  const w1 = Math.floor((width - 2) / 3)
  const w2 = Math.floor((width - 2) / 3)
  const w3 = width - 2 - w1 - w2
  const c1 = buildLaneCard(snap.lanes[0], snap, w1, height, opts, lang)
  const c2 = buildLaneCard(snap.lanes[1], snap, w2, height, opts, lang)
  const c3 = buildLaneCard(snap.lanes[2], snap, w3, height, opts, lang)

  const x1 = leftOffset0 + 1
  const x2 = x1 + w1 + 1
  const x3 = x2 + w2 + 1
  hits.push({ x1, y1: topRow1, x2: x1 + w1 - 1, y2: topRow1 + height - 1, action: 'inspect_main' })
  hits.push({ x1: x2, y1: topRow1, x2: x2 + w2 - 1, y2: topRow1 + height - 1, action: 'inspect_l4' })
  hits.push({ x1: x3, y1: topRow1, x2: x3 + w3 - 1, y2: topRow1 + height - 1, action: 'inspect_reviewer' })

  return hStack(hStack(c1, c2, 1), c3, 1)
}

function buildLogsBox(snap: WatchSnapshot, width: number, height: number, lang: UiLang, scrollOffset: number): string[] {
  const logLinesCount = Math.max(2, height - 2)
  const clampedOffset = Math.max(0, Math.min(Math.max(0, snap.logs.length - logLinesCount), scrollOffset))
  const endIdx = Math.max(0, snap.logs.length - clampedOffset)
  const startIdx = Math.max(0, endIdx - logLinesCount)
  const visibleLogs = snap.logs.slice(startIdx, endIdx)

  const logBody: Span[][] = visibleLogs.map(l => {
    const d = new Date(l.ts)
    const hhmm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
    const fg = l.level === 'crit' ? C.red : l.level === 'warn' ? C.yellow : l.level === 'ok' ? C.green : C.text
    return [
      { text: `${hhmm} `, fg: C.muted },
      { text: `${padWidth(l.actor, 7)} `, fg: C.cyan, bold: true },
      { text: l.text, fg, bold: l.level === 'crit' },
    ]
  })
  const scrollBadge = clampedOffset > 0 ? ` [+${clampedOffset}]` : ''
  const logTitle =
    lang === 'en' ? `tail -f session.log · Scrollable Events${scrollBadge}` : `tail -f session.log · 滚轮可翻关键事件${scrollBadge}`
  return makeSection(width, height, '❊', logTitle, logBody, C.purple)
}

function buildBottomRow(
  snap: WatchSnapshot,
  width: number,
  height: number,
  lang: UiLang,
  scrollOffset: number,
): string[] {
  const leftW = Math.floor((width - 1) * 0.58)
  const rightW = width - 1 - leftW
  const leftBox = buildLogsBox(snap, leftW, height, lang, scrollOffset)

  const barW = Math.max(8, Math.min(18, rightW - 22))
  const rightBody: Span[][] = []
  for (const attr of snap.attribution) {
    const m = meterBar(attr.pct, barW, '█', '░')
    const fg = attr.id === 'governance' ? C.purple : attr.id === 'tests_l4' ? C.green : attr.id === 'reviewer' ? C.cyan : C.blue
    const label =
      lang === 'en'
        ? attr.id === 'coding'
          ? 'Read/Code'
          : attr.id === 'tests_l4'
            ? 'Test/L4'
            : attr.id === 'governance'
              ? 'RSI Gov'
              : 'Reviewer'
        : attr.label
    rightBody.push([
      { text: `${padWidth(label, 9)} `, fg: C.text },
      { text: m.filled, fg, bold: true },
      { text: m.empty, fg: C.line },
      { text: ` ${String(attr.pct).padStart(2, ' ')}%`, fg: C.title },
    ])
  }
  rightBody.push(
    lang === 'en'
      ? [
          { text: 'Catch: ', fg: C.muted },
          { text: `Unit:${snap.defectCatch.unitTest} `, fg: C.cyan },
          { text: `L4:${snap.defectCatch.l4Browser} `, fg: C.green },
          { text: `Rev:${snap.defectCatch.rsiReviewer} `, fg: C.purple },
          { text: `Resc:${snap.defectCatch.humanRescue}`, fg: snap.defectCatch.humanRescue > 0 ? C.red : C.muted },
        ]
      : [
          { text: '拦截层: ', fg: C.muted },
          { text: `单测${snap.defectCatch.unitTest} `, fg: C.cyan },
          { text: `L4:${snap.defectCatch.l4Browser} `, fg: C.green },
          { text: `独审:${snap.defectCatch.rsiReviewer} `, fg: C.purple },
          { text: `救火:${snap.defectCatch.humanRescue}`, fg: snap.defectCatch.humanRescue > 0 ? C.red : C.muted },
        ],
  )
  const attrTitle = lang === 'en' ? 'who sees what · Attribution & Catch' : 'who sees what · 归因与拦截'
  const rightBox = makeSection(rightW, height, '◈', attrTitle, rightBody, C.cyan)
  return hStack(leftBox, rightBox, 1)
}

function cellColor(cell: string): string {
  switch (cell) {
    case 'XX':
      return C.red
    case '<>':
      return C.purple
    case '##':
      return C.yellow
    case '==':
      return C.green
    case '||':
      return C.cyan
    default:
      return C.border
  }
}

function buildTimelineBox(snap: WatchSnapshot, width: number, height: number, lang: UiLang): string[] {
  const body: Span[][] = []
  const maxCells = Math.max(8, Math.floor((width - 14) / 2))
  for (const row of snap.timeline) {
    const spans: Span[] = [{ text: `${padWidth(row.label, 9)} `, fg: row.id === 'human' ? C.yellow : C.cyan, bold: true }]
    const slice = row.cells.slice(-maxCells)
    for (const c of slice) {
      spans.push({ text: c, fg: cellColor(c), bold: c === 'XX' || c === '<>' })
    }
    body.push(spans)
  }
  body.push(
    lang === 'en'
      ? [
          { text: 'Legend: ', fg: C.muted },
          { text: '<>Gate ', fg: C.purple, bold: true },
          { text: '##Edit ', fg: C.yellow },
          { text: '==Test/L4/Rev ', fg: C.green },
          { text: 'XXStall/Sleep/Rescue', fg: C.red, bold: true },
        ]
      : [
          { text: '图例: ', fg: C.muted },
          { text: '<>门禁/决策 ', fg: C.purple, bold: true },
          { text: '##改码 ', fg: C.yellow },
          { text: '==测试/L4/独审 ', fg: C.green },
          { text: 'XX停滞/sleep/救火', fg: C.red, bold: true },
        ],
  )
  const title = lang === 'en' ? 'session timeline · Full-Width Swimlane' : 'session timeline · 全宽会话泳道'
  return makeSection(width, height, '⇅', title, body, C.cyan)
}

function formatSignedDelta(n: number, formatter: (v: number) => string): string {
  const sign = n > 0 ? '+' : n < 0 ? '-' : ''
  return `${sign}${formatter(Math.abs(n))}`
}

function buildHostPresenceSpans(scan: MultiHostScanResult | null | undefined, lang: UiLang): Span[] {
  if (!scan) {
    return [{ text: lang === 'en' ? 'Hosts: pass --scan-hosts to inspect' : '多宿主: 传入 --scan-hosts 探测', fg: C.muted }]
  }
  const hosts: HostKind[] = ['kimi', 'claude', 'antigravity', 'codex']
  const spans: Span[] = [{ text: lang === 'en' ? 'Hosts: ' : '宿主: ', fg: C.muted }]
  for (let i = 0; i < hosts.length; i++) {
    const h = hosts[i]
    const list = scan.byHost[h] ?? []
    const active = list.filter(s => s.active).length
    const isSel = scan.selectedHost === h
    spans.push({
      text: `${h}:${list.length}${active > 0 ? '*' : ''}`,
      fg: isSel ? C.cyan : list.length > 0 ? C.green : C.muted,
      bold: isSel || active > 0,
    })
    if (i < hosts.length - 1) spans.push({ text: ' ', fg: C.muted })
  }
  return spans
}

function buildCostView(snap: WatchSnapshot, cols: number, bodyRows: number, lang: UiLang, opts: TuiRenderOptions): string[] {
  const topH = Math.max(9, Math.floor(bodyRows * 0.56))
  const bottomH = Math.max(7, bodyRows - topH)
  const leftW = Math.floor((cols - 1) * 0.5)
  const rightW = cols - 1 - leftW

  const tb = snap.tokenBreakdown
  const revMB = snap.reviewers.reduce((acc, r) => acc + r.bytes, 0) / 1_000_000
  const leftBody: Span[][] =
    lang === 'en'
      ? [
          [{ text: 'Uncached Input  : ', fg: C.muted }, { text: formatTokens(tb.inputUncached), fg: C.yellow, bold: true }],
          [
            { text: 'KV Cache Read   : ', fg: C.muted },
            { text: `${formatTokens(tb.inputCacheRead)} `, fg: C.green, bold: true },
            { text: `(${tb.cacheHitPct}% hit)`, fg: C.cyan },
          ],
          [{ text: 'Cache Creation  : ', fg: C.muted }, { text: formatTokens(tb.inputCacheCreation), fg: C.blue }],
          [{ text: 'Output Tokens   : ', fg: C.muted }, { text: formatTokens(tb.outputTokens), fg: C.purple }],
          [{ text: 'Total Accounted : ', fg: C.muted }, { text: formatTokens(tb.totalTokens), fg: C.title, bold: true }],
          [],
          [
            { text: 'Sleep Poll Waste: ', fg: C.muted },
            { text: `~${formatTokens(snap.estimatedSleepWastedTokens)} (${snap.sleepPollCalls}x)`, fg: snap.sleepPollCalls > 0 ? C.red : C.green, bold: true },
          ],
          [
            { text: 'Reviewer Reads  : ', fg: C.muted },
            { text: `${revMB.toFixed(2)} MB (${snap.defectCatch.rsiReviewer} seats)`, fg: revMB > 2 ? C.yellow : C.cyan },
          ],
          [
            { text: 'Peak Ctx/Compact: ', fg: C.muted },
            {
              text: `${formatTokens(snap.peakContextTokens)} (${snap.compactionCount}x compacts)`,
              fg: snap.compactionCount >= 2 ? C.yellow : C.cyan,
            },
          ],
          [
            { text: 'Coord Polls     : ', fg: C.muted },
            { text: `${snap.coordPollCalls}x`, fg: snap.coordPollCalls >= 12 ? C.yellow : C.green },
          ],
        ]
      : [
          [{ text: '未命中缓存输入  : ', fg: C.muted }, { text: formatTokens(tb.inputUncached), fg: C.yellow, bold: true }],
          [
            { text: 'KV Cache 命中读取: ', fg: C.muted },
            { text: `${formatTokens(tb.inputCacheRead)} `, fg: C.green, bold: true },
            { text: `(${tb.cacheHitPct}% 命中率)`, fg: C.cyan },
          ],
          [{ text: 'Cache 创建写入  : ', fg: C.muted }, { text: formatTokens(tb.inputCacheCreation), fg: C.blue }],
          [{ text: '输出 Output     : ', fg: C.muted }, { text: formatTokens(tb.outputTokens), fg: C.purple }],
          [{ text: '累计总计费 Token: ', fg: C.muted }, { text: formatTokens(tb.totalTokens), fg: C.title, bold: true }],
          [],
          [
            { text: 'sleep 轮询空耗  : ', fg: C.muted },
            { text: `~${formatTokens(snap.estimatedSleepWastedTokens)} (${snap.sleepPollCalls} 次)`, fg: snap.sleepPollCalls > 0 ? C.red : C.green, bold: true },
          ],
          [
            { text: '独审子代理盲读  : ', fg: C.muted },
            { text: `${revMB.toFixed(2)} MB (${snap.defectCatch.rsiReviewer} 席)`, fg: revMB > 2 ? C.yellow : C.cyan },
          ],
          [
            { text: '峰值上下文/压缩 : ', fg: C.muted },
            {
              text: `${formatTokens(snap.peakContextTokens)} (${snap.compactionCount} 次压缩)`,
              fg: snap.compactionCount >= 2 ? C.yellow : C.cyan,
            },
          ],
          [
            { text: '编排状态轮询    : ', fg: C.muted },
            { text: `${snap.coordPollCalls} 次`, fg: snap.coordPollCalls >= 12 ? C.yellow : C.green },
          ],
        ]

  const trend = opts.dailyTrend
  if (trend && trend.bucketCount > 0) {
    const r = trend.rolling7d
    leftBody.push([])
    leftBody.push([
      { text: lang === 'en' ? `7d Rolling (${r.days}d): ` : `7日滚动 (${r.days}天): `, fg: C.cyan, bold: true },
      { text: `${formatTokens(r.tokens)} · $${r.totalCost.toFixed(2)} · ${Math.round(r.cacheHitRatio * 100)}% hit`, fg: C.text },
    ])
    leftBody.push([
      { text: lang === 'en' ? '7d Gates        : ' : '7日门禁统计     : ', fg: C.muted },
      { text: `pass=${r.passCount} fail=${r.failCount} unv=${r.unverifiableCount}`, fg: r.failCount > 0 ? C.yellow : C.green },
    ])
    if (trend.comparisons.length > 0) {
      const cmp = trend.comparisons[trend.comparisons.length - 1]
      const bShort = cmp.baselineBundle.slice(0, 7)
      const cShort = cmp.candidateBundle.slice(0, 7)
      leftBody.push([
        { text: lang === 'en' ? 'Bundle Delta    : ' : 'Bundle 对比变化 : ', fg: C.purple },
        {
          text: `${bShort}->${cShort} tok:${formatSignedDelta(cmp.tokensDelta, formatTokens)} pass:${formatSignedDelta(Math.round(cmp.passRateDelta * 100), v => `${v}%`)}`,
          fg: cmp.passRateDelta >= 0 ? C.green : C.yellow,
          bold: cmp.passRateDelta > 0,
        },
      ])
    } else if (trend.cohorts.length > 0) {
      const c = trend.cohorts[0]
      leftBody.push([
        { text: lang === 'en' ? 'Bundle Cohort   : ' : '当前 Bundle 队列: ', fg: C.purple },
        { text: `${c.bundle_sha256.slice(0, 8)} · ${c.sessionCount}s · pass=${Math.round(c.passRate * 100)}%`, fg: C.text },
      ])
    }
  } else {
    leftBody.push([])
    leftBody.push([
      { text: lang === 'en' ? '7d Rolling      : ' : '7日滚动         : ', fg: C.muted },
      { text: lang === 'en' ? 'no persisted samples' : '暂无日度持久化样本', fg: C.muted },
    ])
  }

  const dc = snap.defectCatch
  const maxFunnel = Math.max(1, dc.weighPreCheck, dc.unitTest, dc.l4Browser, dc.rsiReviewer, dc.humanRescue)
  const barW = Math.max(8, Math.min(20, rightW - 26))
  const funnelRows: Array<{ label: string; count: number; fg: string; bold?: boolean }> = [
    { label: lang === 'en' ? '1.Weigh Gate' : '1.前置权衡', count: dc.weighPreCheck, fg: C.purple },
    { label: lang === 'en' ? '2.Unit Catch' : '2.单测拦截', count: dc.unitTest, fg: C.cyan },
    { label: lang === 'en' ? '3.L4 FixLoop' : '3.L4真机修', count: dc.l4Browser, fg: C.green },
    { label: lang === 'en' ? '4.Reviewer' : '4.独审席位', count: dc.rsiReviewer, fg: C.blue },
    { label: lang === 'en' ? '5.Rescue' : '5.人工救火', count: dc.humanRescue, fg: dc.humanRescue > 0 ? C.red : C.muted, bold: dc.humanRescue > 0 },
  ]
  const rightBody: Span[][] = funnelRows.map(r => {
    const pct = Math.round((r.count / maxFunnel) * 100)
    const m = meterBar(pct, barW, '█', '░')
    return [
      { text: `${padWidth(r.label, 12)} `, fg: C.text },
      { text: m.filled, fg: r.fg, bold: r.bold },
      { text: m.empty, fg: C.line },
      { text: ` ${String(r.count).padStart(2, ' ')}`, fg: C.title },
    ]
  })
  rightBody.push([])
  rightBody.push([
    { text: lang === 'en' ? 'Goal: shift catches left to 1-4' : '目标: 把拦截左移到 1-4 层，压低第 5 层', fg: C.muted },
  ])
  rightBody.push([])
  rightBody.push(buildHostPresenceSpans(opts.hostScan, lang))
  if (opts.hostScan?.selectedSession) {
    const sel = opts.hostScan.selectedSession
    rightBody.push([
      { text: lang === 'en' ? 'Selected: ' : '主选会话: ', fg: C.muted },
      { text: sliceWidth(`${sel.host} · ${sel.title} (${sel.status})`, Math.max(12, rightW - 14)), fg: C.cyan },
    ])
  }

  const topLeft = makeSection(leftW, topH, '◫', lang === 'en' ? 'TOKEN & KV CACHE BREAKDOWN' : 'TOKEN 与 KV CACHE 真实构成', leftBody, C.cyan)
  const topRight = makeSection(rightW, topH, '◉', lang === 'en' ? 'DEFECT CATCH FUNNEL & HOSTS' : '缺陷拦截漏斗与多宿主', rightBody, C.green)
  return [...hStack(topLeft, topRight, 1), ...buildTimelineBox(snap, cols, bottomH, lang)]
}

function buildRetroView(
  snap: WatchSnapshot,
  cols: number,
  bodyRows: number,
  lang: UiLang,
  topRow1: number,
  hits: HitRegion[],
  opts: TuiRenderOptions,
): string[] {
  const leftW = Math.floor((cols - 1) * 0.56)
  const rightW = cols - 1 - leftW
  const leftInner = Math.max(16, leftW - 2)
  const rightInner = Math.max(16, rightW - 2)

  const leftBody: Span[][] = []
  if (snap.ai) {
    const riskFg = snap.ai.driftRisk === 'high' ? C.red : snap.ai.driftRisk === 'medium' ? C.yellow : C.green
    leftBody.push([
      { text: `${snap.ai.model} `, fg: C.cyan, bold: true },
      { text: `· ${snap.ai.intentClass} · `, fg: C.title },
      { text: `drift:${snap.ai.driftRisk}`, fg: riskFg, bold: true },
      { text: ` (${snap.ai.latencyMs}ms)`, fg: C.muted },
    ])
    leftBody.push([])
    for (const dl of wrapWidth(snap.ai.diagnosis, leftInner, 4)) {
      leftBody.push([{ text: dl, fg: C.text }])
    }
    leftBody.push([])
    leftBody.push([{ text: lang === 'en' ? 'Kit Recommendations:' : 'RSI Kit 改进建议:', fg: C.green, bold: true }])
    for (const rec of snap.ai.kitRecommendations) {
      for (const rl of wrapWidth(`› ${rec}`, leftInner, 3)) {
        leftBody.push([{ text: rl, fg: C.green }])
      }
    }
  } else {
    leftBody.push([{ text: lang === 'en' ? 'No AI retro yet. Press [R] for qwen4-local deep retro.' : '尚未生成深度复盘。按 [R] 调用 qwen4-local 深度分析。', fg: C.yellow }])
  }
  leftBody.push([])
  leftBody.push([{ text: lang === 'en' ? 'Unmet Gates / Alerts:' : '当前门禁缺口 / 反模式:', fg: C.purple, bold: true }])
  for (const ck of snap.auditorChecks.filter(c => c.status !== 'pass')) {
    const loc = localizeGate(ck, snap, lang)
    leftBody.push([{ text: `· ${loc.label}: ${loc.detail}`, fg: C.yellow }])
  }
  for (const a of snap.alerts.slice(0, 3)) {
    leftBody.push([{ text: `! ${localizeAlert(a, lang)}`, fg: a.severity === 'crit' ? C.red : C.yellow, bold: a.severity === 'crit' }])
  }
  const exportBtnText = lang === 'en' ? '[E] Export Retro Draft (.git/rsi-retro-draft.md)' : '[E] 导出复盘草稿 (.git/rsi-retro-draft.md)'
  const exportIdx = leftBody.length
  leftBody.push([{ text: exportBtnText, fg: C.cyan, bold: true }])
  if (exportIdx < bodyRows - 1) {
    hits.push({ x1: 1, y1: topRow1 + 1 + exportIdx, x2: leftW, y2: topRow1 + 1 + exportIdx, action: 'export_retro' })
  }

  const rightBody: Span[][] = []
  rightBody.push([
    { text: lang === 'en' ? `Dirty Files: ${snap.dirtyFiles} ` : `工作区脏文件: ${snap.dirtyFiles} `, fg: snap.dirtyFiles >= 10 ? C.yellow : C.green, bold: true },
    { text: lang === 'en' ? `· Commits: ${snap.commits}` : `· 提交: ${snap.commits}`, fg: C.muted },
  ])
  rightBody.push([
    { text: lang === 'en' ? `Ledger: ${snap.ledgerExists ? `ok (${snap.ledgerRuns})` : 'missing'}` : `观测账本: ${snap.ledgerExists ? `已建 (${snap.ledgerRuns})` : '缺失'}`, fg: snap.ledgerExists ? C.green : C.yellow },
    { text: ` · lock:${snap.lockMatches ? 'ok' : 'drift'}`, fg: snap.lockMatches ? C.muted : C.yellow },
  ])
  rightBody.push([])
  rightBody.push([{ text: lang === 'en' ? 'Dirty Groups (Slice Candidates):' : '按目录/意图聚合（切片参考）:', fg: C.cyan, bold: true }])
  if (snap.dirtyGroups.length > 0) {
    for (const g of snap.dirtyGroups.slice(0, Math.max(3, bodyRows - 12))) {
      const line = `${padWidth(g.area, 22)} ${String(g.count).padStart(3, ' ')}  ${g.samples.join(', ')}`
      rightBody.push([{ text: sliceWidth(line, rightInner), fg: C.text }])
    }
  } else {
    rightBody.push([{ text: lang === 'en' ? 'Working tree clean.' : '工作区干净。', fg: C.green }])
  }
  rightBody.push([])
  rightBody.push(buildHostPresenceSpans(opts.hostScan, lang))
  if (opts.dailyTrend && opts.dailyTrend.bucketCount > 0) {
    const r = opts.dailyTrend.rolling7d
    rightBody.push([
      { text: lang === 'en' ? '7d Cohort: ' : '7日队列: ', fg: C.cyan },
      { text: `${r.sessionCount}s · ${formatTokens(r.tokens)} · $${r.totalCost.toFixed(2)}`, fg: C.text },
    ])
    if (opts.dailyTrend.comparisons.length > 0) {
      const cmp = opts.dailyTrend.comparisons[opts.dailyTrend.comparisons.length - 1]
      rightBody.push([
        { text: lang === 'en' ? 'Delta: ' : '版本变化: ', fg: C.purple },
        {
          text: `${cmp.baselineBundle.slice(0, 7)}->${cmp.candidateBundle.slice(0, 7)} pass:${formatSignedDelta(Math.round(cmp.passRateDelta * 100), v => `${v}%`)} tok:${formatSignedDelta(cmp.tokensDelta, formatTokens)}`,
          fg: cmp.passRateDelta >= 0 ? C.green : C.yellow,
        },
      ])
    }
  }

  const leftBox = makeSection(leftW, bodyRows, '◪', lang === 'en' ? 'AI DEEP RETRO & KIT ACTIONS' : 'AI 深度复盘与 Kit 调优', leftBody, C.purple)
  const rightBox = makeSection(rightW, bodyRows, '◫', lang === 'en' ? 'DIRTY TREE SLICE GROUPS' : '工作区脏文件切片分组', rightBody, C.blue)
  return hStack(leftBox, rightBox, 1)
}

function buildOverlayBox(
  snap: WatchSnapshot,
  overlay: Exclude<OverlayTarget, null>,
  boxW: number,
  boxH: number,
  lang: UiLang,
): { title: string; box: string[]; color: string } {
  const inner = Math.max(16, boxW - 4)
  const body: Span[][] = []
  let title = ''
  let color: string = C.borderAccent

  if (overlay === 'ai') {
    title = lang === 'en' ? 'AI SEMANTIC JUDGE · FULL DETAIL' : 'AI 语义判读 · 完整详情'
    color = C.borderPurple
    if (snap.ai) {
      body.push([
        { text: `${snap.ai.backend} / ${snap.ai.model} `, fg: C.cyan, bold: true },
        { text: `· ${snap.ai.intentClass} · drift:${snap.ai.driftRisk} (${snap.ai.latencyMs}ms)`, fg: C.text },
      ])
      body.push([])
      for (const l of wrapWidth(snap.ai.diagnosis, inner, 4)) body.push([{ text: l, fg: C.text }])
      body.push([])
      body.push([{ text: lang === 'en' ? 'Recommendations:' : '可执行建议:', fg: C.green, bold: true }])
      for (const rec of snap.ai.kitRecommendations) {
        for (const l of wrapWidth(`› ${rec}`, inner, 3)) body.push([{ text: l, fg: C.green }])
      }
      if (snap.ai.error) body.push([{ text: `Error: ${snap.ai.error}`, fg: C.red, bold: true }])
    } else {
      body.push([{ text: lang === 'en' ? 'No AI assessment yet. Press [A] or [R].' : '暂无 AI 判读，按 [A] 或 [R] 触发。', fg: C.yellow }])
    }
  } else if (overlay === 'alerts') {
    title = lang === 'en' ? `ALL ALERTS (${snap.alerts.length})` : `全部反模式告警 (${snap.alerts.length})`
    color = C.borderRed
    if (snap.alerts.length === 0) {
      body.push([{ text: lang === 'en' ? 'No alerts.' : '当前无告警。', fg: C.green }])
    } else {
      for (const a of snap.alerts) {
        for (const l of wrapWidth(`[${a.severity.toUpperCase()}] ${localizeAlert(a, lang)}`, inner, 2)) {
          body.push([{ text: l, fg: a.severity === 'crit' ? C.red : C.yellow, bold: a.severity === 'crit' }])
        }
      }
    }
  } else if (overlay === 'lane_reviewer') {
    title = lang === 'en' ? 'RSI-REVIEWER SEATS DETAIL' : 'RSI-REVIEWER 独审席位详情'
    color = C.borderPurple
    if (snap.reviewers.length === 0) {
      body.push([{ text: lang === 'en' ? 'No reviewer subagents dispatched yet.' : '尚未派发只读独审子代理。', fg: C.yellow }])
    } else {
      for (const r of snap.reviewers) {
        body.push([
          { text: `${padWidth(r.agentId, 11)} `, fg: C.cyan, bold: true },
          { text: `${padWidth(r.status, 8)} `, fg: r.status === 'running' ? C.cyan : C.green },
          { text: `${(r.bytes / 1024).toFixed(0)} KB · ${r.durationSec}s`, fg: C.text },
        ])
      }
    }
  } else if (overlay === 'lane_main') {
    title = lang === 'en' ? 'MAIN CODER LANE DETAIL' : '主开发车道详情'
    color = C.borderAccent
    body.push([{ text: `Model: ${snap.model} · Turn ${snap.activeTurnId}.${snap.currentStep}`, fg: C.cyan }])
    body.push([{ text: `Writes: ${snap.writeCalls} · Tests: ${snap.testRuns} · Unit Catches: ${snap.defectCatch.unitTest}`, fg: C.text }])
    body.push([{ text: `Dirty files (${snap.dirtyFiles}): ${snap.dirtySamples.join(', ') || 'none'}`, fg: C.yellow }])
  } else {
    title = lang === 'en' ? 'L4 / EVAL-ULTRA DETAIL' : 'L4 真机与门禁详情'
    color = C.borderGreen
    body.push([{ text: `Browser Calls: ${snap.l4BrowserCalls} · L4 Fix Cycles: ${snap.defectCatch.l4Browser}`, fg: C.green }])
    body.push([{ text: `Eval-Ultra Packs: ${snap.evalUltraCalls}`, fg: C.cyan }])
    body.push([{ text: `Last Action: ${snap.lanes[1].currentAction}`, fg: C.text }])
  }

  while (body.length < boxH - 3) body.push([])
  body.length = Math.max(0, boxH - 3)
  body.push([{ text: lang === 'en' ? '[Esc / Click here] Close Overlay' : '[Esc / 点击此处] 关闭详情浮层', fg: C.muted }])
  return { title, box: makeModalBox(boxW, boxH, [{ text: title, fg: C.title, bold: true }], body, color), color }
}

export function renderTuiLayout(snap: WatchSnapshot, opts: TuiRenderOptions): { frame: string; hits: HitRegion[] } {
  const cols = Math.max(72, opts.cols)
  const rows = Math.max(22, opts.rows)
  const lang: UiLang = opts.lang === 'zh' ? 'zh' : 'en'
  const view: TuiViewMode = opts.view ?? 'ops'
  const scope: WindowScope = opts.windowScope ?? snap.windowScope ?? 'all'
  const scrollOffset = opts.logScrollOffset ?? 0
  const hits: HitRegion[] = []

  const header = buildHeader(snap, cols, rows, opts, lang, view, scope, hits)
  const bodyTopRow1 = header.length + 1
  const bodyRows = rows - header.length - 1
  const out: string[] = [...header]

  if (view === 'cost') {
    out.push(...buildCostView(snap, cols, bodyRows, lang, opts))
  } else if (view === 'retro') {
    out.push(...buildRetroView(snap, cols, bodyRows, lang, bodyTopRow1, hits, opts))
  } else if (rows >= 36 && cols >= 96) {
    // Full 6-panel dashboard matching initial topology: top (auditor + health/lanes), middle (timeline), bottom (log + attribution)
    const leftW = Math.min(38, Math.max(30, Math.floor(cols * 0.34)))
    const rightW = cols - leftW - 1
    const healthH = 8
    const lanesH = 7
    const auditorH = healthH + lanesH
    const leftCol = buildAuditorColumn(snap, leftW, auditorH, opts, lang, bodyTopRow1, hits)
    const healthBox = buildHealthBox(snap, rightW, healthH, lang)
    const lanesBox = buildLanesRow(snap, rightW, lanesH, opts, lang, leftW + 1, bodyTopRow1 + healthH, hits)
    const topCombined = hStack(leftCol, [...healthBox, ...lanesBox], 1)

    const remaining = Math.max(12, bodyRows - topCombined.length)
    const timelineH = Math.min(8, Math.max(6, Math.floor(remaining * 0.45)))
    const bottomH = Math.max(6, remaining - timelineH)
    const timelineBox = buildTimelineBox(snap, cols, timelineH, lang)
    const bottomBox = buildBottomRow(snap, cols, bottomH, lang, scrollOffset)
    out.push(...topCombined.slice(0, Math.max(0, bodyRows - timelineH - bottomH)), ...timelineBox, ...bottomBox)
  } else if (cols >= 92 && bodyRows >= 18) {
    const topH = Math.max(12, Math.min(18, Math.floor(bodyRows * 0.62)))
    const bottomH = Math.max(6, bodyRows - topH)
    const leftW = Math.min(40, Math.max(30, Math.floor(cols * 0.36)))
    const rightW = cols - leftW - 1
    const healthH = Math.min(9, Math.max(7, Math.floor(topH * 0.52)))
    const lanesH = Math.max(6, topH - healthH)

    const leftCol = buildAuditorColumn(snap, leftW, healthH + lanesH, opts, lang, bodyTopRow1, hits)
    const healthBox = buildHealthBox(snap, rightW, healthH, lang)
    const lanesBox = buildLanesRow(snap, rightW, lanesH, opts, lang, leftW + 1, bodyTopRow1 + healthH, hits)
    const topCombined = hStack(leftCol, [...healthBox, ...lanesBox], 1)
    const bottomBox = buildBottomRow(snap, cols, bottomH, lang, scrollOffset)
    out.push(...topCombined.slice(0, topH), ...bottomBox)
  } else if (opts.compactView === 'timeline') {
    const timelineH = Math.min(9, Math.max(7, Math.floor(bodyRows * 0.48)))
    const bottomH = Math.max(6, bodyRows - timelineH)
    out.push(...buildTimelineBox(snap, cols, timelineH, lang), ...buildBottomRow(snap, cols, bottomH, lang, scrollOffset))
  } else {
    const leftW = Math.min(36, Math.max(28, Math.floor(cols * 0.4)))
    const rightW = cols - leftW - 1
    const healthH = Math.min(8, Math.max(6, bodyRows - 6))
    const lanesH = Math.max(6, bodyRows - healthH)
    const leftCol = buildAuditorColumn(snap, leftW, healthH + lanesH, opts, lang, bodyTopRow1, hits)
    const rightCol = [
      ...buildHealthBox(snap, rightW, healthH, lang),
      ...buildLanesRow(snap, rightW, lanesH, opts, lang, leftW + 1, bodyTopRow1 + healthH, hits),
    ]
    out.push(...hStack(leftCol, rightCol, 1).slice(0, bodyRows))
  }

  while (out.length < rows - 1) out.push(' '.repeat(cols))
  out.length = rows - 1

  if (opts.overlay) {
    const boxW = Math.min(cols - 6, 76)
    const boxH = Math.min(rows - 6, 16)
    const startRow0 = Math.max(1, Math.floor((rows - boxH) / 2))
    const leftPad = Math.max(0, Math.floor((cols - boxW) / 2))
    const rightPad = Math.max(0, cols - boxW - leftPad)
    const { box } = buildOverlayBox(snap, opts.overlay, boxW, boxH, lang)
    for (let i = 0; i < box.length && startRow0 + i < rows - 1; i++) {
      out[startRow0 + i] = `${' '.repeat(leftPad)}${box[i]}${' '.repeat(rightPad)}`
    }
    hits.push({ x1: 1, y1: 2, x2: cols, y2: rows - 1, action: 'close_overlay' })
  }

  const sep = cols >= 104 ? ' · ' : ' '
  const aiChip = opts.aiPending
    ? '[AI:..]'
    : snap.ai
      ? `[AI:${(snap.ai.model.split('/').pop() ?? snap.ai.model).slice(0, 10)}]`
      : opts.aiEnabled
        ? lang === 'en'
          ? '[AI:Auto]'
          : '[AI:自动]'
        : lang === 'en'
          ? '[AI:OFF]'
          : '[AI:关]'
  const winChip = windowChipText(scope, lang)
  const langChip = lang === 'en' ? '[EN|ZH]' : '[中|EN]'

  const footerSpans: Span[] =
    lang === 'en'
      ? [
          { text: ' ', fg: C.muted },
          { text: '[1]Ops', fg: view === 'ops' ? C.tabActiveFg : C.cyan, bg: view === 'ops' ? C.tabActiveBg : undefined, bold: view === 'ops', action: 'view_ops' },
          { text: sep, fg: C.line },
          { text: '[2]Cost', fg: view === 'cost' ? C.tabActiveFg : C.cyan, bg: view === 'cost' ? C.tabActiveBg : undefined, bold: view === 'cost', action: 'view_cost' },
          { text: sep, fg: C.line },
          { text: '[3]Retro', fg: view === 'retro' ? C.tabActiveFg : C.cyan, bg: view === 'retro' ? C.tabActiveBg : undefined, bold: view === 'retro', action: 'view_retro' },
          { text: sep, fg: C.line },
          { text: winChip, fg: C.yellow, action: 'cycle_window' },
          { text: sep, fg: C.line },
          { text: aiChip, fg: snap.ai || opts.aiPending ? C.purple : C.muted, action: 'trigger_ai' },
          { text: sep, fg: C.line },
          { text: '[R]Deep', fg: C.blue, action: 'trigger_deep' },
          { text: sep, fg: C.line },
          { text: '[E]Export', fg: C.green, action: 'export_retro' },
          { text: sep, fg: C.line },
          { text: langChip, fg: C.cyan, action: 'toggle_lang' },
          { text: sep, fg: C.line },
          { text: '[Q]Quit', fg: C.red, action: 'quit' },
        ]
      : [
          { text: ' ', fg: C.muted },
          { text: '[1]盯盘', fg: view === 'ops' ? C.tabActiveFg : C.cyan, bg: view === 'ops' ? C.tabActiveBg : undefined, bold: view === 'ops', action: 'view_ops' },
          { text: sep, fg: C.line },
          { text: '[2]成本', fg: view === 'cost' ? C.tabActiveFg : C.cyan, bg: view === 'cost' ? C.tabActiveBg : undefined, bold: view === 'cost', action: 'view_cost' },
          { text: sep, fg: C.line },
          { text: '[3]复盘', fg: view === 'retro' ? C.tabActiveFg : C.cyan, bg: view === 'retro' ? C.tabActiveBg : undefined, bold: view === 'retro', action: 'view_retro' },
          { text: sep, fg: C.line },
          { text: winChip, fg: C.yellow, action: 'cycle_window' },
          { text: sep, fg: C.line },
          { text: aiChip, fg: snap.ai || opts.aiPending ? C.purple : C.muted, action: 'trigger_ai' },
          { text: sep, fg: C.line },
          { text: '[R]深度', fg: C.blue, action: 'trigger_deep' },
          { text: sep, fg: C.line },
          { text: '[E]导出', fg: C.green, action: 'export_retro' },
          { text: sep, fg: C.line },
          { text: langChip, fg: C.cyan, action: 'toggle_lang' },
          { text: sep, fg: C.line },
          { text: '[Q]退出', fg: C.red, action: 'quit' },
        ]

  const footer = renderSpansWithHits(footerSpans, cols, rows, 0, hits)
  out.push(footer)
  const frame = out.map(line => (displayWidth(line) > cols ? sliceWidth(line, cols) : line)).join('\n')
  return { frame, hits }
}

export function renderTuiFrame(snap: WatchSnapshot, opts: TuiRenderOptions): string {
  return renderTuiLayout(snap, opts).frame
}
