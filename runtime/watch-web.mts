import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { DailyTrendSummary } from './watch-daily.mts'
import type { MultiHostScanResult } from './watch-hosts.mts'
import type { WatchSnapshot, WindowScope } from './watch-model.mts'
import type { UiLang } from './watch-tui.mts'

export type WebActionKind =
  | 'refresh'
  | 'trigger_ai'
  | 'trigger_deep'
  | 'export_retro'
  | 'cycle_window'
  | 'set_window'
  | 'set_lang'
  | 'toggle_pause'
  | 'select_session'

export type WebActionRequest = {
  action: WebActionKind
  value?: string
}

export type WebStatePayload = {
  snapshot: WatchSnapshot
  hostScan: MultiHostScanResult | null
  dailyTrend: DailyTrendSummary | null
  healthScore: number
  ui: {
    lang: UiLang
    windowScope: WindowScope
    aiEnabled: boolean
    aiPending: boolean
    paused: boolean
    statusNotice: string
    updatedAtIso: string
  }
}

export type WatchWebServerOptions = {
  host?: string
  port?: number
  getState: () => WebStatePayload
  onAction: (req: WebActionRequest) => Promise<{ ok: boolean; notice?: string; error?: string }> | { ok: boolean; notice?: string; error?: string }
}

export type WatchWebServerHandle = {
  readonly server: Server
  readonly host: string
  readonly port: number
  readonly url: string
  broadcast: () => void
  close: () => Promise<void>
}

export function computeWebHealthScore(snap: WatchSnapshot): number {
  let score = 100
  for (const ck of snap.auditorChecks) {
    if (ck.status === 'fail') score -= 24
    else if (ck.status === 'warn') score -= 12
    else if (ck.status === 'pending') score -= 4
  }
  score -= Math.min(20, snap.alerts.filter(a => a.severity === 'crit').length * 10)
  score -= Math.min(10, snap.alerts.filter(a => a.severity === 'warn').length * 5)
  score -= Math.min(15, snap.sleepPollCalls * 2)
  score -= Math.round(snap.gauges.humanRescuePct * 0.2)
  return Math.max(0, Math.min(100, Math.round(score)))
}

function readJsonBody(req: IncomingMessage, maxBytes = 64 * 1024): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0
    req.on('data', (chunk: Buffer) => {
      total += chunk.length
      if (total > maxBytes) {
        reject(new Error('payload too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({})
        return
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch {
        reject(new Error('invalid json'))
      }
    })
    req.on('error', reject)
  })
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const raw = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  })
  res.end(raw)
}

export function renderWatchWebHtml(): string {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark">
<title>RSI · macOS Liquid Glass Control Center</title>
<style>
:root {
  color-scheme: dark;
  /* Apple macOS 26 / iOS 26 Liquid Glass calibrated tokens */
  --bg-obsidian: #05060a;
  --glass-regular: rgba(28, 30, 38, 0.52);
  --glass-elevated: rgba(44, 47, 58, 0.46);
  --glass-card: rgba(255, 255, 255, 0.045);
  --glass-card-hover: rgba(255, 255, 255, 0.08);
  --glass-pill: rgba(255, 255, 255, 0.075);
  --glass-pill-active: rgba(255, 255, 255, 0.16);
  --glass-modal: rgba(20, 22, 30, 0.90);

  --rim-specular: inset 0 1px 0.5px rgba(255, 255, 255, 0.24), inset 0 0 0 0.5px rgba(255, 255, 255, 0.11);
  --rim-card: inset 0 1px 0 rgba(255, 255, 255, 0.14), inset 0 0 0 0.5px rgba(255, 255, 255, 0.07);
  --shadow-glass: 0 24px 56px rgba(0, 0, 0, 0.46), 0 2px 8px rgba(0, 0, 0, 0.24);
  --sep: rgba(255, 255, 255, 0.09);

  /* Apple Vibrancy label hierarchy */
  --label-1: rgba(255, 255, 255, 0.94);
  --label-2: rgba(235, 235, 245, 0.64);
  --label-3: rgba(235, 235, 245, 0.38);

  /* Authentic Apple System Colors (single primary blue + restrained semantic status) */
  --blue: #0A84FF;
  --blue-bright: #409CFF;
  --green: #30D158;
  --orange: #FF9F0A;
  --red: #FF453A;
  --indigo: #5E5CE6;
  --teal: #64D2FF;

  --r-panel: 22px;
  --r-card: 14px;
  --r-pill: 999px;
  --spring: cubic-bezier(0.22, 1.12, 0.36, 1);

  --scrollbar-thumb: rgba(255, 255, 255, 0.22);
  --scrollbar-track: transparent;
  --font-sans: -apple-system, BlinkMacSystemFont, "SF Pro Display", "SF Pro Text", "PingFang SC", "Hiragino Sans GB", sans-serif;
  --font-mono: ui-monospace, "SF Mono", Menlo, Monaco, Consolas, monospace;
  scrollbar-color: var(--scrollbar-thumb) var(--scrollbar-track);
  accent-color: var(--blue);
}

@media (prefers-reduced-transparency: reduce) {
  :root {
    --glass-regular: rgba(24, 26, 34, 0.92);
    --glass-elevated: rgba(34, 36, 46, 0.94);
    --glass-card: rgba(40, 43, 54, 0.90);
    --glass-modal: rgba(18, 20, 28, 0.98);
  }
}

@supports not (scrollbar-color: auto) {
  .scroller {
    scrollbar-width: auto;
  }
  .scroller::-webkit-scrollbar {
    width: 6px;
    height: 6px;
  }
  .scroller::-webkit-scrollbar-thumb {
    background: var(--scrollbar-thumb);
    border-radius: 999px;
  }
  .scroller::-webkit-scrollbar-track {
    background: transparent;
  }
}

*, *::before, *::after { box-sizing: border-box; }

html, body {
  margin: 0;
  padding: 0;
  height: 100%;
  background: var(--bg-obsidian);
  color: var(--label-1);
  font-family: var(--font-sans);
  font-size: 13px;
  line-height: 1.46;
  letter-spacing: -0.008em;
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
  overflow: hidden;
}

.mono {
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
  user-select: text;
}

/* ── Living macOS Sequoia / Tahoe Silk Aurora Wallpaper ────────────────── */
.wallpaper {
  position: fixed;
  inset: 0;
  z-index: 0;
  overflow: hidden;
  pointer-events: none;
  background: radial-gradient(120% 100% at 50% 0%, #0d1222 0%, #05060a 72%);
}

.orb {
  position: absolute;
  border-radius: 50%;
  filter: blur(95px);
  opacity: 0.42;
  will-change: transform;
}

.orb-1 {
  width: 680px; height: 520px;
  left: -8%; top: -14%;
  background: radial-gradient(circle, #1d4ed8 0%, #0284c7 48%, transparent 72%);
}

.orb-2 {
  width: 620px; height: 560px;
  right: -6%; top: -12%;
  background: radial-gradient(circle, #5b21b6 0%, #3730a3 52%, transparent 74%);
}

.orb-3 {
  width: 580px; height: 480px;
  left: 34%; bottom: -22%;
  background: radial-gradient(circle, #0f766e 0%, #1e3a8a 52%, transparent 74%);
  opacity: 0.34;
}

@media (prefers-reduced-motion: no-preference) {
  .orb-1 { animation: orbFloat1 26s ease-in-out infinite alternate; }
  .orb-2 { animation: orbFloat2 31s ease-in-out infinite alternate; }
  .orb-3 { animation: orbFloat3 28s ease-in-out infinite alternate; }
}

@keyframes orbFloat1 {
  0% { transform: translate3d(0, 0, 0) scale(1); }
  100% { transform: translate3d(55px, 34px, 0) scale(1.08); }
}
@keyframes orbFloat2 {
  0% { transform: translate3d(0, 0, 0) scale(1); }
  100% { transform: translate3d(-48px, 42px, 0) scale(1.06); }
}
@keyframes orbFloat3 {
  0% { transform: translate3d(0, 0, 0) scale(1); }
  100% { transform: translate3d(36px, -30px, 0) scale(1.09); }
}

/* ── App Shell ─────────────────────────────────────────────────────────── */
.app-shell {
  position: relative;
  z-index: 1;
  display: grid;
  grid-template-rows: auto auto minmax(0, 1fr);
  height: 100dvh;
  width: 100vw;
  padding: 12px 14px 14px;
  gap: 10px;
  overflow: hidden;
}

/* ── Floating Liquid Glass Topbar ──────────────────────────────────────── */
.topbar {
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  align-items: center;
  gap: 12px;
  padding: 8px 14px;
  border-radius: var(--r-pill);
  background: var(--glass-regular);
  backdrop-filter: blur(28px) saturate(185%);
  -webkit-backdrop-filter: blur(28px) saturate(185%);
  box-shadow: var(--rim-specular), 0 12px 32px rgba(0, 0, 0, 0.36);
  user-select: none;
}

.brand-group {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.traffic-lights {
  display: flex;
  align-items: center;
  gap: 6px;
  padding-right: 4px;
}

.tl {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  box-shadow: inset 0 1px 1px rgba(255, 255, 255, 0.35);
}
.tl-red { background: #ff5f57; }
.tl-yellow { background: #febc2e; }
.tl-green { background: #28c840; }

.brand-title {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
}

.brand-title strong {
  font-size: 13.5px;
  font-weight: 600;
  letter-spacing: -0.02em;
  color: var(--label-1);
  white-space: nowrap;
}

.brand-title span {
  font-size: 11.5px;
  color: var(--label-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* iOS 26 Segmented Glass Pill */
.nav-tabs {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 3px;
  border-radius: var(--r-pill);
  background: rgba(0, 0, 0, 0.24);
  box-shadow: inset 0 0 0 0.5px rgba(255, 255, 255, 0.09);
}

.nav-tab {
  appearance: none;
  border: none;
  background: transparent;
  color: var(--label-2);
  font-family: inherit;
  font-size: 12.5px;
  font-weight: 500;
  padding: 5px 15px;
  border-radius: var(--r-pill);
  cursor: pointer;
  transition: color 180ms ease, background-color 220ms var(--spring), box-shadow 220ms var(--spring), transform 140ms var(--spring);
}

.nav-tab:hover {
  color: var(--label-1);
}

.nav-tab:active {
  transform: scale(0.97);
}

.nav-tab[aria-selected="true"] {
  color: var(--label-1);
  background: var(--glass-pill-active);
  box-shadow: inset 0 1px 0.5px rgba(255, 255, 255, 0.28), 0 4px 12px rgba(0, 0, 0, 0.24);
}

.top-telemetry {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 7px;
}

.glass-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border-radius: var(--r-pill);
  background: var(--glass-pill);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.14), inset 0 0 0 0.5px rgba(255, 255, 255, 0.08);
  font-size: 11.5px;
  color: var(--label-1);
}

.pulse-dot {
  width: 6.5px;
  height: 6.5px;
  border-radius: 50%;
  background: var(--green);
  box-shadow: 0 0 8px rgba(48, 209, 88, 0.7);
}

@media (prefers-reduced-motion: no-preference) {
  .pulse-dot.live { animation: applePulse 2.4s ease-in-out infinite; }
}

@keyframes applePulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.45; transform: scale(0.84); }
}

/* Apple Glass Pill Buttons */
.btn {
  appearance: none;
  border: none;
  background: var(--glass-pill);
  color: var(--label-1);
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  padding: 5.5px 12px;
  border-radius: var(--r-pill);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.18), inset 0 0 0 0.5px rgba(255, 255, 255, 0.10);
  transition: background-color 180ms ease, box-shadow 180ms ease, transform 160ms var(--spring);
  user-select: none;
}

.btn:hover {
  background: rgba(255, 255, 255, 0.14);
  box-shadow: inset 0 1px 0.5px rgba(255, 255, 255, 0.28), inset 0 0 0 0.5px rgba(255, 255, 255, 0.16);
}

.btn:active {
  transform: scale(0.975);
}

.btn-primary {
  background: rgba(10, 132, 255, 0.88);
  color: #ffffff;
  box-shadow: inset 0 1px 0.5px rgba(255, 255, 255, 0.36), 0 6px 18px rgba(10, 132, 255, 0.32);
}

.btn-primary:hover {
  background: var(--blue-bright);
}

.btn-subtle-danger {
  background: rgba(255, 69, 58, 0.16);
  color: #ff9c96;
  box-shadow: inset 0 1px 0 rgba(255, 160, 154, 0.22), inset 0 0 0 0.5px rgba(255, 69, 58, 0.32);
}

.btn-subtle-danger:hover {
  background: rgba(255, 69, 58, 0.26);
}

/* ── Whisper DNA Helix Ribbon ──────────────────────────────────────────── */
.helix-strip {
  position: relative;
  height: 22px;
  border-radius: var(--r-pill);
  background: rgba(255, 255, 255, 0.03);
  box-shadow: inset 0 0 0 0.5px rgba(255, 255, 255, 0.07);
  overflow: hidden;
  user-select: none;
}

#dna-canvas {
  display: block;
  width: 100%;
  height: 100%;
}

.helix-banner-overlay {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 10px;
  pointer-events: none;
  font-size: 11px;
}

.banner-pill {
  pointer-events: auto;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 1.5px 10px;
  border-radius: var(--r-pill);
  background: rgba(18, 20, 28, 0.72);
  backdrop-filter: blur(12px);
  box-shadow: inset 0 0 0 0.5px rgba(255, 255, 255, 0.10);
  color: var(--label-2);
}

.banner-pill.ok { color: var(--green); }
.banner-pill.warn { color: var(--orange); }
.banner-pill.crit { color: var(--red); }

/* ── 3-Column Liquid Glass Control Center Grid ─────────────────────────── */
.workspace-grid {
  display: grid;
  grid-template-columns: 296px minmax(0, 1fr) 364px;
  gap: 12px;
  min-height: 0;
  overflow: hidden;
}

@media (max-width: 1200px) {
  .workspace-grid {
    grid-template-columns: 256px minmax(0, 1fr) 316px;
  }
}

@media (max-width: 960px) {
  html, body { overflow: auto; }
  .app-shell { height: auto; min-height: 100dvh; }
  .workspace-grid { grid-template-columns: 1fr; overflow: visible; }
}

.glass-panel {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 0;
  padding: 14px;
  border-radius: var(--r-panel);
  background: var(--glass-regular);
  backdrop-filter: blur(28px) saturate(185%);
  -webkit-backdrop-filter: blur(28px) saturate(185%);
  box-shadow: var(--rim-specular), var(--shadow-glass);
}

.col-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  user-select: none;
}

.col-title {
  font-size: 13.5px;
  font-weight: 600;
  letter-spacing: -0.018em;
  color: var(--label-1);
  margin: 0;
}

.col-title:focus { outline: none; }

.scroller {
  overflow-y: auto;
  min-height: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding-right: 2px;
  scrollbar-width: thin;
}

/* ── Concentric Glass Cards ────────────────────────────────────────────── */
.card {
  border-radius: var(--r-card);
  padding: 13px 14px;
  background: var(--glass-card);
  box-shadow: var(--rim-card);
  transition: background-color 180ms ease, box-shadow 200ms ease, transform 180ms var(--spring);
}

.card.interactive {
  cursor: pointer;
}

.card.interactive:hover {
  background: var(--glass-card-hover);
  box-shadow: inset 0 1px 0.5px rgba(255, 255, 255, 0.22), inset 0 0 0 0.5px rgba(255, 255, 255, 0.14);
}

.card.interactive:active {
  transform: scale(0.988);
}

.card.selected {
  background: rgba(10, 132, 255, 0.13);
  box-shadow: inset 0 1px 0.5px rgba(130, 195, 255, 0.34), inset 0 0 0 1px rgba(10, 132, 255, 0.48);
}

.badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: var(--r-pill);
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.015em;
  background: rgba(255, 255, 255, 0.08);
  color: var(--label-2);
  user-select: none;
}

.badge-green { background: rgba(48, 209, 88, 0.15); color: var(--green); }
.badge-orange { background: rgba(255, 159, 10, 0.16); color: var(--orange); }
.badge-red { background: rgba(255, 69, 58, 0.16); color: var(--red); }
.badge-blue { background: rgba(10, 132, 255, 0.18); color: #66b2ff; }
.badge-indigo { background: rgba(94, 92, 230, 0.18); color: #a5a4ff; }

/* ── Left Column: Session Fleet ────────────────────────────────────────── */
.filter-row {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  user-select: none;
}

.filter-pill {
  appearance: none;
  border: none;
  background: rgba(255, 255, 255, 0.055);
  color: var(--label-2);
  font-family: inherit;
  font-size: 11px;
  font-weight: 500;
  padding: 3.5px 9px;
  border-radius: var(--r-pill);
  cursor: pointer;
  transition: background-color 160ms ease, color 160ms ease;
}

.filter-pill:hover {
  background: rgba(255, 255, 255, 0.10);
  color: var(--label-1);
}

.filter-pill[aria-pressed="true"] {
  background: rgba(255, 255, 255, 0.18);
  color: var(--label-1);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.22);
}

.search-input {
  width: 100%;
  padding: 7px 12px;
  border-radius: var(--r-pill);
  border: none;
  background: rgba(0, 0, 0, 0.26);
  box-shadow: inset 0 0 0 0.5px rgba(255, 255, 255, 0.10);
  color: var(--label-1);
  font-family: inherit;
  font-size: 12px;
}

.search-input::placeholder { color: var(--label-3); }
.search-input:focus {
  outline: none;
  box-shadow: inset 0 0 0 1.5px rgba(10, 132, 255, 0.65);
}

.alert-callout {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 12px;
  border-radius: var(--r-card);
  background: rgba(255, 69, 58, 0.13);
  box-shadow: inset 0 1px 0 rgba(255, 160, 154, 0.20), inset 0 0 0 0.5px rgba(255, 69, 58, 0.28);
  color: #ffb4af;
  font-size: 12px;
}

.kv-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  font-size: 11.5px;
}

.kv-label { color: var(--label-3); }
.kv-val { color: var(--label-2); text-align: right; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

/* ── Center Column: Hero Health Ring + Pipeline + Lanes ────────────────── */
.hero-grid {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 16px;
  align-items: center;
}

.health-ring-wrap {
  position: relative;
  width: 68px;
  height: 68px;
  display: grid;
  place-items: center;
  flex-shrink: 0;
}

.health-ring-svg {
  width: 68px;
  height: 68px;
  transform: rotate(-90deg);
}

.health-ring-val {
  position: absolute;
  display: flex;
  flex-direction: column;
  align-items: center;
  line-height: 1.05;
}

.health-ring-val strong {
  font-size: 18px;
  font-weight: 700;
  letter-spacing: -0.03em;
}

.health-ring-val span {
  font-size: 9.5px;
  color: var(--label-3);
  text-transform: uppercase;
  letter-spacing: 0.05em;
}

.kpi-strip {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
  margin-top: 10px;
}

.kpi-tile {
  padding: 9px 11px;
  border-radius: 12px;
  background: rgba(0, 0, 0, 0.20);
  box-shadow: inset 0 0 0 0.5px rgba(255, 255, 255, 0.06);
}

.kpi-tile .k-lbl { font-size: 11px; color: var(--label-3); }
.kpi-tile .k-val { font-size: 13px; font-weight: 600; color: var(--label-1); margin-top: 2px; letter-spacing: -0.015em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

.phase-track {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
  margin-top: 12px;
  user-select: none;
}

.phase-step {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3.5px 10px;
  border-radius: var(--r-pill);
  font-size: 11.5px;
  background: rgba(255, 255, 255, 0.045);
  color: var(--label-3);
}

.phase-step.done {
  background: rgba(48, 209, 88, 0.13);
  color: var(--green);
}

.phase-step.current {
  background: var(--blue);
  color: #ffffff;
  font-weight: 600;
  box-shadow: inset 0 1px 0.5px rgba(255, 255, 255, 0.35), 0 4px 14px rgba(10, 132, 255, 0.38);
}

.action-grid-3 {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}

.action-grid-3 .btn {
  padding: 7.5px 12px;
}

.meter-list {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px 16px;
  margin-top: 12px;
}

.meter-item {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.meter-head {
  display: flex;
  justify-content: space-between;
  font-size: 11.5px;
  color: var(--label-2);
}

.bar-track {
  height: 5px;
  border-radius: var(--r-pill);
  background: rgba(255, 255, 255, 0.09);
  overflow: hidden;
}

.bar-fill {
  height: 100%;
  border-radius: var(--r-pill);
  transition: width 420ms var(--spring);
}

.bar-fill.blue { background: linear-gradient(90deg, #0A84FF, #64D2FF); }
.bar-fill.green { background: linear-gradient(90deg, #28c840, #30D158); }
.bar-fill.orange { background: linear-gradient(90deg, #ff9500, #FF9F0A); }
.bar-fill.red { background: linear-gradient(90deg, #ff3b30, #FF453A); }
.bar-fill.indigo { background: linear-gradient(90deg, #5E5CE6, #8E8CFF); }

.lanes-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}

@media (max-width: 1280px) {
  .lanes-grid { grid-template-columns: 1fr; }
}

.gate-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 7px 0;
  border-bottom: 0.5px solid var(--sep);
}
.gate-row:last-child { border-bottom: none; padding-bottom: 0; }

/* ── Right Column: Swimlane + macOS Console Log ────────────────────────── */
.right-split {
  display: grid;
  grid-template-rows: minmax(276px, 50%) minmax(0, 1fr);
  gap: 12px;
  min-height: 0;
  overflow: hidden;
}

.swimlane-row {
  display: grid;
  grid-template-columns: 60px 1fr;
  align-items: center;
  gap: 8px;
  font-size: 11px;
  margin-bottom: 5px;
}

.swim-cells {
  display: flex;
  gap: 2.5px;
  overflow: hidden;
}

.swim-cell {
  width: 6.5px;
  height: 10px;
  border-radius: 2.5px;
  background: rgba(255, 255, 255, 0.06);
  flex-shrink: 0;
}

.swim-cell.c-gate { background: var(--indigo); }
.swim-cell.c-edit { background: var(--orange); }
.swim-cell.c-test { background: var(--green); }
.swim-cell.c-stall { background: var(--red); }
.swim-cell.c-io { background: var(--teal); }

.log-feed {
  font-family: var(--font-mono);
  font-size: 11.2px;
  line-height: 1.52;
  display: flex;
  flex-direction: column;
  gap: 3px;
  user-select: text;
}

.log-line {
  display: grid;
  grid-template-columns: 40px 56px minmax(0, 1fr);
  gap: 6px;
  padding: 3px 6px;
  border-radius: 7px;
}

.log-line:hover { background: rgba(255, 255, 255, 0.05); }
.log-ts { color: var(--label-3); }
.log-actor { color: var(--teal); font-weight: 500; overflow: hidden; text-overflow: ellipsis; }
.log-msg { color: var(--label-2); word-break: break-word; }
.log-msg.lvl-warn { color: var(--orange); }
.log-msg.lvl-crit { color: var(--red); font-weight: 600; }
.log-msg.lvl-ok { color: var(--green); }

/* ── View Transitions & Top-Layer Liquid Glass Dialog ──────────────────── */
.center-view-body {
  view-transition-name: center-panel;
}

@media (prefers-reduced-motion: reduce) {
  ::view-transition-group(*),
  ::view-transition-old(*),
  ::view-transition-new(*) {
    animation: none !important;
  }
}

dialog#inspector {
  margin: auto;
  width: min(640px, calc(100vw - 32px));
  max-height: min(80dvh, 620px);
  padding: 0;
  border-radius: 20px;
  border: none;
  background: var(--glass-modal);
  backdrop-filter: blur(36px) saturate(190%);
  -webkit-backdrop-filter: blur(36px) saturate(190%);
  color: var(--label-1);
  box-shadow: var(--rim-specular), 0 32px 90px rgba(0, 0, 0, 0.72);
  opacity: 0;
  transition-property: opacity, transform, display, overlay;
  transition-duration: 0.24s;
  transition-timing-function: ease-out;
  transition-behavior: allow-discrete;
}

@media (prefers-reduced-motion: no-preference) {
  dialog#inspector {
    transform: translateY(10px) scale(0.96);
  }
}

dialog#inspector[open]:where(:not([data-closing])) {
  opacity: 1;
  @starting-style {
    opacity: 0;
  }
  @media (prefers-reduced-motion: no-preference) {
    transform: translateY(0) scale(1);
    @starting-style {
      transform: translateY(10px) scale(0.96);
    }
  }
}

dialog#inspector::backdrop {
  background-color: rgba(0, 0, 0, 0);
  backdrop-filter: blur(0px);
  transition-property: background-color, backdrop-filter, display, overlay;
  transition-duration: 0.24s;
  transition-timing-function: ease-out;
  transition-behavior: allow-discrete;
}

dialog#inspector[open]:where(:not([data-closing]))::backdrop {
  background-color: rgba(0, 0, 0, 0.56);
  backdrop-filter: blur(8px);
  @starting-style {
    background-color: rgba(0, 0, 0, 0);
    backdrop-filter: blur(0px);
  }
}

@media (prefers-reduced-motion: reduce) {
  dialog#inspector,
  dialog#inspector::backdrop {
    transition-duration: 0.08s;
  }
}

.modal-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 14px 18px;
  border-bottom: 0.5px solid var(--sep);
  user-select: none;
}

.modal-body {
  padding: 16px 18px;
  overflow-y: auto;
  max-height: calc(80dvh - 64px);
  display: flex;
  flex-direction: column;
  gap: 10px;
  user-select: text;
}

.table-lite {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
}

.table-lite th, .table-lite td {
  text-align: left;
  padding: 7px 8px;
  border-bottom: 0.5px solid var(--sep);
}

.table-lite th {
  color: var(--label-3);
  font-weight: 500;
  white-space: nowrap;
}
</style>
</head>
<body>
<!-- Hidden SVG Liquid Glass refraction filter (progressive enhancement) -->
<svg width="0" height="0" style="position:absolute" aria-hidden="true">
  <defs>
    <filter id="apple-liquid-refraction" x="0%" y="0%" width="100%" height="100%">
      <feTurbulence type="fractalNoise" baseFrequency="0.008 0.012" numOctaves="2" seed="4" result="noise"/>
      <feGaussianBlur in="noise" stdDeviation="2" result="softNoise"/>
      <feDisplacementMap in="SourceGraphic" in2="softNoise" scale="8" xChannelSelector="R" yChannelSelector="G"/>
    </filter>
  </defs>
</svg>

<div class="wallpaper" aria-hidden="true">
  <div class="orb orb-1"></div>
  <div class="orb orb-2"></div>
  <div class="orb orb-3"></div>
</div>

<div class="app-shell">
  <header class="topbar">
    <div class="brand-group">
      <div class="traffic-lights" aria-hidden="true">
        <span class="tl tl-red"></span>
        <span class="tl tl-yellow"></span>
        <span class="tl tl-green"></span>
      </div>
      <div class="brand-title">
        <strong id="brand-name">RSI Control Center</strong>
        <span id="brand-sub" class="mono">connecting...</span>
      </div>
    </div>

    <nav class="nav-tabs" role="tablist" aria-label="Console Views">
      <button class="nav-tab" role="tab" data-view="ops" aria-selected="true" id="tab-ops">实时直控台</button>
      <button class="nav-tab" role="tab" data-view="cost" aria-selected="false" id="tab-cost">成本与漏斗</button>
      <button class="nav-tab" role="tab" data-view="retro" aria-selected="false" id="tab-retro">深度复盘</button>
    </nav>

    <div class="top-telemetry">
      <div class="glass-pill mono" id="chip-health">● --</div>
      <div class="glass-pill mono"><span class="pulse-dot live" id="sse-dot"></span><span id="sse-status">SSE LIVE</span></div>
      <button class="btn" id="btn-window" type="button">W:全量</button>
      <button class="btn" id="btn-lang" type="button">中|EN</button>
      <button class="btn" id="btn-refresh" type="button" title="刷新">↻</button>
    </div>
  </header>

  <div class="helix-strip">
    <canvas id="dna-canvas" aria-hidden="true"></canvas>
    <div class="helix-banner-overlay">
      <div class="banner-pill ok" id="action-banner">● 正在连接实时观测流...</div>
      <div class="banner-pill mono" id="status-notice" style="display:none"></div>
    </div>
  </div>

  <main class="workspace-grid">
    <!-- Left Column: Multi-Host Session Fleet -->
    <section class="glass-panel" aria-label="Multi-Host Session Fleet">
      <div class="col-header">
        <h2 class="col-title" id="fleet-title">多宿主会话</h2>
        <span class="badge badge-blue mono" id="fleet-count">0</span>
      </div>
      <div class="filter-row" id="host-filters"></div>
      <input class="search-input" id="fleet-search" type="search" placeholder="搜索会话、宿主或模型…">
      <div id="fleet-alert-slot"></div>
      <div class="scroller" id="fleet-list"></div>
    </section>

    <!-- Center Column: Control Center -->
    <section class="glass-panel" aria-label="RSI Control Center">
      <div class="col-header">
        <h2 class="col-title" id="center-heading" tabindex="-1">RSI 旁路直控台</h2>
        <div style="display:flex;gap:6px;align-items:center">
          <span class="badge mono" id="center-target">--</span>
          <button class="btn btn-primary" id="btn-ai-top" type="button">AI 体检</button>
          <button class="btn" id="btn-export-top" type="button">导出草稿</button>
        </div>
      </div>
      <div class="scroller center-view-body" id="center-body"></div>
    </section>

    <!-- Right Column: Swimlane & Console Logs -->
    <aside class="right-split" aria-label="Swimlane and Live Logs">
      <section class="glass-panel">
        <div class="col-header">
          <h2 class="col-title" id="swim-title">泳道与归因</h2>
          <span class="badge badge-indigo mono" id="swim-badge">LIVE</span>
        </div>
        <div class="scroller" id="swim-body"></div>
      </section>

      <section class="glass-panel">
        <div class="col-header">
          <h2 class="col-title" id="log-title">实时日志 · tail -f</h2>
          <div style="display:flex;gap:5px;align-items:center">
            <button class="filter-pill" data-loglvl="all" aria-pressed="true" type="button">ALL</button>
            <button class="filter-pill" data-loglvl="warn" aria-pressed="false" type="button">WARN+</button>
            <button class="btn" id="btn-clear-log" type="button" style="padding:3px 9px;font-size:11px">清空</button>
          </div>
        </div>
        <div class="scroller log-feed" id="log-body"></div>
      </section>
    </aside>
  </main>
</div>

<dialog id="inspector" closedby="any" aria-labelledby="modal-title">
  <div class="modal-head">
    <strong id="modal-title" style="font-size:14px;letter-spacing:-0.015em">详情</strong>
    <button class="btn" id="btn-close-modal" type="button">完成</button>
  </div>
  <div class="modal-body" id="modal-body"></div>
</dialog>

<script>
(() => {
  'use strict';

  const state = {
    data: null,
    view: 'ops',
    hostFilter: 'all',
    searchQuery: '',
    logLevel: 'all',
    clearedLogBeforeTs: 0,
  };

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtTok = (n) => {
    const v = Number(n || 0);
    if (v >= 1e6) return (v / 1e6).toFixed(2) + 'M';
    if (v >= 1e3) return Math.round(v / 1e3) + 'k';
    return String(v);
  };
  const fmtDur = (sec) => {
    const s = Math.max(0, Math.floor(sec || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    return h > 0 ? h + ':' + String(m).padStart(2, '0') + ':' + String(r).padStart(2, '0') : String(m).padStart(2, '0') + ':' + String(r).padStart(2, '0');
  };
  const healthColor = (score) => score >= 85 ? '#30D158' : score >= 70 ? '#5ce29c' : score >= 50 ? '#FF9F0A' : '#FF453A';
  const lang = () => state.data?.ui?.lang === 'en' ? 'en' : 'zh';
  const t = (zh, en) => lang() === 'en' ? en : zh;

  // ── Top-layer dialog animation fallback (modern-web-guidance)
  const dialog = document.getElementById('inspector');
  let supportsDisplayTransition;
  function canTransitionDisplay() {
    if (supportsDisplayTransition !== undefined) return supportsDisplayTransition;
    if (!window.CSS?.supports?.('transition-behavior', 'allow-discrete') || !document.body) return false;
    const probe = document.createElement('div');
    probe.style.cssText = 'transition: display 1s allow-discrete !important; display: block;';
    document.body.appendChild(probe);
    getComputedStyle(probe).display;
    probe.style.display = 'none';
    supportsDisplayTransition = getComputedStyle(probe).display === 'block';
    probe.remove();
    return supportsDisplayTransition;
  }
  function supportsTopLayerExit() {
    return window.CSS?.supports?.('overlay', 'auto') && canTransitionDisplay();
  }
  async function closeInspector() {
    if (!dialog.open) return;
    if (!supportsTopLayerExit()) {
      dialog.setAttribute('data-closing', '');
      const anims = dialog.getAnimations({ subtree: true });
      if (anims.length > 0) {
        await Promise.race([Promise.allSettled(anims.map((a) => a.finished)), new Promise((r) => setTimeout(r, 400))]);
      }
      if (!dialog.hasAttribute('data-closing')) return;
      dialog.removeAttribute('data-closing');
    }
    dialog.close();
  }
  dialog.addEventListener('cancel', (ev) => {
    ev.preventDefault();
    closeInspector();
  });
  if (!('closedBy' in HTMLDialogElement.prototype)) {
    dialog.addEventListener('click', (ev) => {
      if (ev.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      const inside = rect.top <= ev.clientY && ev.clientY <= rect.top + rect.height && rect.left <= ev.clientX && ev.clientX <= rect.left + rect.width;
      if (!inside) closeInspector();
    });
  }
  document.getElementById('btn-close-modal').addEventListener('click', closeInspector);

  function openInspector(title, html) {
    document.getElementById('modal-title').textContent = title;
    document.getElementById('modal-body').innerHTML = html;
    dialog.removeAttribute('data-closing');
    if (!dialog.open) dialog.showModal();
  }

  // ── Whisper Silver/Ice-Blue Prometheus DNA Helix Canvas ────────────────
  const dnaCanvas = document.getElementById('dna-canvas');
  const dnaCtx = dnaCanvas.getContext('2d');
  const reduceMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  let dnaTick = 0;

  function resizeDnaCanvas() {
    const rect = dnaCanvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    dnaCanvas.width = Math.max(1, Math.floor(rect.width * dpr));
    dnaCanvas.height = Math.max(1, Math.floor(rect.height * dpr));
    dnaCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  resizeDnaCanvas();
  window.addEventListener('resize', resizeDnaCanvas);

  function drawDnaFrame() {
    const w = dnaCanvas.clientWidth;
    const h = dnaCanvas.clientHeight;
    if (w > 0 && h > 0) {
      dnaCtx.clearRect(0, 0, w, h);
      const midY = h * 0.5;
      const amp = h * 0.30;
      const step = 11;
      const freq = 0.020;
      const sweepX = ((dnaTick * 1.4) % (w + 180)) - 90;

      for (let x = 6; x < w; x += step) {
        const ph = x * freq - dnaTick * 0.020;
        const s = Math.sin(ph);
        const z = Math.cos(ph);
        const y1 = midY + amp * s;
        const y2 = midY - amp * s;
        const glow = Math.max(0, 1 - Math.abs(x - sweepX) / 96);

        if (Math.abs(Math.sin(ph * 1.5)) < 0.24) {
          dnaCtx.strokeStyle = 'rgba(255, 255, 255,' + (0.06 + glow * 0.14).toFixed(3) + ')';
          dnaCtx.lineWidth = 0.8;
          dnaCtx.beginPath();
          dnaCtx.moveTo(x, y1);
          dnaCtx.lineTo(x, y2);
          dnaCtx.stroke();
        }

        const a1 = 0.14 + (z + 1) * 0.18 + glow * 0.28;
        const a2 = 0.12 + (-z + 1) * 0.16 + glow * 0.22;
        dnaCtx.fillStyle = 'rgba(220, 236, 255,' + Math.min(0.88, a1).toFixed(3) + ')';
        dnaCtx.beginPath();
        dnaCtx.arc(x, y1, z > 0 ? 1.55 : 1.05, 0, Math.PI * 2);
        dnaCtx.fill();

        dnaCtx.fillStyle = 'rgba(130, 195, 255,' + Math.min(0.80, a2).toFixed(3) + ')';
        dnaCtx.beginPath();
        dnaCtx.arc(x, y2, -z > 0 ? 1.45 : 1.0, 0, Math.PI * 2);
        dnaCtx.fill();
      }
    }
    if (!reduceMotionQuery.matches) {
      dnaTick += 1;
      requestAnimationFrame(drawDnaFrame);
    }
  }
  drawDnaFrame();
  reduceMotionQuery.addEventListener('change', () => {
    if (!reduceMotionQuery.matches) requestAnimationFrame(drawDnaFrame);
  });

  // ── API Actions ────────────────────────────────────────────────────────
  async function sendAction(action, value) {
    try {
      const res = await fetch('/api/action', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action, value }),
      });
      const json = await res.json();
      if (json.state) {
        state.data = json.state;
        renderAll();
      }
    } catch (err) {
      console.error('action failed', err);
    }
  }

  function switchView(nextView) {
    if (state.view === nextView) return;
    const apply = () => {
      state.view = nextView;
      document.querySelectorAll('.nav-tab').forEach((btn) => {
        btn.setAttribute('aria-selected', String(btn.dataset.view === nextView));
      });
      renderCenter();
    };
    if (!document.startViewTransition) {
      apply();
      document.getElementById('center-heading')?.focus();
      return;
    }
    const tr = document.startViewTransition(apply);
    tr.finished.finally(() => {
      document.getElementById('center-heading')?.focus();
    });
  }

  document.querySelectorAll('.nav-tab').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.view));
  });
  document.getElementById('btn-window').addEventListener('click', () => sendAction('cycle_window'));
  document.getElementById('btn-lang').addEventListener('click', () => sendAction('set_lang', lang() === 'en' ? 'zh' : 'en'));
  document.getElementById('btn-refresh').addEventListener('click', () => sendAction('refresh'));
  document.getElementById('btn-ai-top').addEventListener('click', () => sendAction('trigger_ai'));
  document.getElementById('btn-export-top').addEventListener('click', () => sendAction('export_retro'));
  document.getElementById('fleet-search').addEventListener('input', (ev) => {
    state.searchQuery = ev.target.value.trim().toLowerCase();
    renderFleet();
  });
  document.getElementById('btn-clear-log').addEventListener('click', () => {
    const logs = state.data?.snapshot?.logs || [];
    state.clearedLogBeforeTs = logs.length > 0 ? logs[logs.length - 1].ts + 1 : Date.now();
    renderLogs();
  });
  document.querySelectorAll('[data-loglvl]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.logLevel = btn.dataset.loglvl;
      document.querySelectorAll('[data-loglvl]').forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
      renderLogs();
    });
  });

  // ── Rendering ──────────────────────────────────────────────────────────
  function renderTopBar() {
    const d = state.data;
    if (!d) return;
    const snap = d.snapshot;
    const score = d.healthScore;
    document.getElementById('brand-name').textContent = t('RSI 控制中心', 'RSI Control Center');
    document.getElementById('brand-sub').textContent = (snap.repoRoot.split('/').pop() || 'repo') + ' · ' + (snap.branch || 'HEAD');
    document.getElementById('tab-ops').textContent = t('实时直控台', 'Live Ops');
    document.getElementById('tab-cost').textContent = t('成本与漏斗', 'Cost & Funnel');
    document.getElementById('tab-retro').textContent = t('深度复盘', 'Deep Retro');

    const hc = healthColor(score);
    document.getElementById('chip-health').innerHTML = '<span style="color:' + hc + '">●</span> ' + score + ' · ' + fmtTok(snap.totalTokensUsed);

    const winLabel = d.ui.windowScope === 'current_task' ? t('本任务', 'Task') : d.ui.windowScope === 'last_30m' ? t('近30m', '30m') : t('全量', 'All');
    document.getElementById('btn-window').textContent = winLabel;
    document.getElementById('btn-lang').textContent = lang() === 'en' ? 'EN|ZH' : '中|EN';
    document.getElementById('btn-ai-top').textContent = d.ui.aiPending ? t('体检中…', 'Auditing…') : t('AI 体检', 'AI Audit');
    document.getElementById('btn-export-top').textContent = t('导出草稿', 'Export');

    const b = snap.actionBanner;
    const bannerEl = document.getElementById('action-banner');
    bannerEl.className = 'banner-pill ' + (b.level === 'ok' ? 'ok' : b.level === 'crit' ? 'crit' : 'warn');
    bannerEl.textContent = (b.level === 'ok' ? '● ' : '▲ ') + (lang() === 'en' ? b.headlineEn : b.headlineZh) + ' · ' + (lang() === 'en' ? b.detailEn : b.detailZh);

    const noticeEl = document.getElementById('status-notice');
    if (d.ui.statusNotice) {
      noticeEl.style.display = 'inline-flex';
      noticeEl.textContent = d.ui.statusNotice;
    } else {
      noticeEl.style.display = 'none';
    }
  }

  function renderFleet() {
    const d = state.data;
    if (!d) return;
    const snap = d.snapshot;
    const scan = d.hostScan;
    const sessions = scan?.sessions || [];
    document.getElementById('fleet-title').textContent = t('多宿主会话', 'Session Fleet');
    document.getElementById('fleet-count').textContent = String(sessions.length || 1);

    const hosts = ['all', 'kimi', 'claude', 'antigravity', 'codex'];
    const filterEl = document.getElementById('host-filters');
    filterEl.innerHTML = hosts.map((h) => {
      const cnt = h === 'all' ? sessions.length : (scan?.byHost?.[h]?.length || 0);
      const lbl = h === 'all' ? t('全部', 'All') : h === 'antigravity' ? 'AGY' : h;
      return '<button class="filter-pill" data-host="' + h + '" aria-pressed="' + (state.hostFilter === h) + '" type="button">' + esc(lbl) + ' ' + cnt + '</button>';
    }).join('');
    filterEl.querySelectorAll('[data-host]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.hostFilter = btn.dataset.host;
        renderFleet();
      });
    });

    const alertSlot = document.getElementById('fleet-alert-slot');
    if (snap.alerts.length > 0) {
      alertSlot.innerHTML =
        '<div class="alert-callout"><span>▲ ' +
        esc(t(snap.alerts.length + ' 项反模式告警', snap.alerts.length + ' anti-pattern alerts')) +
        '</span><button class="btn btn-subtle-danger" id="btn-jump-alerts" type="button" style="padding:2.5px 10px;font-size:11px">' +
        esc(t('定位', 'Inspect')) +
        '</button></div>';
      document.getElementById('btn-jump-alerts')?.addEventListener('click', () => {
        const html = snap.alerts.map((a) =>
          '<div class="card"><div class="kv-row"><span class="badge ' +
          (a.severity === 'crit' ? 'badge-red' : 'badge-orange') + '">' + esc(a.severity.toUpperCase()) + '</span><span class="mono" style="color:var(--label-3)">' +
          esc(a.code) + '</span></div><div style="margin-top:8px;color:var(--label-1)">' + esc(a.message) + '</div></div>'
        ).join('');
        openInspector(t('反模式告警 (' + snap.alerts.length + ')', 'Alerts (' + snap.alerts.length + ')'), html);
      });
    } else {
      alertSlot.innerHTML = '';
    }

    const filtered = sessions.filter((s) => {
      if (state.hostFilter !== 'all' && s.host !== state.hostFilter) return false;
      if (state.searchQuery) {
        const hay = (s.sessionId + ' ' + s.title + ' ' + s.host + ' ' + (s.model || '') + ' ' + (s.cwd || '')).toLowerCase();
        if (!hay.includes(state.searchQuery)) return false;
      }
      return true;
    });

    const listEl = document.getElementById('fleet-list');
    if (filtered.length === 0) {
      listEl.innerHTML =
        '<div class="card selected"><div class="kv-row"><strong class="mono">' + esc(snap.sessionId.slice(0, 14)) +
        '</strong><span class="badge ' + (snap.activeTurnRunning ? 'badge-green' : '') + '">' +
        (snap.activeTurnRunning ? 'LIVE' : 'IDLE') + '</span></div>' +
        '<div class="kv-row" style="margin-top:6px"><span class="kv-label">' + esc(t('宿主', 'Host')) + '</span><span class="kv-val mono">' + esc(snap.host) + '</span></div>' +
        '<div class="kv-row" style="margin-top:3px"><span class="kv-label">' + esc(t('模型', 'Model')) + '</span><span class="kv-val mono">' + esc(snap.model) + '</span></div></div>';
      return;
    }

    listEl.innerHTML = filtered.slice(0, 24).map((s) => {
      const isSel = s.sessionId === snap.sessionId;
      const badgeCls = s.active ? 'badge-green' : s.status === 'stale' ? 'badge-orange' : '';
      const updated = s.updatedAtMs ? new Date(s.updatedAtMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '--';
      return (
        '<div class="card interactive' + (isSel ? ' selected' : '') + '" data-sess="' + esc(s.rawPath || '') + '">' +
        '<div class="kv-row"><strong class="mono" style="font-size:11.5px;color:var(--label-1)">' + esc(s.host.toUpperCase() + ' · ' + s.sessionId.slice(0, 8)) + '</strong>' +
        '<span class="badge ' + badgeCls + '">' + esc(s.active ? 'RUNNING' : (s.status || 'IDLE').toUpperCase()) + '</span></div>' +
        '<div style="font-size:12.5px;font-weight:500;color:var(--label-1);margin:5px 0 6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">' + esc(s.title || s.sessionId) + '</div>' +
        '<div class="kv-row"><span class="kv-label">' + esc(s.model || 'unknown') + '</span><span class="kv-val mono">' + esc(updated) + '</span></div>' +
        '</div>'
      );
    }).join('');

    listEl.querySelectorAll('[data-sess]').forEach((el) => {
      el.addEventListener('click', () => {
        const raw = el.dataset.sess;
        if (raw && raw.endsWith('.jsonl')) sendAction('select_session', raw);
      });
    });
  }

  function renderCenter() {
    const d = state.data;
    if (!d) return;
    const snap = d.snapshot;
    const heading = document.getElementById('center-heading');
    const target = document.getElementById('center-target');
    const body = document.getElementById('center-body');
    target.textContent = snap.sessionId.slice(0, 12);

    if (state.view === 'cost') {
      heading.textContent = t('成本与 5 层拦截漏斗', 'Token Cost & Catch Funnel');
      const tb = snap.tokenBreakdown;
      const dc = snap.defectCatch;
      const maxF = Math.max(1, dc.weighPreCheck, dc.unitTest, dc.l4Browser, dc.rsiReviewer, dc.humanRescue);
      const funnel = [
        { lbl: t('1. 前置权衡', '1. Weigh Gate'), val: dc.weighPreCheck, cls: 'indigo' },
        { lbl: t('2. 单测拦截', '2. Unit Catch'), val: dc.unitTest, cls: 'blue' },
        { lbl: t('3. L4 真机修', '3. L4 FixLoop'), val: dc.l4Browser, cls: 'green' },
        { lbl: t('4. 独审席位', '4. Reviewer'), val: dc.rsiReviewer, cls: 'blue' },
        { lbl: t('5. 人工救火', '5. Rescue'), val: dc.humanRescue, cls: 'red' },
      ];
      const trend = d.dailyTrend;
      const revMB = (snap.reviewers.reduce((a, r) => a + r.bytes, 0) / 1e6).toFixed(2);
      body.innerHTML =
        '<div class="card"><div class="kv-row"><strong style="font-size:13.5px">' + esc(t('Token 与 KV Cache 构成', 'Token & KV Cache Breakdown')) + '</strong>' +
        '<span class="badge badge-green mono">Cache ' + tb.cacheHitPct + '%</span></div>' +
        '<div class="kpi-strip">' +
        '<div class="kpi-tile"><div class="k-lbl">' + esc(t('累计总 Token', 'Total Tokens')) + '</div><div class="k-val mono">' + fmtTok(tb.totalTokens) + '</div></div>' +
        '<div class="kpi-tile"><div class="k-lbl">' + esc(t('KV Cache 命中', 'Cache Read')) + '</div><div class="k-val mono" style="color:var(--green)">' + fmtTok(tb.inputCacheRead) + '</div></div>' +
        '<div class="kpi-tile"><div class="k-lbl">' + esc(t('sleep 轮询空耗', 'Sleep Waste')) + '</div><div class="k-val mono" style="color:' + (snap.sleepPollCalls > 0 ? 'var(--red)' : 'var(--green)') + '">~' + fmtTok(snap.estimatedSleepWastedTokens) + '</div></div>' +
        '</div>' +
        '<div class="meter-list">' +
        '<div class="kv-row"><span class="kv-label">' + esc(t('未命中输入', 'Uncached Input')) + '</span><span class="mono" style="color:var(--orange)">' + fmtTok(tb.inputUncached) + '</span></div>' +
        '<div class="kv-row"><span class="kv-label">' + esc(t('Cache 创建', 'Cache Creation')) + '</span><span class="mono" style="color:var(--blue-bright)">' + fmtTok(tb.inputCacheCreation) + '</span></div>' +
        '<div class="kv-row"><span class="kv-label">' + esc(t('输出 Output', 'Output Tokens')) + '</span><span class="mono" style="color:var(--indigo)">' + fmtTok(tb.outputTokens) + '</span></div>' +
        '<div class="kv-row"><span class="kv-label">' + esc(t('独审子代理读取', 'Reviewer Reads')) + '</span><span class="mono">' + revMB + ' MB (' + dc.rsiReviewer + ')</span></div>' +
        '</div></div>' +

        '<div class="card"><div class="kv-row"><strong style="font-size:13.5px">' + esc(t('5 层缺陷拦截漏斗', '5-Layer Defect Catch Funnel')) + '</strong>' +
        '<span class="badge">' + esc(t('拦截左移 1–4 层', 'Shift catches left')) + '</span></div>' +
        '<div style="display:flex;flex-direction:column;gap:9px;margin-top:12px">' +
        funnel.map((f) =>
          '<div class="meter-item"><div class="meter-head"><span>' + esc(f.lbl) + '</span><span class="mono">' + f.val + '</span></div>' +
          '<div class="bar-track"><div class="bar-fill ' + f.cls + '" style="width:' + Math.round((f.val / maxF) * 100) + '%"></div></div></div>'
        ).join('') +
        '</div></div>' +

        '<div class="card"><div class="kv-row"><strong style="font-size:13.5px">' + esc(t('7 日滚动队列与版本对比', '7d Rolling Cohort & Bundle Delta')) + '</strong>' +
        '<span class="badge badge-indigo mono">' + (trend?.bucketCount || 0) + 'd</span></div>' +
        (trend && trend.bucketCount > 0
          ? '<div class="kpi-strip"><div class="kpi-tile"><div class="k-lbl">' + esc(t('7日总 Token', '7d Tokens')) + '</div><div class="k-val mono">' + fmtTok(trend.rolling7d.tokens) + '</div></div>' +
            '<div class="kpi-tile"><div class="k-lbl">' + esc(t('估算费用', 'Est. Cost')) + '</div><div class="k-val mono">$' + trend.rolling7d.totalCost.toFixed(2) + '</div></div>' +
            '<div class="kpi-tile"><div class="k-lbl">' + esc(t('门禁通过/失败', 'Gates Pass/Fail')) + '</div><div class="k-val mono">' + trend.rolling7d.passCount + ' / ' + trend.rolling7d.failCount + '</div></div></div>'
          : '<div style="margin-top:8px;color:var(--label-3)">' + esc(t('暂无日度持久化样本。', 'No persisted daily samples yet.')) + '</div>') +
        '</div>';
      return;
    }

    if (state.view === 'retro') {
      heading.textContent = t('深度复盘与切片分组', 'Deep Retro & Slice Groups');
      const ai = snap.ai;
      body.innerHTML =
        '<div class="card"><div class="kv-row"><strong style="font-size:13.5px">' + esc(t('AI 深度复盘与 Kit 调优', 'AI Deep Retro & Kit Actions')) + '</strong>' +
        '<div style="display:flex;gap:6px"><button class="btn btn-primary" id="btn-retro-deep" type="button">' + esc(t('触发深度复盘', 'Run Deep Retro')) + '</button>' +
        '<button class="btn" id="btn-retro-exp" type="button">' + esc(t('导出草稿', 'Export Draft')) + '</button></div></div>' +
        (ai
          ? '<div style="margin-top:10px;display:flex;gap:6px;align-items:center;flex-wrap:wrap"><span class="badge badge-blue mono">' + esc(ai.model) + '</span>' +
            '<span class="badge">' + esc(ai.intentClass) + '</span>' +
            '<span class="badge ' + (ai.driftRisk === 'high' ? 'badge-red' : ai.driftRisk === 'medium' ? 'badge-orange' : 'badge-green') + '">drift:' + esc(ai.driftRisk) + '</span>' +
            '<span class="mono" style="color:var(--label-3)">' + ai.latencyMs + 'ms</span></div>' +
            '<p style="margin:10px 0;color:var(--label-1)">' + esc(ai.diagnosis) + '</p>' +
            '<div style="display:flex;flex-direction:column;gap:5px">' +
            ai.kitRecommendations.map((r) => '<div style="color:var(--green)">› ' + esc(r) + '</div>').join('') + '</div>'
          : '<p style="margin:10px 0 0;color:var(--label-2)">' + esc(t('尚未生成深度复盘，点击右上「触发深度复盘」调用分析模型。', 'No AI retro yet. Click "Run Deep Retro" above.')) + '</p>') +
        '</div>' +

        '<div class="card"><div class="kv-row"><strong style="font-size:13.5px">' + esc(t('工作区脏文件切片分组', 'Dirty Tree Slice Groups')) + '</strong>' +
        '<span class="badge ' + (snap.dirtyFiles >= 10 ? 'badge-orange' : 'badge-green') + ' mono">dirty:' + snap.dirtyFiles + ' · commits:' + snap.commits + '</span></div>' +
        (snap.dirtyGroups.length > 0
          ? '<table class="table-lite" style="margin-top:8px"><thead><tr><th>' + esc(t('目录 / 意图', 'Area')) + '</th><th>' + esc(t('文件数', 'Count')) + '</th><th>' + esc(t('样例', 'Samples')) + '</th></tr></thead><tbody>' +
            snap.dirtyGroups.map((g) => '<tr><td class="mono" style="color:var(--teal)">' + esc(g.area) + '</td><td class="mono">' + g.count + '</td><td class="mono" style="color:var(--label-2)">' + esc(g.samples.join(', ')) + '</td></tr>').join('') +
            '</tbody></table>'
          : '<div style="margin-top:8px;color:var(--green)">' + esc(t('工作区干净，无未提交改动。', 'Working tree is clean.')) + '</div>') +
        '</div>';
      document.getElementById('btn-retro-deep')?.addEventListener('click', () => sendAction('trigger_deep'));
      document.getElementById('btn-retro-exp')?.addEventListener('click', () => sendAction('export_retro'));
      return;
    }

    // Default view: ops (Apple Control Center)
    heading.textContent = t('RSI 旁路直控台', 'RSI Control Center');
    const phases = [
      { id: 'plan', name: t('规划', 'Plan') },
      { id: 'weigh', name: t('权衡', 'Weigh') },
      { id: 'code', name: t('编码', 'Code') },
      { id: 'test', name: t('单测', 'Test') },
      { id: 'verify_l4', name: t('L4验收', 'L4') },
      { id: 'review', name: t('独审', 'Review') },
      { id: 'deliver', name: t('交付', 'Ship') },
    ];
    const hc = healthColor(d.healthScore);
    const circ = 2 * Math.PI * 27;
    const dashOffset = circ * (1 - d.healthScore / 100);
    const g = snap.gauges;

    body.innerHTML =
      // Card 1: Hero Health Ring + Pipeline
      '<div class="card">' +
      '<div class="hero-grid">' +
      '<div class="health-ring-wrap">' +
      '<svg class="health-ring-svg" viewBox="0 0 64 64" aria-hidden="true">' +
      '<circle cx="32" cy="32" r="27" fill="none" stroke="rgba(255,255,255,0.09)" stroke-width="5"/>' +
      '<circle cx="32" cy="32" r="27" fill="none" stroke="' + hc + '" stroke-width="5" stroke-linecap="round" stroke-dasharray="' + circ.toFixed(1) + '" stroke-dashoffset="' + dashOffset.toFixed(1) + '" style="transition:stroke-dashoffset 480ms var(--spring)"/>' +
      '</svg>' +
      '<div class="health-ring-val"><strong class="mono" style="color:' + hc + '">' + d.healthScore + '</strong><span>Health</span></div>' +
      '</div>' +
      '<div style="min-width:0">' +
      '<div class="kv-row"><strong style="font-size:14.5px;letter-spacing:-0.02em;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(snap.sessionTitle || snap.sessionId) + '</strong>' +
      '<div style="display:flex;gap:6px;flex-shrink:0"><span class="badge ' + (snap.ledgerExists ? 'badge-green' : 'badge-orange') + ' mono">' +
      esc(snap.ledgerExists ? t('账本(' + snap.ledgerRuns + ')', 'Ledger(' + snap.ledgerRuns + ')') : t('账本缺失', 'No Ledger')) + '</span>' +
      '<span class="badge badge-blue mono">' + esc(snap.branch || 'HEAD') + '</span></div></div>' +
      '<div class="kpi-strip">' +
      '<div class="kpi-tile"><div class="k-lbl">' + esc(t('阶段进度', 'Progress')) + '</div><div class="k-val mono">' + snap.phaseProgressPct + '% · ' + fmtDur(snap.elapsedSec) + '</div></div>' +
      '<div class="kpi-tile"><div class="k-lbl">' + esc(t('上下文水位', 'Context')) + '</div><div class="k-val mono">' + fmtTok(snap.latestContextTokens) + ' · T' + snap.turnsTotal + '</div></div>' +
      '<div class="kpi-tile"><div class="k-lbl">' + esc(t('KV Cache 命中', 'KV Cache')) + '</div><div class="k-val mono">' + snap.tokenBreakdown.cacheHitPct + '% · ' + fmtTok(snap.totalTokensUsed) + '</div></div>' +
      '</div></div></div>' +
      '<div class="phase-track">' +
      phases.map((p, idx) => {
        const isCur = snap.currentPhase === p.id;
        const visited = snap.phasesVisited.includes(p.id);
        const cls = isCur ? 'phase-step current' : visited ? 'phase-step done' : 'phase-step';
        const prefix = isCur ? '●' : visited ? '✓' : String(idx + 1);
        return '<span class="' + cls + '"><span class="mono">' + prefix + '</span> ' + esc(p.name) + '</span>';
      }).join('') +
      '</div>' +
      '<div class="bar-track" style="margin-top:10px"><div class="bar-fill blue" style="width:' + snap.phaseProgressPct + '%"></div></div>' +
      '</div>' +

      // Card 2: Quick Actions + Gate & Cache Meters
      '<div class="card">' +
      '<div class="action-grid-3">' +
      '<button class="btn btn-primary" id="act-ai" type="button">' + esc(t('AI 快速体检', 'Fast AI Audit')) + '</button>' +
      '<button class="btn" id="act-deep" type="button">' + esc(t('深度 Kit 复盘', 'Deep Kit Retro')) + '</button>' +
      '<button class="btn" id="act-export" type="button">' + esc(t('导出复盘草稿', 'Export Draft')) + '</button>' +
      '</div>' +
      '<div class="meter-list">' +
      '<div class="meter-item"><div class="meter-head"><span>' + esc(t('门禁合规率', 'Gate Pass')) + '</span><span class="mono">' + g.gateCompliancePct + '%</span></div><div class="bar-track"><div class="bar-fill ' + (g.gateCompliancePct >= 75 ? 'green' : 'orange') + '" style="width:' + g.gateCompliancePct + '%"></div></div></div>' +
      '<div class="meter-item"><div class="meter-head"><span>' + esc(t('治理税占比', 'Gov Tax')) + '</span><span class="mono">' + g.governanceTaxPct + '%</span></div><div class="bar-track"><div class="bar-fill ' + (g.governanceTaxPct > 35 ? 'red' : 'blue') + '" style="width:' + g.governanceTaxPct + '%"></div></div></div>' +
      '<div class="meter-item"><div class="meter-head"><span>' + esc(t('人工救火率', 'Rescue Rate')) + '</span><span class="mono">' + g.humanRescuePct + '%</span></div><div class="bar-track"><div class="bar-fill ' + (g.humanRescuePct >= 30 ? 'red' : 'green') + '" style="width:' + g.humanRescuePct + '%"></div></div></div>' +
      '<div class="meter-item"><div class="meter-head"><span>' + esc(t('KV Cache 命中', 'KV Cache Hit')) + '</span><span class="mono">' + snap.tokenBreakdown.cacheHitPct + '%</span></div><div class="bar-track"><div class="bar-fill ' + (snap.tokenBreakdown.cacheHitPct >= 60 ? 'blue' : 'orange') + '" style="width:' + snap.tokenBreakdown.cacheHitPct + '%"></div></div></div>' +
      '</div></div>' +

      // Card 3: Bypass Gate Audit
      '<div class="card">' +
      '<div class="kv-row" style="margin-bottom:6px"><strong style="font-size:13px">' + esc(t('旁路门禁审计', 'Bypass Gate Audit')) + '</strong>' +
      '<span class="badge mono">' + esc(snap.agentState) + '</span></div>' +
      snap.auditorChecks.map((ck) => {
        const bCls = ck.status === 'pass' ? 'badge-green' : ck.status === 'warn' ? 'badge-orange' : ck.status === 'fail' ? 'badge-red' : '';
        const icon = ck.status === 'pass' ? 'OK' : ck.status === 'warn' ? 'WARN' : ck.status === 'fail' ? 'FAIL' : ck.status.toUpperCase();
        return '<div class="gate-row"><div><span class="badge ' + bCls + ' mono">' + esc(icon) + '</span> <span style="margin-left:6px;color:var(--label-1)">' + esc(ck.label) + '</span></div>' +
          '<span class="mono" style="color:var(--label-3);font-size:11.5px">' + esc(ck.detail) + '</span></div>';
      }).join('') +
      '</div>' +

      // Card 4: 3 Parallel Lane Tiles
      '<div class="lanes-grid">' +
      snap.lanes.map((lane) => {
        const barCls = lane.status === 'error' ? 'red' : lane.status === 'warn' ? 'orange' : lane.status === 'done' ? 'green' : 'blue';
        const bCls = lane.status === 'error' ? 'badge-red' : lane.status === 'warn' ? 'badge-orange' : lane.status === 'done' ? 'badge-green' : 'badge-blue';
        return '<div class="card interactive" data-lane="' + esc(lane.id) + '">' +
          '<div class="kv-row"><strong style="font-size:12.5px">' + esc(lane.label) + '</strong><span class="badge ' + bCls + ' mono">' + esc(lane.status.toUpperCase()) + '</span></div>' +
          '<div style="font-size:11.5px;color:var(--label-3);margin-top:4px">' + esc(lane.role) + '</div>' +
          '<div class="mono" style="font-size:11px;color:var(--label-2);margin:8px 0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">$ ' + esc(lane.currentAction) + '</div>' +
          '<div class="bar-track"><div class="bar-fill ' + barCls + '" style="width:' + lane.progressPct + '%"></div></div>' +
          '<div class="kv-row" style="margin-top:6px"><span class="mono" style="font-size:11px;color:var(--label-3)">' + esc(lane.detail) + '</span><span class="mono" style="font-size:11px">' + lane.progressPct + '%</span></div>' +
          '</div>';
      }).join('') +
      '</div>';

    document.getElementById('act-ai')?.addEventListener('click', () => sendAction('trigger_ai'));
    document.getElementById('act-deep')?.addEventListener('click', () => sendAction('trigger_deep'));
    document.getElementById('act-export')?.addEventListener('click', () => sendAction('export_retro'));
    body.querySelectorAll('[data-lane]').forEach((card) => {
      card.addEventListener('click', () => {
        const lid = card.dataset.lane;
        const lane = snap.lanes.find((l) => l.id === lid);
        if (!lane) return;
        let extra = '';
        if (lid === 'reviewer' && snap.reviewers.length > 0) {
          extra = '<table class="table-lite"><thead><tr><th>Agent</th><th>Status</th><th>Size</th><th>Time</th></tr></thead><tbody>' +
            snap.reviewers.map((r) => '<tr><td class="mono">' + esc(r.agentId) + '</td><td>' + esc(r.status) + '</td><td class="mono">' + Math.round(r.bytes / 1024) + ' KB</td><td class="mono">' + r.durationSec + 's</td></tr>').join('') +
            '</tbody></table>';
        }
        openInspector(lane.label + ' · ' + lane.role,
          '<div class="card"><div class="kv-row"><span class="kv-label">Status</span><span class="mono">' + esc(lane.status) + ' (' + lane.progressPct + '%)</span></div>' +
          '<div class="kv-row" style="margin-top:7px"><span class="kv-label">Action</span><span class="mono">' + esc(lane.currentAction) + '</span></div>' +
          '<div class="kv-row" style="margin-top:7px"><span class="kv-label">Detail</span><span class="mono">' + esc(lane.detail) + '</span></div></div>' + extra);
      });
    });
  }

  function renderSwimlaneAndAttribution() {
    const d = state.data;
    if (!d) return;
    const snap = d.snapshot;
    document.getElementById('swim-title').textContent = t('泳道与归因', 'Swimlane & Attribution');
    document.getElementById('swim-badge').textContent = snap.activeTurnRunning ? 'LIVE' : 'IDLE';

    const cellClass = (c) => c === '<>' ? 'c-gate' : c === '##' ? 'c-edit' : c === '==' ? 'c-test' : c === 'XX' ? 'c-stall' : c === '||' ? 'c-io' : '';
    const swimHtml = snap.timeline.map((row) =>
      '<div class="swimlane-row"><span class="mono" style="color:' + (row.id === 'human' ? 'var(--orange)' : 'var(--label-2)') + '">' + esc(row.label) + '</span>' +
      '<div class="swim-cells">' + row.cells.slice(-34).map((c) => '<span class="swim-cell ' + cellClass(c) + '" title="' + esc(c) + '"></span>').join('') + '</div></div>'
    ).join('');

    const attrHtml = snap.attribution.map((a) => {
      const cls = a.id === 'governance' ? 'indigo' : a.id === 'tests_l4' ? 'green' : 'blue';
      return '<div class="meter-item"><div class="meter-head"><span>' + esc(a.label) + '</span><span class="mono">' + a.pct + '%</span></div>' +
        '<div class="bar-track"><div class="bar-fill ' + cls + '" style="width:' + a.pct + '%"></div></div></div>';
    }).join('');

    const dc = snap.defectCatch;
    document.getElementById('swim-body').innerHTML =
      '<div>' + swimHtml + '</div>' +
      '<div style="display:flex;gap:10px;flex-wrap:wrap;font-size:10.5px;color:var(--label-3);padding-bottom:8px;border-bottom:0.5px solid var(--sep)">' +
      '<span><span style="color:var(--indigo)">●</span> ' + esc(t('门禁', 'Gate')) + '</span>' +
      '<span><span style="color:var(--orange)">●</span> ' + esc(t('改码', 'Edit')) + '</span>' +
      '<span><span style="color:var(--green)">●</span> ' + esc(t('测试/L4', 'Test/L4')) + '</span>' +
      '<span><span style="color:var(--red)">●</span> ' + esc(t('停滞/救火', 'Stall')) + '</span></div>' +
      '<div style="display:flex;flex-direction:column;gap:7px">' + attrHtml + '</div>' +
      '<div style="display:flex;gap:5px;flex-wrap:wrap;margin-top:2px">' +
      '<span class="badge badge-blue mono">' + esc(t('单测', 'Unit')) + ' ' + dc.unitTest + '</span>' +
      '<span class="badge badge-green mono">L4 ' + dc.l4Browser + '</span>' +
      '<span class="badge badge-indigo mono">' + esc(t('独审', 'Rev')) + ' ' + dc.rsiReviewer + '</span>' +
      '<span class="badge ' + (dc.humanRescue > 0 ? 'badge-red' : '') + ' mono">' + esc(t('救火', 'Resc')) + ' ' + dc.humanRescue + '</span>' +
      '</div>';
  }

  function renderLogs() {
    const d = state.data;
    if (!d) return;
    const logs = (d.snapshot.logs || []).filter((l) => {
      if (l.ts < state.clearedLogBeforeTs) return false;
      if (state.logLevel === 'warn') return l.level === 'warn' || l.level === 'crit';
      return true;
    });
    const el = document.getElementById('log-body');
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 36;
    el.innerHTML = logs.slice(-80).map((l) => {
      const dt = new Date(l.ts);
      const ts = String(dt.getHours()).padStart(2, '0') + ':' + String(dt.getMinutes()).padStart(2, '0');
      const lvl = l.level === 'crit' ? 'lvl-crit' : l.level === 'warn' ? 'lvl-warn' : l.level === 'ok' ? 'lvl-ok' : '';
      return '<div class="log-line"><span class="log-ts">' + ts + '</span><span class="log-actor">' + esc(l.actor) + '</span><span class="log-msg ' + lvl + '">' + esc(l.text) + '</span></div>';
    }).join('');
    if (atBottom) el.scrollTop = el.scrollHeight;
  }

  function renderAll() {
    renderTopBar();
    renderFleet();
    renderCenter();
    renderSwimlaneAndAttribution();
    renderLogs();
  }

  async function boot() {
    try {
      const res = await fetch('/api/state', { cache: 'no-store' });
      state.data = await res.json();
      renderAll();
    } catch (err) {
      document.getElementById('sse-status').textContent = 'OFFLINE';
    }

    const es = new EventSource('/api/events');
    es.addEventListener('state', (ev) => {
      try {
        state.data = JSON.parse(ev.data);
        document.getElementById('sse-status').textContent = 'SSE LIVE';
        document.getElementById('sse-dot').style.background = 'var(--green)';
        renderAll();
      } catch {}
    });
    es.onerror = () => {
      document.getElementById('sse-status').textContent = 'RECONNECTING';
      document.getElementById('sse-dot').style.background = 'var(--orange)';
    };
  }

  boot();
})();
</script>
</body>
</html>`
}

export async function startWatchWebServer(opts: WatchWebServerOptions): Promise<WatchWebServerHandle> {
  const host = opts.host ?? '127.0.0.1'
  const port = opts.port ?? 9088
  const clients = new Set<ServerResponse>()
  const html = renderWatchWebHtml()

  const broadcast = (): void => {
    if (clients.size === 0) return
    const payload = `event: state\ndata: ${JSON.stringify(opts.getState())}\n\n`
    for (const client of clients) {
      try {
        client.write(payload)
      } catch {
        clients.delete(client)
      }
    }
  }

  const server = createServer(async (req, res) => {
    const rawUrl = req.url ?? '/'
    const pathOnly = rawUrl.split('?')[0]

    if (req.method === 'GET' && (pathOnly === '/' || pathOnly === '/index.html' || pathOnly === '/console')) {
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      })
      res.end(html)
      return
    }

    if (req.method === 'GET' && pathOnly === '/api/state') {
      sendJson(res, 200, opts.getState())
      return
    }

    if (req.method === 'GET' && pathOnly === '/api/events') {
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
      })
      res.write(`event: state\ndata: ${JSON.stringify(opts.getState())}\n\n`)
      clients.add(res)
      req.on('close', () => {
        clients.delete(res)
      })
      return
    }

    if (req.method === 'POST' && pathOnly === '/api/action') {
      try {
        const parsed = (await readJsonBody(req)) as Partial<WebActionRequest>
        if (!parsed || typeof parsed.action !== 'string') {
          sendJson(res, 400, { ok: false, error: 'missing action' })
          return
        }
        const result = await opts.onAction({
          action: parsed.action as WebActionKind,
          value: typeof parsed.value === 'string' ? parsed.value : undefined,
        })
        broadcast()
        sendJson(res, result.ok ? 200 : 400, { ...result, state: opts.getState() })
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) })
      }
      return
    }

    sendJson(res, 404, { ok: false, error: 'not found' })
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, () => {
      server.off('error', reject)
      resolve()
    })
  })

  const addr = server.address() as AddressInfo
  const boundPort = addr.port
  const url = `http://${host}:${boundPort}`

  const heartbeat = setInterval(() => {
    for (const client of clients) {
      try {
        client.write(': keepalive\n\n')
      } catch {
        clients.delete(client)
      }
    }
  }, 15_000)
  heartbeat.unref()

  const close = async (): Promise<void> => {
    clearInterval(heartbeat)
    for (const client of clients) {
      try {
        client.end()
      } catch {
        // ignore
      }
    }
    clients.clear()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }

  return { server, host, port: boundPort, url, broadcast, close }
}
