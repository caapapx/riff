import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import {
  ApprovalInbox,
  isInboxCardKind,
  isInboxCardStatus,
  isInboxDecision,
  resolveInboxPath,
} from './inbox.mts'
import type { InboxCardInput, InboxCardKind, InboxCardStatus } from './inbox.mts'
import type { DailyTrendSummary } from './watch-daily.mts'
import type { MultiHostScanResult } from './watch-hosts.mts'
import type { MagpieTelemetrySnapshot } from './watch-magpie.mts'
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
  magpie?: MagpieTelemetrySnapshot | null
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
  inboxDbPath?: string
  inbox?: ApprovalInbox
  getState: () => WebStatePayload
  onAction: (req: WebActionRequest) => Promise<{ ok: boolean; notice?: string; error?: string }> | { ok: boolean; notice?: string; error?: string }
}

export type WatchWebServerHandle = {
  readonly server: Server
  readonly host: string
  readonly port: number
  readonly url: string
  broadcast: () => void
  broadcastInbox: () => void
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
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark">
<title>Ø RSI · Orbital Halftone Mission Control</title>
<style>
:root {
  color-scheme: dark;
  /* Orbital Halftone · Pure Monochrome Black & White */
  --void: #020203;
  --panel-bg: rgba(8, 8, 10, 0.74);
  --panel-log-bg: rgba(4, 4, 6, 0.68);
  --card-bg: rgba(255, 255, 255, 0.028);
  --card-hover: rgba(255, 255, 255, 0.06);
  --modal-bg: rgba(7, 7, 9, 0.95);

  --rim-panel: inset 0 1px 0 rgba(255, 255, 255, 0.14), inset 0 0 0 0.5px rgba(255, 255, 255, 0.09);
  --rim-card: inset 0 0 0 0.5px rgba(255, 255, 255, 0.085);
  --sep: rgba(255, 255, 255, 0.085);

  /* Monochrome Light Ramp */
  --incandescent: #FFFFFF;
  --champagne: #D4D4D8;
  --amber-burn: #71717A;
  --copper-deep: #3F3F46;

  /* Label Hierarchy */
  --label-1: rgba(255, 255, 255, 0.94);
  --label-2: rgba(228, 228, 231, 0.64);
  --label-3: rgba(161, 161, 170, 0.42);

  /* Restrained Semantic Status (dots & alerts only) */
  --green: #30D158;
  --orange: #FF9F0A;
  --red: #FF453A;

  --bloom: 0 0 18px rgba(255, 240, 212, 0.36);
  --r-panel: 14px;
  --r-card: 10px;
  --r-pill: 999px;
  --spring: cubic-bezier(0.22, 1.08, 0.36, 1);

  --scrollbar-thumb: rgba(232, 190, 130, 0.24);
  --scrollbar-track: transparent;
  --font-sans: -apple-system, BlinkMacSystemFont, "SF Pro Display", "SF Pro Text", "PingFang SC", "Hiragino Sans GB", sans-serif;
  --font-mono: ui-monospace, "SF Mono", Menlo, Monaco, Consolas, monospace;
  scrollbar-color: var(--scrollbar-thumb) var(--scrollbar-track);
  accent-color: var(--champagne);
}

@media (prefers-reduced-transparency: reduce) {
  :root {
    --panel-bg: rgba(10, 10, 12, 0.94);
    --panel-log-bg: rgba(8, 8, 10, 0.96);
    --card-bg: rgba(20, 19, 22, 0.92);
    --modal-bg: rgba(10, 10, 12, 0.98);
  }
}

@supports not (scrollbar-color: auto) {
  .scroller { scrollbar-width: auto; }
  .scroller::-webkit-scrollbar { width: 5px; height: 5px; }
  .scroller::-webkit-scrollbar-thumb { background: var(--scrollbar-thumb); border-radius: 999px; }
  .scroller::-webkit-scrollbar-track { background: transparent; }
}

*, *::before, *::after { box-sizing: border-box; }

html, body {
  margin: 0;
  padding: 0;
  height: 100%;
  background: var(--void);
  color: var(--label-1);
  font-family: var(--font-sans);
  font-size: 13px;
  line-height: 1.46;
  letter-spacing: -0.008em;
  -webkit-font-smoothing: antialiased;
  overflow: hidden;
}

.mono {
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
  user-select: text;
}

/* ── Full-Viewport Orbital Trajectory Canvas + 45° Halftone Dot Screen ─── */
.orbital-stage {
  position: fixed;
  inset: 0;
  z-index: 0;
  background: var(--void);
  pointer-events: none;
  overflow: hidden;
}

#dna-canvas {
  display: block;
  width: 100%;
  height: 100%;
}

/* 45-degree staggered diamond halftone dot-matrix filter over the dawn & trajectory */
.halftone-screen {
  position: absolute;
  inset: 0;
  background-image:
    radial-gradient(circle at 1px 1px, rgba(2, 2, 3, 0.72) 1.05px, transparent 1.15px),
    radial-gradient(circle at 3px 3px, rgba(2, 2, 3, 0.72) 1.05px, transparent 1.15px);
  background-size: 4px 4px;
  pointer-events: none;
}

/* ── App Shell ─────────────────────────────────────────────────────────── */
.app-shell {
  position: relative;
  z-index: 1;
  display: flex;
  flex-direction: column;
  height: 100dvh;
  width: 100vw;
  padding: 10px 14px 12px;
  gap: 10px;
  overflow: hidden;
}

/* ── Minimalist Mission Control Topbar ─────────────────────────────────── */
.topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  padding: 7px 14px;
  min-height: 46px;
  flex-shrink: 0;
  contain: layout style;
  border-radius: var(--r-panel);
  background: var(--panel-bg);
  backdrop-filter: blur(18px);
  -webkit-backdrop-filter: blur(18px);
  box-shadow: var(--rim-panel);
  user-select: none;
}

.brand-group {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  flex: 1 1 160px;
}

.brand-helix {
  width: 28px;
  height: 28px;
  flex-shrink: 0;
  display: block;
  image-rendering: pixelated;
  filter: drop-shadow(0 0 8px rgba(255, 244, 224, 0.36));
}

.brand-title {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
}

.brand-title strong {
  font-size: 14px;
  font-weight: 600;
  letter-spacing: -0.02em;
  color: var(--incandescent);
  text-shadow: 0 0 14px rgba(255, 240, 212, 0.25);
  white-space: nowrap;
}

.brand-title span {
  font-size: 11px;
  color: var(--label-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.nav-tabs {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.nav-tab {
  appearance: none;
  border: none;
  background: transparent;
  color: var(--label-3);
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  letter-spacing: 0.02em;
  padding: 6px 14px;
  border-radius: 8px;
  cursor: pointer;
  position: relative;
  white-space: nowrap;
  transition: color 160ms ease, background-color 160ms ease;
}

.nav-tab:hover {
  color: var(--label-1);
  background: rgba(255, 244, 224, 0.04);
}

.nav-tab[aria-selected="true"] {
  color: var(--incandescent);
  text-shadow: 0 0 12px rgba(255, 240, 212, 0.34);
}

.nav-tab[aria-selected="true"]::after {
  content: "";
  position: absolute;
  left: 14px;
  right: 14px;
  bottom: 0;
  height: 1.5px;
  background: linear-gradient(90deg, transparent, var(--incandescent), transparent);
  box-shadow: 0 0 10px rgba(255, 242, 216, 0.75);
}

.top-telemetry {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: nowrap;
  flex-shrink: 0;
  gap: 8px;
}

.stat-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 10px;
  border-radius: 8px;
  background: rgba(255, 246, 230, 0.035);
  box-shadow: var(--rim-card);
  font-size: 11.5px;
  color: var(--label-2);
  white-space: nowrap;
  flex-shrink: 0;
  contain: layout paint;
}

.chip-slot {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  font-variant-numeric: tabular-nums;
  overflow: hidden;
  height: 1.25em;
  line-height: 1.25em;
}
.chip-sep { color: var(--label-3); }
#ch-score { min-width: 2.5ch; }
#ch-tok { min-width: 5.5ch; }
#ch-cost { min-width: 7.5ch; color: var(--champagne); }
#ch-ttft { min-width: 9.5ch; justify-content: flex-start; }

.pulse-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--green);
  box-shadow: 0 0 8px rgba(48, 209, 88, 0.72);
}

@media (prefers-reduced-motion: no-preference) {
  .pulse-dot.live { animation: beacon 2.4s ease-in-out infinite; }
}
@keyframes beacon {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.42; transform: scale(0.82); }
}

.btn {
  appearance: none;
  border: none;
  background: rgba(255, 246, 230, 0.045);
  color: var(--label-2);
  font-family: inherit;
  font-size: 11.5px;
  font-weight: 500;
  padding: 5px 11px;
  border-radius: 8px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 28px;
  white-space: nowrap;
  flex-shrink: 0;
  box-shadow: var(--rim-card);
  transition: background-color 150ms ease, color 150ms ease, box-shadow 150ms ease, transform 140ms var(--spring);
  user-select: none;
}

.btn:hover {
  background: rgba(255, 246, 230, 0.10);
  color: var(--incandescent);
  box-shadow: inset 0 0 0 0.5px rgba(255, 244, 224, 0.22);
}

.btn:active { transform: scale(0.98); }

.btn-primary {
  background: var(--incandescent);
  color: #060608;
  font-weight: 600;
  box-shadow: 0 0 22px rgba(255, 240, 212, 0.22);
}

.btn-primary:hover {
  background: #ffffff;
  color: #020203;
  box-shadow: 0 0 26px rgba(255, 242, 216, 0.34);
}

.btn-danger {
  background: rgba(255, 69, 58, 0.14);
  color: #ff9c96;
  box-shadow: inset 0 0 0 0.5px rgba(255, 69, 58, 0.36);
}

/* ── Status Strip (Minimal Telemetry Notice) ───────────────────────────── */
.status-strip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 4px;
  min-height: 20px;
  font-size: 11.5px;
  user-select: none;
}

.banner-line {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 2px 10px;
  border-radius: 6px;
  background: rgba(8, 8, 10, 0.72);
  box-shadow: var(--rim-card);
  color: var(--label-2);
}

.banner-line.ok { color: var(--green); }
.banner-line.warn { color: var(--champagne); }
.banner-line.crit { color: var(--red); }

/* ── 3-Column Mission Control Grid ─────────────────────────────────────── */
.workspace-grid {
  display: grid;
  grid-template-columns: 288px minmax(0, 1fr) 364px;
  gap: 12px;
  flex: 1 1 0;
  min-height: 0;
  overflow: hidden;
}

@media (max-width: 1200px) {
  .workspace-grid { grid-template-columns: 248px minmax(0, 1fr) 312px; }
}

@media (max-width: 960px) {
  html, body { overflow: auto; }
  .app-shell { height: auto; min-height: 100dvh; }
  .workspace-grid { grid-template-columns: 1fr; overflow: visible; }
}

.mission-panel {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 11px;
  min-height: 0;
  padding: 13px 14px;
  border-radius: var(--r-panel);
  background: var(--panel-bg);
  backdrop-filter: blur(18px);
  -webkit-backdrop-filter: blur(18px);
  box-shadow: var(--rim-panel), 0 20px 50px rgba(0, 0, 0, 0.56);
}

.mission-panel.void-log {
  background: var(--panel-log-bg);
}

/* Precision corner tick marks */
.mission-panel::before {
  content: "+";
  position: absolute;
  top: 5px;
  right: 8px;
  font-family: var(--font-mono);
  font-size: 9px;
  color: rgba(255, 244, 224, 0.16);
  pointer-events: none;
}

.col-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 7px;
  border-bottom: 0.5px solid var(--sep);
  user-select: none;
}

.col-title {
  font-size: 12.5px;
  font-weight: 600;
  letter-spacing: 0.03em;
  text-transform: uppercase;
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
  gap: 9px;
  padding-right: 2px;
  scrollbar-width: thin;
}

/* ── Precision Hairline Cards ──────────────────────────────────────────── */
.card {
  position: relative;
  flex-shrink: 0;
  border-radius: var(--r-card);
  padding: 12px 13px;
  background: var(--card-bg);
  box-shadow: var(--rim-card);
  transition: background-color 160ms ease, box-shadow 180ms ease;
  overflow: hidden;
}

.card.interactive { cursor: pointer; }
.card.interactive:hover {
  background: var(--card-hover);
  box-shadow: inset 0 0 0 0.5px rgba(255, 244, 224, 0.18);
}

/* Left telemetry list items */
.fleet-item {
  position: relative;
  overflow: hidden;
  isolation: isolate;
  flex-shrink: 0;
  padding: 9px 11px;
  border-radius: 8px;
  background: rgba(255, 248, 236, 0.018);
  border-bottom: 0.5px solid var(--sep);
  cursor: pointer;
  transition: background-color 180ms ease, box-shadow 180ms ease;
  will-change: transform, opacity;
}

.fleet-item > * { position: relative; z-index: 1; }

.fleet-item:hover { background: rgba(255, 255, 255, 0.045); }

.fleet-item.selected {
  background-color: rgba(16, 16, 18, 0.82);
  background-image:
    radial-gradient(circle, rgba(255, 255, 255, 0.16) 1px, transparent 1.15px),
    radial-gradient(circle, rgba(255, 255, 255, 0.08) 1px, transparent 1.15px);
  background-size: 4px 4px;
  background-position: 0 0, 2px 2px;
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.24);
}

.fleet-item.selected::before,
.fleet-item.selected::after {
  content: "";
  position: absolute;
  inset: -30%;
  pointer-events: none;
  z-index: 0;
  -webkit-mask-image: radial-gradient(circle, #000 1.2px, transparent 1.3px);
  mask-image: radial-gradient(circle, #000 1.2px, transparent 1.3px);
  -webkit-mask-size: 4px 4px;
  mask-size: 4px 4px;
  will-change: transform, opacity;
}

.fleet-item.selected::before {
  background: radial-gradient(ellipse 68% 92% at 50% 50%,
    transparent 24%,
    rgba(255, 255, 255, 0.44) 44%,
    rgba(212, 212, 218, 0.20) 58%,
    transparent 74%);
  animation: pxOceanWaveA 5.8s ease-in-out infinite;
}

.fleet-item.selected::after {
  background: radial-gradient(ellipse 62% 84% at 50% 50%,
    transparent 28%,
    rgba(255, 255, 255, 0.34) 46%,
    rgba(180, 180, 188, 0.15) 60%,
    transparent 76%);
  animation: pxOceanWaveB 7.4s ease-in-out -3.1s infinite;
}

.fleet-item.selected .fleet-title {
  font-family: var(--font-mono);
  letter-spacing: 0.02em;
  color: var(--incandescent) !important;
  text-shadow: 1px 0 0 rgba(255, 255, 255, 0.24), 0 0 10px rgba(255, 255, 255, 0.18);
}

.fleet-item.selected .fleet-model,
.fleet-item.selected .fleet-meta {
  letter-spacing: 0.03em;
}

@keyframes pxOceanWaveA {
  0%   { transform: translate(-42%, 8%) scale(0.72); opacity: 0.05; }
  38%  { opacity: 0.82; }
  75%  { opacity: 0.36; }
  100% { transform: translate(44%, -8%) scale(1.28); opacity: 0.05; }
}
@keyframes pxOceanWaveB {
  0%   { transform: translate(38%, -10%) scale(0.68); opacity: 0.04; }
  42%  { opacity: 0.68; }
  78%  { opacity: 0.28; }
  100% { transform: translate(-40%, 10%) scale(1.24); opacity: 0.04; }
}
@media (prefers-reduced-motion: reduce) {
  .fleet-item.selected::before,
  .fleet-item.selected::after { animation: none; opacity: 0.22; }
}

.badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1.5px 7px;
  border-radius: 5px;
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.04em;
  background: rgba(255, 246, 230, 0.06);
  color: var(--label-2);
  user-select: none;
}

.badge-warm { background: rgba(232, 190, 130, 0.14); color: var(--champagne); }
.badge-green { background: rgba(48, 209, 88, 0.13); color: var(--green); }
.badge-orange { background: rgba(255, 159, 10, 0.14); color: var(--orange); }
.badge-red { background: rgba(255, 69, 58, 0.15); color: var(--red); }

/* ── Left Fleet Controls ───────────────────────────────────────────────── */
.filter-row {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  user-select: none;
}

.filter-pill {
  appearance: none;
  border: none;
  background: rgba(255, 246, 230, 0.035);
  color: var(--label-3);
  font-family: var(--font-mono);
  font-size: 10.5px;
  padding: 3px 8px;
  border-radius: 6px;
  cursor: pointer;
  transition: color 140ms ease, background-color 140ms ease;
}

.filter-pill:hover { color: var(--label-1); background: rgba(255, 246, 230, 0.08); }
.filter-pill[aria-pressed="true"] {
  background: rgba(255, 246, 230, 0.14);
  color: var(--incandescent);
  box-shadow: inset 0 0 0 0.5px rgba(255, 244, 224, 0.22);
}

.search-input {
  width: 100%;
  padding: 6.5px 10px;
  border-radius: 7px;
  border: none;
  background: rgba(0, 0, 0, 0.48);
  box-shadow: var(--rim-card);
  color: var(--label-1);
  font-family: inherit;
  font-size: 12px;
}

.search-input::placeholder { color: var(--label-3); }
.search-input:focus {
  outline: none;
  box-shadow: inset 0 0 0 1px rgba(232, 190, 130, 0.48);
}

.alert-callout {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 10px;
  border-radius: 8px;
  background:
    radial-gradient(circle at 2px 2px, rgba(255, 69, 58, 0.16) 1px, transparent 1.2px) 0 0 / 5px 5px,
    rgba(255, 69, 58, 0.09);
  box-shadow: inset 0 0 0 0.5px rgba(255, 69, 58, 0.34);
  color: #ffb4af;
  font-size: 11.5px;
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

/* ── Center Hero: Ghost Watermark + Dot-Matrix Health Ring + Launch Track ─ */
.hero-ghost {
  position: absolute;
  right: 14px;
  top: -8px;
  font-family: var(--font-mono);
  font-size: 82px;
  font-weight: 700;
  line-height: 1;
  letter-spacing: -0.05em;
  color: rgba(255, 246, 230, 0.048);
  pointer-events: none;
  user-select: none;
}

.hero-grid {
  position: relative;
  z-index: 1;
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

.health-ring-svg { width: 68px; height: 68px; transform: rotate(-90deg); }

.health-ring-val {
  position: absolute;
  display: flex;
  flex-direction: column;
  align-items: center;
  line-height: 1.05;
}

.health-ring-val strong {
  font-size: 19px;
  font-weight: 700;
  letter-spacing: -0.03em;
  text-shadow: var(--bloom);
}

.health-ring-val span {
  font-size: 9px;
  color: var(--label-3);
  letter-spacing: 0.08em;
  text-transform: uppercase;
}

.kpi-strip {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
  margin-top: 9px;
}

.kpi-tile {
  padding: 8px 10px;
  border-radius: 8px;
  background: rgba(0, 0, 0, 0.36);
  box-shadow: var(--rim-card);
}

.kpi-tile .k-lbl { font-size: 10.5px; color: var(--label-3); letter-spacing: 0.02em; }
.kpi-tile .k-val {
  font-size: 13px;
  font-weight: 600;
  color: var(--incandescent);
  margin-top: 2px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* Horizontal 7-Node Launch Trajectory Track */
.launch-track {
  position: relative;
  z-index: 1;
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
  margin-top: 12px;
  user-select: none;
}

.launch-node {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 8px;
  border-radius: 6px;
  font-size: 11px;
  background: rgba(255, 246, 230, 0.03);
  color: var(--label-3);
  cursor: pointer;
  border: none;
  font-family: inherit;
  transition: background-color 140ms ease, color 140ms ease, box-shadow 140ms ease, transform 120ms var(--spring);
}
.launch-node:hover { background: rgba(255, 246, 230, 0.09); color: var(--label-1); }
.launch-node:active { transform: scale(0.96); }
.launch-node.filtered { box-shadow: inset 0 0 0 1px var(--champagne), 0 0 12px rgba(232, 190, 130, 0.25); }

.launch-node.done {
  color: var(--champagne);
  background: rgba(232, 190, 130, 0.09);
}

.launch-node.current {
  background: var(--incandescent);
  color: #060608;
  font-weight: 600;
  box-shadow: 0 0 18px rgba(255, 242, 216, 0.34);
}

.launch-sep {
  color: rgba(255, 244, 224, 0.16);
  font-size: 10px;
}

.action-grid-3 {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}

.action-grid-3 .btn { padding: 7px 10px; }

/* ── Halftone Dot-Matrix Raster Progress Bars ──────────────────────────── */
.meter-list {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px 16px;
  margin-top: 11px;
}

.meter-item { display: flex; flex-direction: column; gap: 5px; }
.meter-head { display: flex; justify-content: space-between; font-size: 11.5px; color: var(--label-2); }

.raster-track {
  height: 6px;
  border-radius: 2px;
  background: repeating-linear-gradient(
    90deg,
    rgba(255, 244, 224, 0.10) 0px,
    rgba(255, 244, 224, 0.10) 3px,
    transparent 3px,
    transparent 5px
  );
  overflow: hidden;
}

.raster-fill {
  height: 100%;
  transition: width 420ms var(--spring);
  mask-image: repeating-linear-gradient(90deg, #000 0px, #000 3px, transparent 3px, transparent 5px);
  -webkit-mask-image: repeating-linear-gradient(90deg, #000 0px, #000 3px, transparent 3px, transparent 5px);
}

.raster-fill.thermal { background: linear-gradient(90deg, var(--copper-deep), var(--champagne), var(--incandescent)); }
.raster-fill.green { background: linear-gradient(90deg, #1f7a3a, var(--green)); }
.raster-fill.orange { background: linear-gradient(90deg, var(--amber-burn), var(--orange)); }
.raster-fill.red { background: linear-gradient(90deg, #8c2320, var(--red)); }

.lanes-grid {
  flex-shrink: 0;
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 9px;
}

@media (max-width: 1080px) { .lanes-grid { grid-template-columns: 1fr; } }

.gate-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 6px 6px;
  margin: 0 -6px;
  border-radius: 6px;
  border-bottom: 0.5px solid var(--sep);
  cursor: pointer;
  transition: background-color 140ms ease;
}
.gate-row:hover { background: rgba(255, 246, 230, 0.055); }
.gate-row:last-child { border-bottom: none; padding-bottom: 4px; }

/* ── Right Column: Swimlane Matrix + Void Console Log ──────────────────── */
.right-split {
  display: grid;
  grid-template-rows: minmax(272px, 50%) minmax(0, 1fr);
  gap: 12px;
  min-height: 0;
  overflow: hidden;
}

.swimlane-row {
  display: grid;
  grid-template-columns: 58px 1fr;
  align-items: center;
  gap: 8px;
  font-size: 11px;
  margin-bottom: 5px;
}

.swim-cells { display: flex; gap: 2.5px; overflow: hidden; }

.swim-cell {
  width: 6px;
  height: 9px;
  border-radius: 1.5px;
  background: rgba(255, 244, 224, 0.065);
  flex-shrink: 0;
  cursor: pointer;
  transition: transform 120ms var(--spring), filter 120ms ease;
}
.swim-cell:hover { transform: scale(1.45); filter: brightness(1.3); }

.swim-caption {
  font-family: var(--font-mono);
  font-size: 10.5px;
  color: var(--champagne);
  min-height: 15px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.swim-cell.c-gate { background: var(--champagne); }
.swim-cell.c-edit { background: var(--orange); }
.swim-cell.c-test { background: var(--green); }
.swim-cell.c-stall { background: var(--red); }
.swim-cell.c-io { background: var(--incandescent); }

.log-feed {
  font-family: var(--font-mono);
  font-size: 11.2px;
  line-height: 1.55;
  display: flex;
  flex-direction: column;
  gap: 3px;
  user-select: text;
}

.log-line {
  display: grid;
  grid-template-columns: 38px 54px minmax(0, 1fr);
  gap: 6px;
  padding: 2.5px 5px;
  border-radius: 5px;
  cursor: pointer;
  transition: background-color 140ms ease;
}

.log-line:hover { background: rgba(255, 244, 224, 0.055); }
.log-line.hl { background: rgba(232, 190, 130, 0.16); box-shadow: inset 2px 0 0 var(--champagne); }

.log-jump-pill {
  position: absolute;
  left: 50%;
  bottom: 12px;
  transform: translateX(-50%);
  padding: 4px 12px;
  border-radius: var(--r-pill);
  border: none;
  background: var(--incandescent);
  color: #060608;
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
  box-shadow: 0 6px 22px rgba(0, 0, 0, 0.72), 0 0 14px rgba(255, 242, 216, 0.36);
  z-index: 4;
  display: none;
}
.log-jump-pill.visible { display: inline-flex; align-items: center; gap: 5px; }

/* ── Gameye-style Vertical Odometer Digit Roll ─────────────────────────── */
.roll-wrap {
  display: inline-flex;
  align-items: baseline;
  font-variant-numeric: tabular-nums;
  line-height: 1.22;
}
.roll-static {
  display: inline-block;
  height: 1.22em;
  line-height: 1.22em;
  white-space: pre;
}
.roll-digit {
  display: inline-block;
  width: 1ch;
  height: 1.22em;
  line-height: 1.22em;
  overflow: hidden;
  text-align: center;
  vertical-align: bottom;
}
.roll-col {
  display: flex;
  flex-direction: column;
  will-change: transform;
}
.roll-col > span {
  display: block;
  height: 1.22em;
  line-height: 1.22em;
}
@keyframes rollUp {
  from { transform: translateY(0); }
  to { transform: translateY(-50%); }
}
@media (prefers-reduced-motion: no-preference) {
  .roll-col.anim { animation: rollUp 320ms cubic-bezier(0.22, 1, 0.36, 1) forwards; }
}
@media (prefers-reduced-motion: reduce) {
  .roll-col.anim { transform: translateY(-50%); }
}

/* ── Live Delta Flash, Loading State & Toast ───────────────────────────── */
@keyframes deltaFlash {
  0% { color: var(--incandescent); text-shadow: 0 0 16px rgba(255, 240, 210, 0.85); }
  100% { text-shadow: none; }
}
@media (prefers-reduced-motion: no-preference) {
  .delta-flash { animation: deltaFlash 700ms ease-out; }
  .btn.is-loading { opacity: 0.72; pointer-events: none; }
  .btn.is-loading::before {
    content: "";
    width: 10px;
    height: 10px;
    border-radius: 50%;
    border: 1.5px solid currentColor;
    border-top-color: transparent;
    display: inline-block;
    animation: spinBtn 0.7s linear infinite;
  }
}
@keyframes spinBtn { to { transform: rotate(360deg); } }

.delta-tag {
  font-size: 10px;
  color: var(--champagne);
  margin-left: 4px;
  font-weight: 600;
}

.magpie-strip {
  margin-top: 10px;
  padding: 7px 9px;
  border-radius: 7px;
  border-top: 0.5px solid var(--sep);
  background: rgba(255, 246, 230, 0.025);
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 11px;
  cursor: pointer;
  transition: background-color 140ms ease;
}
.magpie-strip:hover { background: rgba(232, 190, 130, 0.09); }

.toast-stack {
  position: fixed;
  right: 16px;
  bottom: 16px;
  z-index: 40;
  display: flex;
  flex-direction: column;
  gap: 7px;
  pointer-events: none;
}

.toast-item {
  padding: 7px 13px;
  border-radius: 9px;
  background: rgba(16, 16, 20, 0.94);
  color: var(--incandescent);
  font-size: 12px;
  box-shadow: inset 0 1px 0 rgba(255, 244, 224, 0.22), inset 0 0 0 0.5px rgba(255, 244, 224, 0.14), 0 12px 32px rgba(0, 0, 0, 0.68);
  backdrop-filter: blur(16px);
  transition: opacity 220ms ease, transform 220ms var(--spring);
}
.toast-item.out { opacity: 0; transform: translateY(6px); }

.hotkey-hint {
  color: var(--label-3);
  font-size: 10.5px;
  font-family: var(--font-mono);
}

.cmd-box {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 10px;
  border-radius: 8px;
  background: rgba(0, 0, 0, 0.52);
  box-shadow: var(--rim-card);
  font-family: var(--font-mono);
  font-size: 11.5px;
  color: var(--champagne);
}
.log-ts { color: var(--label-3); }
.log-actor { color: var(--champagne); font-weight: 500; overflow: hidden; text-overflow: ellipsis; }
.log-msg { color: var(--label-2); word-break: break-word; }
.log-msg.lvl-warn { color: var(--orange); }
.log-msg.lvl-crit { color: var(--red); font-weight: 600; }
.log-msg.lvl-ok { color: var(--green); }

/* ── Replay Control Bar ────────────────────────────────────────────────── */
.replay-bar {
  display: none;
  align-items: center;
  gap: 8px;
  padding: 6px 12px;
  border-radius: 10px;
  background: rgba(14, 14, 16, 0.86);
  backdrop-filter: blur(20px);
  -webkit-backdrop-filter: blur(20px);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.16), inset 0 0 0 0.5px rgba(255, 255, 255, 0.22);
  flex-shrink: 0;
}
.replay-bar.visible { display: flex; }
.replay-slider {
  flex: 1 1 auto;
  min-width: 120px;
  accent-color: var(--champagne);
  cursor: pointer;
  height: 4px;
}
.replay-meta {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--champagne);
  white-space: nowrap;
}

/* ── View Transitions & Top-Layer Dialog ───────────────────────────────── */
.center-view-body { view-transition-name: center-panel; }

@media (prefers-reduced-motion: reduce) {
  ::view-transition-group(*),
  ::view-transition-old(*),
  ::view-transition-new(*) { animation: none !important; }
}

dialog#inspector {
  margin: auto;
  width: min(640px, calc(100vw - 32px));
  max-height: min(80dvh, 620px);
  padding: 0;
  border-radius: 14px;
  border: none;
  background: var(--modal-bg);
  backdrop-filter: blur(28px);
  -webkit-backdrop-filter: blur(28px);
  color: var(--label-1);
  box-shadow: inset 0 1px 0 rgba(255, 244, 224, 0.22), inset 0 0 0 0.5px rgba(255, 244, 224, 0.14), 0 32px 90px rgba(0, 0, 0, 0.82);
  opacity: 0;
  transition-property: opacity, transform, display, overlay;
  transition-duration: 0.22s;
  transition-timing-function: ease-out;
  transition-behavior: allow-discrete;
}

@media (prefers-reduced-motion: no-preference) {
  dialog#inspector { transform: translateY(8px) scale(0.97); }
}

dialog#inspector[open]:where(:not([data-closing])) {
  opacity: 1;
  @starting-style { opacity: 0; }
  @media (prefers-reduced-motion: no-preference) {
    transform: translateY(0) scale(1);
    @starting-style { transform: translateY(8px) scale(0.97); }
  }
}

dialog#inspector::backdrop {
  background-color: rgba(0, 0, 0, 0);
  backdrop-filter: blur(0px);
  transition-property: background-color, backdrop-filter, display, overlay;
  transition-duration: 0.22s;
  transition-timing-function: ease-out;
  transition-behavior: allow-discrete;
}

dialog#inspector[open]:where(:not([data-closing]))::backdrop {
  background-color: rgba(0, 0, 0, 0.68);
  backdrop-filter: blur(6px);
  @starting-style { background-color: rgba(0, 0, 0, 0); backdrop-filter: blur(0px); }
}

@media (prefers-reduced-motion: reduce) {
  dialog#inspector, dialog#inspector::backdrop { transition-duration: 0.08s; }
}

.modal-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 13px 16px;
  border-bottom: 0.5px solid var(--sep);
  user-select: none;
}

.modal-body {
  padding: 15px 16px;
  overflow-y: auto;
  max-height: calc(80dvh - 60px);
  display: flex;
  flex-direction: column;
  gap: 10px;
  user-select: text;
}

.table-lite { width: 100%; border-collapse: collapse; font-size: 12px; }
.table-lite th, .table-lite td { text-align: left; padding: 7px 8px; border-bottom: 0.5px solid var(--sep); }
.table-lite th { color: var(--label-3); font-weight: 500; white-space: nowrap; }

/* ── Approval Inbox View ───────────────────────────────────────────────── */
.inbox-split {
  display: grid;
  grid-template-columns: minmax(220px, 0.92fr) minmax(0, 1.38fr);
  gap: 11px;
  align-items: start;
}
@media (max-width: 1180px) {
  .inbox-split { grid-template-columns: 1fr; }
}
.inbox-list {
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.inbox-row {
  padding: 9px 11px;
  border-radius: 9px;
  background: var(--card-bg);
  box-shadow: var(--rim-card);
  cursor: pointer;
  transition: background-color 140ms ease, box-shadow 140ms ease;
}
.inbox-row:hover {
  background: var(--card-hover);
  box-shadow: inset 0 0 0 0.5px rgba(255, 244, 224, 0.20);
}
.inbox-row.selected {
  background: rgba(255, 255, 255, 0.065);
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.28);
}
.inbox-pre {
  margin: 6px 0 0;
  padding: 9px 10px;
  border-radius: 8px;
  background: rgba(0, 0, 0, 0.56);
  box-shadow: var(--rim-card);
  color: var(--champagne);
  font-family: var(--font-mono);
  font-size: 11px;
  line-height: 1.48;
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 210px;
  overflow-y: auto;
}
.inbox-textarea {
  width: 100%;
  min-height: 66px;
  resize: vertical;
  padding: 8px 10px;
  border-radius: 8px;
  border: none;
  background: rgba(0, 0, 0, 0.52);
  box-shadow: var(--rim-card);
  color: var(--label-1);
  font-family: inherit;
  font-size: 12px;
  line-height: 1.45;
  box-sizing: border-box;
}
.inbox-textarea::placeholder { color: var(--label-3); }
.inbox-textarea:focus {
  outline: none;
  box-shadow: inset 0 0 0 1px rgba(232, 190, 130, 0.48);
}
.inbox-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 7px;
  margin-top: 9px;
}
.btn-approve {
  background: rgba(48, 209, 88, 0.16);
  color: var(--green);
  box-shadow: inset 0 0 0 0.5px rgba(48, 209, 88, 0.42);
}
.btn-approve:hover {
  background: rgba(48, 209, 88, 0.26);
  color: #b7ffd0;
}
</style>
</head>
<body>
<div class="orbital-stage" aria-hidden="true">
  <canvas id="dna-canvas"></canvas>
  <div class="halftone-screen"></div>
</div>

<div class="app-shell">
  <header class="topbar">
    <div class="brand-group">
      <canvas id="brand-helix" class="brand-helix" width="56" height="56" aria-hidden="true"></canvas>
      <div class="brand-title">
        <strong id="brand-name">RSI ORBITAL</strong>
        <span id="brand-sub" class="mono">connecting...</span>
      </div>
    </div>

    <nav class="nav-tabs" role="tablist" aria-label="Console Views">
      <button class="nav-tab" role="tab" data-view="ops" aria-selected="true" id="tab-ops">01 OPS</button>
      <button class="nav-tab" role="tab" data-view="cost" aria-selected="false" id="tab-cost">02 COST</button>
      <button class="nav-tab" role="tab" data-view="retro" aria-selected="false" id="tab-retro">03 RETRO</button>
      <button class="nav-tab" role="tab" data-view="inbox" aria-selected="false" id="tab-inbox"><span id="tab-inbox-label">04 INBOX</span><span class="badge badge-orange mono" id="inbox-tab-badge" style="display:none;margin-left:5px">0</span></button>
    </nav>

    <div class="top-telemetry">
      <div class="stat-pill mono" id="chip-health"><span id="ch-dot">●</span><span class="chip-slot" id="ch-score">--</span><span class="chip-sep">·</span><span class="chip-slot" id="ch-tok">--</span><span class="chip-sep" id="ch-cost-sep" style="display:none">·</span><span class="chip-slot" id="ch-cost" style="display:none"></span><span class="chip-sep" id="ch-ttft-sep" style="display:none">·</span><span class="chip-slot" id="ch-ttft" style="display:none"></span></div>
      <div class="stat-pill mono"><span class="pulse-dot live" id="sse-dot"></span><span id="sse-status">SSE LIVE</span></div>
      <button class="btn mono" id="btn-replay" type="button" title="Replay current session history">▶ Replay</button>
      <button class="btn mono" id="btn-window" type="button">W:ALL</button>
      <button class="btn mono" id="btn-lang" type="button">中|EN</button>
      <button class="btn" id="btn-refresh" type="button" title="Refresh">↻</button>
    </div>
  </header>

  <div class="status-strip">
    <div class="banner-line ok" id="action-banner">● Connecting to live observability stream…</div>
    <div style="display:flex;align-items:center;gap:10px">
      <span class="hotkey-hint" id="hotkey-hint">1-4 Views · / Search · ↑↓ Fleet · R Refresh</span>
      <div class="banner-line mono" id="status-notice" style="display:none"></div>
    </div>
  </div>

  <div class="replay-bar" id="replay-bar" aria-label="Session Replay Controls">
    <span class="badge badge-warm mono" id="replay-badge">REPLAY</span>
    <button class="btn mono" id="btn-replay-prev" type="button" title="Step back">◀</button>
    <button class="btn btn-primary mono" id="btn-replay-play" type="button">⏸</button>
    <button class="btn mono" id="btn-replay-next" type="button" title="Step forward">▶|</button>
    <input class="replay-slider" id="replay-slider" type="range" min="0" max="1" value="0" aria-label="Replay position">
    <span class="replay-meta" id="replay-meta">0 / 0</span>
    <button class="btn mono" id="btn-replay-speed" type="button">1x</button>
    <button class="btn mono" id="btn-replay-exit" type="button">✕ Exit</button>
  </div>

  <main class="workspace-grid">
    <!-- Left Column: Multi-Host Telemetry -->
    <section class="mission-panel" aria-label="Multi-Host Session Fleet">
      <div class="col-header">
        <h2 class="col-title" id="fleet-title">TELEMETRY FLEET</h2>
        <span class="badge badge-warm mono" id="fleet-count">0</span>
      </div>
      <div class="filter-row" id="host-filters"></div>
      <input class="search-input" id="fleet-search" type="search" placeholder="Filter session / host / model…">
      <div class="scroller" id="fleet-list"></div>
      <div id="fleet-alert-slot"></div>
    </section>

    <!-- Center Column: Mission Control -->
    <section class="mission-panel" aria-label="RSI Mission Control">
      <div class="col-header">
        <h2 class="col-title" id="center-heading" tabindex="-1">01 RSI MISSION CONTROL</h2>
        <div style="display:flex;gap:6px;align-items:center">
          <span class="badge mono" id="center-target">--</span>
          <button class="btn btn-primary" id="btn-ai-top" type="button">Fast AI Audit</button>
          <button class="btn" id="btn-export-top" type="button">Export Draft</button>
        </div>
      </div>
      <div class="scroller center-view-body" id="center-body"></div>
    </section>

    <!-- Right Column: Swimlane Matrix + Void Console Log -->
    <aside class="right-split" aria-label="Swimlane and Live Logs">
      <section class="mission-panel">
        <div class="col-header">
          <h2 class="col-title" id="swim-title">SWIMLANE · ATTRIBUTION</h2>
          <span class="badge badge-warm mono" id="swim-badge">LIVE</span>
        </div>
        <div class="scroller" id="swim-body"></div>
      </section>

      <section class="mission-panel void-log">
        <div class="col-header">
          <h2 class="col-title" id="log-title">RUNTIME LOG · tail -f</h2>
          <div style="display:flex;gap:5px;align-items:center">
            <span class="badge badge-warm mono" id="log-phase-chip" style="display:none;cursor:pointer" title="Click to clear the phase filter"></span>
            <button class="filter-pill" data-loglvl="all" aria-pressed="true" type="button">ALL</button>
            <button class="filter-pill" data-loglvl="warn" aria-pressed="false" type="button">WARN+</button>
            <button class="btn" id="btn-clear-log" type="button" style="padding:2.5px 8px;font-size:10.5px">Clear</button>
          </div>
        </div>
        <div class="scroller log-feed" id="log-body"></div>
        <button class="log-jump-pill" id="btn-log-jump" type="button">↓ 0</button>
      </section>
    </aside>
  </main>
</div>

<dialog id="inspector" closedby="any" aria-labelledby="modal-title">
  <div class="modal-head">
    <strong id="modal-title" style="font-size:13.5px;letter-spacing:0.01em">Details</strong>
    <button class="btn" id="btn-close-modal" type="button">Esc / Close</button>
  </div>
  <div class="modal-body" id="modal-body"></div>
</dialog>

<div class="toast-stack" id="toast-stack" aria-live="polite"></div>

<script>
(() => {
  'use strict';

  const state = {
    data: null,
    view: 'ops',
    hostFilter: 'all',
    searchQuery: '',
    logLevel: 'all',
    phaseLogFilter: null,
    clearedLogBeforeTs: 0,
    unreadLogs: 0,
    lastLogCount: 0,
    highlightLogIdx: -1,
    prevMetrics: null,
    lastDelta: { tok: 0, cost: 0, atMs: 0 },
    fleetOrder: [],
    replayDragging: false,
    inbox: { counts: { total: 0, pending: 0, approved: 0, rejected: 0, rework: 0 }, cards: [] },
    inboxFilter: 'all',
    selectedInboxId: null,
    inboxDrafts: {},
  };

  const telemetryPackets = [];
  function emitTelemetryPacket() {
    if (reduceMotionQuery.matches) return;
    if (telemetryPackets.length < 6) {
      telemetryPackets.push({ u: 0, speed: 0.016 + Math.random() * 0.008 });
    }
  }

  function showToast(msg) {
    const stack = document.getElementById('toast-stack');
    if (!stack || !msg) return;
    const el = document.createElement('div');
    el.className = 'toast-item mono';
    el.textContent = msg;
    stack.appendChild(el);
    setTimeout(() => {
      el.classList.add('out');
      setTimeout(() => el.remove(), 240);
    }, 2600);
  }

  async function copyText(text, btn) {
    try {
      await navigator.clipboard.writeText(text);
      if (btn) {
        const orig = btn.textContent;
        btn.textContent = t('✓ 已复制', '✓ Copied');
        setTimeout(() => { btn.textContent = orig; }, 1600);
      }
      showToast(t('✓ 已复制到剪贴板', '✓ Copied to clipboard'));
    } catch {
      showToast(t('复制失败（浏览器限制）', 'Copy failed'));
    }
  }

  function fmtCountdown(iso) {
    if (!iso) return '--';
    const ms = Date.parse(iso) - Date.now();
    if (!Number.isFinite(ms)) return '--';
    if (ms <= 0) return t('已重置', 'reset');
    const mins = Math.floor(ms / 60000);
    const d = Math.floor(mins / 1440);
    const h = Math.floor((mins % 1440) / 60);
    const m = mins % 60;
    if (d > 0) return 'T-' + d + 'd ' + String(h).padStart(2, '0') + 'h';
    return 'T-' + h + 'h ' + String(m).padStart(2, '0') + 'm';
  }

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  function rollNum(el, nextText) {
    if (!el) return;
    const next = String(nextText ?? '');
    const prev = el.dataset.rollVal;
    if (prev === next) return;
    el.dataset.rollVal = next;
    if (prev === undefined || reduceMotionQuery.matches) {
      el.textContent = next;
      return;
    }
    const maxLen = Math.max(prev.length, next.length);
    const pPad = prev.padStart(maxLen, ' ');
    const nPad = next.padStart(maxLen, ' ');
    let html = '<span class="roll-wrap">';
    for (let i = 0; i < maxLen; i++) {
      const pc = pPad[i];
      const nc = nPad[i];
      if (nc === ' ' && pc !== ' ') continue;
      if (pc !== nc && nc >= '0' && nc <= '9' && pc >= '0' && pc <= '9') {
        html += '<span class="roll-digit"><span class="roll-col anim"><span>' + pc + '</span><span>' + nc + '</span></span></span>';
      } else {
        html += '<span class="roll-static">' + esc(nc) + '</span>';
      }
    }
    html += '</span>';
    el.innerHTML = html;
  }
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
  const healthColor = (score) => score >= 85 ? '#30D158' : score >= 70 ? '#E8BE82' : score >= 50 ? '#FF9F0A' : '#FF453A';
  const lang = () => state.data?.ui?.lang === 'zh' ? 'zh' : 'en';
  const t = (zh, en) => lang() === 'en' ? en : zh;
  const locGateLabel = (ck) => {
    if (lang() !== 'en') return ck.label;
    if (ck.stage === 'pre_code') return 'Pre-Code: Weigh / Contract';
    if (ck.stage === 'pre_claim') return 'Pre-Claim: L4 + Reviewer';
    if (ck.stage === 'pre_commit') return 'Pre-Commit: Slice / Ledger / Handoff';
    return ck.label;
  };
  const locGateDetail = (ck) => {
    if (lang() !== 'en') return ck.detail;
    const d = String(ck.detail || '');
    if (d === '待决策') return 'Pending decision';
    if (d === '未先走 rsi-weigh 直接写码') return 'Edited without rsi-weigh';
    if (d === '待测试/L4/独审') return 'Pending test / L4 / review';
    if (d === '已改码但零验证/零独审') return 'Code edited with 0 verify / 0 review';
    if (d === '缺 RSI sqlite 观测账本') return 'Missing RSI sqlite ledger';
    if (d === '未采集仓库快照，提交/账本不可验证') return 'No repo snapshot; unverifiable';
    if (d === '委托验证缺证据回执，状态不可验证') return 'Delegation missing receipt';
    if (d === '独审子代理心跳超窗，状态不可验证') return 'Reviewer heartbeat stale';
    if (d === '独审子代理失联且缺 L4/单测，状态不可验证') return 'Reviewer unreachable & no L4/test';
    return d
      .replace(/^缺\\s*/, 'Missing ')
      .replace('L4验收', 'L4')
      .replace('独审', 'Review')
      .replace(/^脏文件=(\\d+)\\s+提交=(\\d+)$/, 'dirty=$1 commits=$2')
      .replace(/^越界\\((\\d+)文件\\/0提交\\)$/, 'Over-limit ($1 files / 0 commits)')
      .replace(/^已切片提交\\s+(\\d+)\\s+次$/, '$1 slice commit(s)');
  };
  const locLane = (lane) => {
    if (lang() !== 'en') return lane;
    const label = lane.id === 'main' ? 'main · Primary' : lane.id === 'reviewer' ? 'rsi-reviewer · Audit' : lane.label;
    const role = lane.id === 'l4'
      ? 'Live interaction + evidence gate'
      : String(lane.role || '').replace(/^(\\d+)\\s*席只读$/, '$1 read-only seat(s)');
    const currentAction = lane.currentAction === '尚未派发独立审查员'
      ? 'No independent reviewer dispatched'
      : String(lane.currentAction || '').replace('[盲读重]', '[heavy read]');
    const detail = lane.detail === '缺独审回执'
      ? 'No reviewer receipt'
      : String(lane.detail || '')
          .replace(/^(T\\d+\\.s\\d+)\\s+改(\\d+)\\s+测(\\d+)$/, '$1 edits:$2 tests:$3')
          .replace(/^浏览器\\s+(\\d+)\\s+次\\s*·\\s*pack\\s+(\\d+)\\s+次$/, 'browser $1 · pack $2');
    return { ...lane, label, role, currentAction, detail };
  };
  const locAlert = (a) => {
    if (lang() !== 'en') return a.message;
    switch (a.code) {
      case 'sleep_polling': return 'sleep polling x' + a.count + ' (~' + a.estimatedWastedTokens + ' tokens wasted)';
      case 'heavy_reviewer_blind_read': return 'reviewer blind-read >1MB (no scoped diff)';
      case 'missing_ledger': return 'missing .git/rsi-observations.sqlite3 ledger';
      case 'dirty_tree_unsplit': return a.count + ' dirty files with 0 commits';
      case 'context_bloat': return 'context bloated to ' + a.count + ' tokens';
      case 'coord_status_polling': return 'swarm/board status polling x' + a.count;
      case 'compaction_amnesia_risk': return a.count + ' heavy context compactions (contract amnesia risk)';
      default: return a.message;
    }
  };
  const locAttrLabel = (a) => {
    if (lang() !== 'en') return a.label;
    if (a.id === 'coding') return 'Code / Read';
    if (a.id === 'tests_l4') return 'Tests / L4';
    if (a.id === 'governance') return 'RSI Gov';
    if (a.id === 'reviewer') return 'Reviewer';
    return a.label;
  };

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

  // ── Orbital Dawn Plume & Parabolic Launch Trajectory Canvas ────────────
  const orbCanvas = document.getElementById('dna-canvas');
  const orbCtx = orbCanvas.getContext('2d');
  const reduceMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  let tick = 0;

  const stars = Array.from({ length: 58 }, (_, i) => ({
    x: ((i * 73.13 + 17) % 100) / 100,
    y: ((i * 41.71 + 9) % 82) / 100,
    r: (i % 3 === 0 ? 1.15 : 0.7),
    a: 0.14 + (i % 5) * 0.08,
  }));

  function resizeOrbitalCanvas() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    orbCanvas.width = Math.max(1, Math.floor(window.innerWidth * dpr));
    orbCanvas.height = Math.max(1, Math.floor(window.innerHeight * dpr));
    orbCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  resizeOrbitalCanvas();
  window.addEventListener('resize', resizeOrbitalCanvas);

  function quadPt(p0, p1, p2, u) {
    const inv = 1 - u;
    return {
      x: inv * inv * p0.x + 2 * inv * u * p1.x + u * u * p2.x,
      y: inv * inv * p0.y + 2 * inv * u * p1.y + u * u * p2.y,
    };
  }

  const helixCanvas = document.getElementById('brand-helix');
  const helixCtx = helixCanvas ? helixCanvas.getContext('2d') : null;
  if (helixCtx) helixCtx.setTransform(2, 0, 0, 2, 0, 0);

  function drawBrandHelix() {
    if (!helixCtx) return;
    helixCtx.clearRect(0, 0, 28, 28);
    const phase = reduceMotionQuery.matches ? 0.6 : tick * 0.055;
    const tilt = -0.62;
    const cosT = Math.cos(tilt);
    const sinT = Math.sin(tilt);
    const toPx = (lx, ly) => ({
      x: Math.round(14 + lx * cosT - ly * sinT),
      y: Math.round(14 + lx * sinT + ly * cosT),
    });
    const dots = [];
    for (let i = -5; i <= 5; i++) {
      const ly = i * 2.15;
      const a = i * 0.52 + phase;
      const lx1 = Math.sin(a) * 4.4;
      const z1 = Math.cos(a);
      const lx2 = Math.sin(a + Math.PI) * 4.4;
      const z2 = Math.cos(a + Math.PI);
      if (i % 2 === 0) {
        for (const f of [0.25, 0.5, 0.75]) {
          const rp = toPx(lx1 + (lx2 - lx1) * f, ly);
          dots.push({ x: rp.x, y: rp.y, z: -0.4, s: 1.3, a: 0.28 });
        }
      }
      const p1 = toPx(lx1, ly);
      const p2 = toPx(lx2, ly);
      dots.push({ x: p1.x, y: p1.y, z: z1, s: z1 > 0 ? 2 : 1.6, a: z1 > 0 ? 0.68 + z1 * 0.32 : 0.24 + (z1 + 1) * 0.22 });
      dots.push({ x: p2.x, y: p2.y, z: z2, s: z2 > 0 ? 2 : 1.6, a: z2 > 0 ? 0.68 + z2 * 0.32 : 0.24 + (z2 + 1) * 0.22 });
    }
    dots.sort((a, b) => a.z - b.z);
    for (const d of dots) {
      helixCtx.fillStyle = 'rgba(255, 255, 255,' + d.a.toFixed(2) + ')';
      helixCtx.fillRect(d.x - d.s * 0.5, d.y - d.s * 0.5, d.s, d.s);
    }
  }

  function drawOrbitalFrame() {
    drawBrandHelix();
    const w = window.innerWidth;
    const h = window.innerHeight;
    if (w > 0 && h > 0) {
      orbCtx.fillStyle = '#020203';
      orbCtx.fillRect(0, 0, w, h);

      const breathe = reduceMotionQuery.matches ? 1 : 0.94 + Math.sin(tick * 0.015) * 0.06;

      // 1. Lower-left monochrome white light plume (pure B&W contrast)
      const g1 = orbCtx.createRadialGradient(w * 0.04, h * 0.72, 10, w * 0.08, h * 0.68, Math.max(w, h) * 0.65);
      g1.addColorStop(0, 'rgba(255, 255, 255,' + (0.44 * breathe).toFixed(3) + ')');
      g1.addColorStop(0.24, 'rgba(212, 212, 218,' + (0.22 * breathe).toFixed(3) + ')');
      g1.addColorStop(0.52, 'rgba(110, 110, 116,' + (0.09 * breathe).toFixed(3) + ')');
      g1.addColorStop(1, 'rgba(2, 2, 3, 0)');
      orbCtx.fillStyle = g1;
      orbCtx.fillRect(0, 0, w, h);

      // 2. Horizon monochrome reflection streak along bottom edge
      const gH = orbCtx.createLinearGradient(0, h * 0.88, w * 0.75, h);
      gH.addColorStop(0, 'rgba(255, 255, 255, 0.18)');
      gH.addColorStop(0.45, 'rgba(180, 180, 186, 0.07)');
      gH.addColorStop(1, 'rgba(2, 2, 3, 0)');
      orbCtx.fillStyle = gH;
      orbCtx.fillRect(0, h * 0.88, w, h * 0.12);

      // 3. Sparse deep-space stars in upper-right void
      for (const st of stars) {
        orbCtx.fillStyle = 'rgba(255, 255, 255,' + st.a.toFixed(2) + ')';
        orbCtx.fillRect(st.x * w, st.y * h, st.r, st.r);
      }

      // 4. Parabolic orbital launch trajectory (lower-left plume -> upper-right deep space)
      const p0 = { x: w * 0.26, y: h * 0.66 };
      const p1 = { x: w * 0.44, y: h * 0.28 };
      const p2 = { x: w * 0.88, y: h * 0.02 };

      // Exhaust cloud bloom near launch origin (pure white/silver)
      const plume = orbCtx.createRadialGradient(p0.x, p0.y, 4, p0.x + 28, p0.y - 24, 150);
      plume.addColorStop(0, 'rgba(255, 255, 255, 0.36)');
      plume.addColorStop(0.35, 'rgba(200, 200, 206, 0.14)');
      plume.addColorStop(1, 'rgba(2, 2, 3, 0)');
      orbCtx.fillStyle = plume;
      orbCtx.beginPath();
      orbCtx.arc(p0.x + 24, p0.y - 20, 150, 0, Math.PI * 2);
      orbCtx.fill();

      // Ghost full orbital arc
      orbCtx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
      orbCtx.lineWidth = 1;
      orbCtx.beginPath();
      orbCtx.moveTo(p0.x, p0.y);
      orbCtx.quadraticCurveTo(p1.x, p1.y, p2.x, p2.y);
      orbCtx.stroke();

      // Active illuminated arc driven by session phaseProgressPct (minimum 28% for aesthetic poise)
      const pct = state.data?.snapshot?.phaseProgressPct ?? 28;
      const progressU = Math.max(0.28, Math.min(1, pct / 100));
      const steps = 48;
      const arcGrad = orbCtx.createLinearGradient(p0.x, p0.y, p2.x, p2.y);
      arcGrad.addColorStop(0, 'rgba(255, 255, 255, 0.90)');
      arcGrad.addColorStop(0.6, 'rgba(212, 212, 218, 0.64)');
      arcGrad.addColorStop(1, 'rgba(255, 255, 255, 0.95)');

      orbCtx.strokeStyle = arcGrad;
      orbCtx.lineWidth = 2.6;
      orbCtx.beginPath();
      orbCtx.moveTo(p0.x, p0.y);
      for (let i = 1; i <= steps; i++) {
        const u = (i / steps) * progressU;
        const pt = quadPt(p0, p1, p2, u);
        orbCtx.lineTo(pt.x, pt.y);
      }
      orbCtx.stroke();

      // Glowing orbital tip beacon
      const tip = quadPt(p0, p1, p2, progressU);
      const tipGlow = orbCtx.createRadialGradient(tip.x, tip.y, 1, tip.x, tip.y, 18 * breathe);
      tipGlow.addColorStop(0, 'rgba(255, 255, 255, 0.95)');
      tipGlow.addColorStop(0.4, 'rgba(210, 210, 216, 0.40)');
      tipGlow.addColorStop(1, 'rgba(2, 2, 3, 0)');
      orbCtx.fillStyle = tipGlow;
      orbCtx.beginPath();
      orbCtx.arc(tip.x, tip.y, 18 * breathe, 0, Math.PI * 2);
      orbCtx.fill();

      // 5. Event-driven pure-white telemetry packets traveling along the orbital arc
      for (let i = telemetryPackets.length - 1; i >= 0; i--) {
        const pk = telemetryPackets[i];
        pk.u += pk.speed;
        if (pk.u >= progressU) {
          telemetryPackets.splice(i, 1);
          continue;
        }
        const pt = quadPt(p0, p1, p2, pk.u);
        const pg = orbCtx.createRadialGradient(pt.x, pt.y, 0.5, pt.x, pt.y, 11);
        pg.addColorStop(0, 'rgba(255, 255, 255, 1)');
        pg.addColorStop(0.45, 'rgba(212, 212, 218, 0.55)');
        pg.addColorStop(1, 'rgba(2, 2, 3, 0)');
        orbCtx.fillStyle = pg;
        orbCtx.beginPath();
        orbCtx.arc(pt.x, pt.y, 11, 0, Math.PI * 2);
        orbCtx.fill();
      }
    }
    if (!reduceMotionQuery.matches) {
      tick += 1;
      requestAnimationFrame(drawOrbitalFrame);
    }
  }
  drawOrbitalFrame();
  reduceMotionQuery.addEventListener('change', () => {
    if (!reduceMotionQuery.matches) requestAnimationFrame(drawOrbitalFrame);
  });

  // ── API Actions ────────────────────────────────────────────────────────
  async function sendAction(action, value, btnEl) {
    if (btnEl) btnEl.classList.add('is-loading');
    try {
      const res = await fetch('/api/action', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action, value }),
      });
      const json = await res.json();
      if (json.state) {
        ingestState(json.state);
      }
      if (json.notice) showToast('✓ ' + json.notice);
      else if (!json.ok && json.error) showToast('✕ ' + json.error);
    } catch (err) {
      console.error('action failed', err);
      showToast(t('✕ 请求失败', '✕ Action failed'));
    } finally {
      if (btnEl) btnEl.classList.remove('is-loading');
    }
  }

  function ingestInbox(payload) {
    if (!payload || !Array.isArray(payload.cards)) return;
    state.inbox = {
      counts: payload.counts || { total: payload.cards.length, pending: payload.cards.filter((c) => c.status === 'pending').length, approved: 0, rejected: 0, rework: 0 },
      cards: payload.cards,
    };
    renderInboxBadge();
    if (state.view === 'inbox') renderCenter();
  }

  async function fetchInbox() {
    try {
      const res = await fetch('/api/inbox', { cache: 'no-store' });
      if (!res.ok) return;
      ingestInbox(await res.json());
    } catch {}
  }

  async function decideInbox(id, decision, annotation, btnEl) {
    if (btnEl) btnEl.classList.add('is-loading');
    try {
      const res = await fetch('/api/inbox/decide', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id, decision, annotation }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        showToast('✕ ' + (json.error || 'Decision failed'));
        return;
      }
      delete state.inboxDrafts[id];
      showToast('✓ ' + decision.toUpperCase() + ' · ' + id);
      await fetchInbox();
    } catch (err) {
      console.error('inbox decide failed', err);
      showToast(t('✕ 审批提交失败', '✕ Failed to submit decision'));
    } finally {
      if (btnEl) btnEl.classList.remove('is-loading');
    }
  }

  function renderInboxBadge() {
    const badge = document.getElementById('inbox-tab-badge');
    if (!badge) return;
    const pending = Number(state.inbox?.counts?.pending || 0);
    badge.textContent = String(pending);
    badge.style.display = pending > 0 ? 'inline-flex' : 'none';
  }

  function ingestState(nextData) {
    const prev = state.prevMetrics;
    const snap = nextData?.snapshot;
    const mu = nextData?.magpie?.usage24h;
    const curTok = snap?.totalTokensUsed || 0;
    const curCost = mu?.totalCostUsd || 0;
    const curTools = snap?.toolCallsTotal || 0;
    const curReqs = mu?.requestCount || 0;
    const curLogs = snap?.logs?.length || 0;

    if (prev) {
      const dTok = curTok - prev.tok;
      const dCost = curCost - prev.cost;
      if (dTok > 0 || dCost > 0.004) {
        state.lastDelta = { tok: Math.max(0, dTok), cost: Math.max(0, dCost), atMs: Date.now() };
      }
      if (curTools > prev.tools || curReqs > prev.reqs || curLogs > prev.logs) {
        emitTelemetryPacket();
      }
    }
    state.prevMetrics = { tok: curTok, cost: curCost, tools: curTools, reqs: curReqs, logs: curLogs };
    state.data = nextData;
    renderAll();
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
  document.getElementById('btn-window').addEventListener('click', (ev) => sendAction('cycle_window', undefined, ev.currentTarget));
  document.getElementById('btn-replay').addEventListener('click', (ev) => {
    const active = Boolean(state.data?.ui?.replay?.active);
    sendAction(active ? 'replay_exit' : 'replay_enter', undefined, ev.currentTarget);
  });
  document.getElementById('btn-replay-play').addEventListener('click', (ev) => sendAction('replay_toggle', undefined, ev.currentTarget));
  document.getElementById('btn-replay-prev').addEventListener('click', () => sendAction('replay_step', '-1'));
  document.getElementById('btn-replay-next').addEventListener('click', () => sendAction('replay_step', '1'));
  document.getElementById('btn-replay-speed').addEventListener('click', (ev) => sendAction('replay_speed', undefined, ev.currentTarget));
  document.getElementById('btn-replay-exit').addEventListener('click', (ev) => sendAction('replay_exit', undefined, ev.currentTarget));
  const replaySlider = document.getElementById('replay-slider');
  replaySlider.addEventListener('pointerdown', () => { state.replayDragging = true; });
  replaySlider.addEventListener('pointerup', () => { state.replayDragging = false; });
  replaySlider.addEventListener('input', (ev) => {
    const total = state.data?.ui?.replay?.total || 0;
    document.getElementById('replay-meta').textContent = ev.target.value + ' / ' + total;
  });
  replaySlider.addEventListener('change', (ev) => {
    state.replayDragging = false;
    sendAction('replay_seek', String(ev.target.value));
  });
  document.getElementById('btn-lang').addEventListener('click', (ev) => sendAction('set_lang', lang() === 'en' ? 'zh' : 'en', ev.currentTarget));
  document.getElementById('btn-refresh').addEventListener('click', (ev) => {
    state.fleetOrder = [];
    sendAction('refresh', undefined, ev.currentTarget);
  });
  document.getElementById('btn-ai-top').addEventListener('click', (ev) => sendAction('trigger_ai', undefined, ev.currentTarget));
  document.getElementById('btn-export-top').addEventListener('click', (ev) => sendAction('export_retro', undefined, ev.currentTarget));
  document.getElementById('log-phase-chip').addEventListener('click', () => {
    state.phaseLogFilter = null;
    renderCenter();
    renderLogs();
  });
  document.getElementById('btn-log-jump').addEventListener('click', () => {
    const el = document.getElementById('log-body');
    el.scrollTo({ top: el.scrollHeight, behavior: reduceMotionQuery.matches ? 'auto' : 'smooth' });
    state.unreadLogs = 0;
    document.getElementById('btn-log-jump').classList.remove('visible');
  });
  document.getElementById('log-body').addEventListener('scroll', (ev) => {
    const el = ev.currentTarget;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 28) {
      state.unreadLogs = 0;
      document.getElementById('btn-log-jump').classList.remove('visible');
    }
  });

  // ── Desktop Keyboard Shortcuts (1/2/3, /, ↑/↓, R, Esc) ─────────────────
  document.addEventListener('keydown', (ev) => {
    const tag = document.activeElement?.tagName;
    const inInput = tag === 'INPUT' || tag === 'TEXTAREA';
    if (ev.key === 'Escape') {
      if (inInput) {
        document.activeElement.blur();
        if (state.searchQuery) {
          state.searchQuery = '';
          document.getElementById('fleet-search').value = '';
          renderFleet();
        }
      } else if (!dialog.open && state.phaseLogFilter) {
        state.phaseLogFilter = null;
        renderCenter();
        renderLogs();
        showToast(t('已清除阶段日志过滤', 'Cleared phase filter'));
      }
      return;
    }
    if (inInput || dialog.open || ev.metaKey || ev.ctrlKey || ev.altKey) return;
    if (ev.key === '1') switchView('ops');
    else if (ev.key === '2') switchView('cost');
    else if (ev.key === '3') switchView('retro');
    else if (ev.key === '4') switchView('inbox');
    else if (ev.key === '/') {
      ev.preventDefault();
      document.getElementById('fleet-search')?.focus();
    } else if (ev.key === 'r' || ev.key === 'R') {
      sendAction('refresh', undefined, document.getElementById('btn-refresh'));
    } else if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      const items = Array.from(document.querySelectorAll('#fleet-list .fleet-item[data-sess]'));
      if (items.length < 2) return;
      ev.preventDefault();
      const idx = Math.max(0, items.findIndex((el) => el.classList.contains('selected')));
      const nextIdx = ev.key === 'ArrowDown' ? (idx + 1) % items.length : (idx - 1 + items.length) % items.length;
      items[nextIdx].scrollIntoView({ block: 'nearest' });
      items[nextIdx].click();
    }
  });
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
    document.getElementById('brand-name').textContent = t('RSI ORBITAL', 'RSI ORBITAL');
    document.getElementById('brand-sub').textContent = (snap.repoRoot.split('/').pop() || 'repo') + ' · ' + (snap.branch || 'HEAD');
    document.getElementById('tab-ops').textContent = t('01 控台', '01 OPS');
    document.getElementById('tab-cost').textContent = t('02 成本', '02 COST');
    document.getElementById('tab-retro').textContent = t('03 复盘', '03 RETRO');
    const inboxLbl = document.getElementById('tab-inbox-label');
    if (inboxLbl) inboxLbl.textContent = t('04 收件箱', '04 INBOX');
    renderInboxBadge();

    const hc = healthColor(score);
    const mpUsage = d.magpie?.usage24h;
    const dotEl = document.getElementById('ch-dot');
    if (dotEl && dotEl.style.color !== hc) dotEl.style.color = hc;
    const setCh = (id, val, show = true, roll = false) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.style.display = show ? 'inline-flex' : 'none';
      if (show) {
        if (roll) rollNum(el, val);
        else if (el.textContent !== val) el.textContent = val;
      }
    };
    setCh('ch-score', String(score), true, true);
    setCh('ch-tok', fmtTok(snap.totalTokensUsed), true, true);
    const hasCost = Boolean(mpUsage && mpUsage.requestCount > 0);
    setCh('ch-cost-sep', '·', hasCost);
    setCh('ch-cost', hasCost ? '$' + mpUsage.totalCostUsd.toFixed(2) : '', hasCost, true);
    const hasTtft = Boolean(hasCost && mpUsage.avgTtftMs > 0);
    setCh('ch-ttft-sep', '·', hasTtft);
    setCh('ch-ttft', hasTtft ? 'TTFT ' + (mpUsage.avgTtftMs >= 1000 ? (mpUsage.avgTtftMs / 1000).toFixed(1) + 's' : mpUsage.avgTtftMs + 'ms') : '', hasTtft, true);
    document.getElementById('hotkey-hint').textContent = t('1-4 视图 · / 搜索 · ↑↓ 会话 · R 刷新', '1-4 Views · / Search · ↑↓ Fleet · R Refresh');

    const winLabel = d.ui.windowScope === 'current_task' ? t('W:本任务', 'W:TASK') : d.ui.windowScope === 'last_30m' ? t('W:30m', 'W:30M') : t('W:全量', 'W:ALL');
    document.getElementById('btn-window').textContent = winLabel;
    const rp = d.ui.replay;
    const rpBtn = document.getElementById('btn-replay');
    if (rpBtn) {
      rpBtn.textContent = rp?.active ? t('● 切回实时', '● LIVE') : t('▶ 回放', '▶ Replay');
      rpBtn.classList.toggle('btn-primary', Boolean(rp?.active));
    }
    const sseLbl = document.getElementById('sse-status');
    const sseDot = document.getElementById('sse-dot');
    if (rp?.active && sseLbl && sseDot) {
      sseLbl.textContent = rp.playing ? 'REPLAY ' + rp.speed + 'x' : 'REPLAY PAUSED';
      sseDot.style.background = 'var(--champagne)';
    } else if (sseLbl && sseDot && sseLbl.textContent.startsWith('REPLAY')) {
      sseLbl.textContent = 'SSE LIVE';
      sseDot.style.background = 'var(--green)';
    }
    document.getElementById('btn-lang').textContent = lang() === 'en' ? 'EN|ZH' : '中|EN';
    document.getElementById('btn-ai-top').textContent = d.ui.aiPending ? t('体检中…', 'Auditing…') : t('AI 体检', 'AI Audit');
    document.getElementById('btn-export-top').textContent = t('导出草稿', 'Export');
    document.getElementById('btn-refresh').title = t('刷新', 'Refresh');
    if (rpBtn) rpBtn.title = t('回放当前会话历史', 'Replay session history');
    document.getElementById('fleet-search').placeholder = t('筛选会话 / 宿主 / 模型…', 'Filter sessions / host / model…');
    document.getElementById('log-title').textContent = t('运行日志 · tail -f', 'RUNTIME LOG · tail -f');
    document.getElementById('btn-clear-log').textContent = t('清空', 'Clear');
    document.getElementById('btn-close-modal').textContent = t('Esc / 关闭', 'Esc / Close');
    document.getElementById('log-phase-chip').title = t('点击清除阶段过滤', 'Click to clear phase filter');

    const b = snap.actionBanner;
    const bannerEl = document.getElementById('action-banner');
    bannerEl.className = 'banner-line ' + (b.level === 'ok' ? 'ok' : b.level === 'crit' ? 'crit' : 'warn');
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
    document.getElementById('fleet-title').textContent = t('多宿主遥测', 'TELEMETRY FLEET');
    rollNum(document.getElementById('fleet-count'), String(sessions.length || 1));

    const hosts = ['all', 'kimi', 'claude', 'antigravity', 'codex'];
    const filterEl = document.getElementById('host-filters');
    const filterKey = lang() + '|' + state.hostFilter + '|' + hosts.map((h) => h === 'all' ? sessions.length : (scan?.byHost?.[h]?.length || 0)).join(',');
    if (filterEl.dataset.filterKey !== filterKey) {
      filterEl.dataset.filterKey = filterKey;
      filterEl.innerHTML = hosts.map((h) => {
        const cnt = h === 'all' ? sessions.length : (scan?.byHost?.[h]?.length || 0);
        const lbl = h === 'all' ? t('全部', 'ALL') : h === 'antigravity' ? 'AGY' : h.toUpperCase();
        return '<button class="filter-pill" data-host="' + h + '" aria-pressed="' + (state.hostFilter === h) + '" type="button">' + esc(lbl) + ' ' + cnt + '</button>';
      }).join('');
      filterEl.querySelectorAll('[data-host]').forEach((btn) => {
        btn.addEventListener('click', () => {
          state.hostFilter = btn.dataset.host;
          renderFleet();
        });
      });
    }

    const alertSlot = document.getElementById('fleet-alert-slot');
    const alertKey = lang() + '|' + snap.alerts.map((a) => a.code + ':' + a.severity).join(',');
    if (alertSlot.dataset.alertKey !== alertKey) {
      alertSlot.dataset.alertKey = alertKey;
      if (snap.alerts.length > 0) {
        alertSlot.innerHTML =
          '<div class="alert-callout"><span>▲ ' +
          esc(t(snap.alerts.length + ' 项反模式告警', snap.alerts.length + ' alerts')) +
          '</span><button class="btn btn-danger" id="btn-jump-alerts" type="button" style="padding:2px 9px;font-size:10.5px">' +
          esc(t('定位', 'Inspect')) +
          '</button></div>';
        document.getElementById('btn-jump-alerts')?.addEventListener('click', () => {
          const curAlerts = state.data?.snapshot?.alerts || [];
          const html = curAlerts.map((a) =>
            '<div class="card"><div class="kv-row"><span class="badge ' +
            (a.severity === 'crit' ? 'badge-red' : 'badge-orange') + '">' + esc(a.severity.toUpperCase()) + '</span><span class="mono" style="color:var(--label-3)">' +
            esc(a.code) + '</span></div><div style="margin-top:8px;color:var(--label-1)">' + esc(locAlert(a)) + '</div></div>'
          ).join('');
          openInspector(t('反模式告警 (' + curAlerts.length + ')', 'Alerts (' + curAlerts.length + ')'), html);
        });
      } else {
        alertSlot.innerHTML = '';
      }
    }

    // Auto-sort by activity (RUNNING first) then latest updatedAtMs descending, with FLIP smooth glide + crossfade
    const filtered = sessions
      .filter((s) => {
        if (state.hostFilter !== 'all' && s.host !== state.hostFilter) return false;
        if (state.searchQuery) {
          const hay = (s.sessionId + ' ' + s.title + ' ' + s.host + ' ' + (s.model || '') + ' ' + (s.cwd || '')).toLowerCase();
          if (!hay.includes(state.searchQuery)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        const actDiff = (b.active ? 1 : 0) - (a.active ? 1 : 0);
        if (actDiff !== 0) return actDiff;
        const tsDiff = (b.updatedAtMs || 0) - (a.updatedAtMs || 0);
        if (tsDiff !== 0) return tsDiff;
        return a.sessionId.localeCompare(b.sessionId);
      });

    const listEl = document.getElementById('fleet-list');

    if (filtered.length === 0) {
      const emptyKey = 'empty|' + snap.sessionId + '|' + (snap.activeTurnRunning ? 1 : 0) + '|' + snap.model;
      if (listEl.dataset.fleetKey === emptyKey) return;
      listEl.dataset.fleetKey = emptyKey;
      listEl.innerHTML =
        '<div class="fleet-item selected"><div class="kv-row"><strong class="mono">' + esc(snap.sessionId.slice(0, 14)) +
        '</strong><span class="badge ' + (snap.activeTurnRunning ? 'badge-green' : '') + '">' +
        (snap.activeTurnRunning ? 'LIVE' : 'IDLE') + '</span></div>' +
        '<div class="kv-row" style="margin-top:5px"><span class="kv-label">' + esc(snap.host) + '</span><span class="kv-val mono">' + esc(snap.model) + '</span></div></div>';
      return;
    }

    listEl.dataset.fleetKey = '';
    const visible = filtered.slice(0, 24);

    const existingMap = new Map();
    const oldTops = new Map();
    listEl.querySelectorAll(':scope > .fleet-item[data-sess]').forEach((node) => {
      const sid = node.dataset.sess;
      if (sid) {
        existingMap.set(sid, node);
        oldTops.set(sid, node.getBoundingClientRect().top);
      }
    });
    // Remove fallback empty placeholder if present
    listEl.querySelectorAll(':scope > .fleet-item:not([data-sess])').forEach((n) => n.remove());

    const visibleIds = new Set(visible.map((s) => s.sessionId));
    for (const [sid, node] of existingMap.entries()) {
      if (!visibleIds.has(sid)) node.remove();
    }

    const patchCard = (el, s) => {
      const isSel = s.sessionId === snap.sessionId;
      el.classList.toggle('selected', isSel);
      const badge = el.querySelector('.fleet-badge');
      if (badge) {
        const nextCls = 'badge fleet-badge ' + (s.active ? 'badge-green' : s.status === 'stale' ? 'badge-orange' : '');
        const nextTxt = s.active ? 'RUNNING' : (s.status || 'IDLE').toUpperCase();
        if (badge.className !== nextCls) badge.className = nextCls;
        if (badge.textContent !== nextTxt) badge.textContent = nextTxt;
      }
      const titleEl = el.querySelector('.fleet-title');
      const nextTitle = s.title || s.sessionId;
      if (titleEl && titleEl.textContent !== nextTitle) titleEl.textContent = nextTitle;
      const modelEl = el.querySelector('.fleet-model');
      const nextModel = s.model || 'unknown';
      if (modelEl && modelEl.textContent !== nextModel) modelEl.textContent = nextModel;
      const metaEl = el.querySelector('.fleet-meta');
      if (metaEl) {
        const updated = s.updatedAtMs ? new Date(s.updatedAtMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '--';
        const costEl = metaEl.querySelector('.fleet-cost');
        const timeEl = metaEl.querySelector('.fleet-time');
        if (s.costUsd > 0 && costEl) {
          costEl.style.display = 'inline';
          rollNum(costEl, '$' + s.costUsd.toFixed(2));
        } else if (costEl) {
          costEl.style.display = 'none';
        }
        const timeTxt = (s.costUsd > 0 ? ' · ' : '') + updated;
        if (timeEl && timeEl.textContent !== timeTxt) timeEl.textContent = timeTxt;
      }
    };

    const movedNodes = [];
    for (let i = 0; i < visible.length; i++) {
      const s = visible[i];
      let el = existingMap.get(s.sessionId);
      const isNew = !el;
      if (!el) {
        const isSel = s.sessionId === snap.sessionId;
        const badgeCls = s.active ? 'badge-green' : s.status === 'stale' ? 'badge-orange' : '';
        const updated = s.updatedAtMs ? new Date(s.updatedAtMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '--';
        el = document.createElement('div');
        el.className = 'fleet-item' + (isSel ? ' selected' : '');
        el.dataset.sess = s.sessionId;
        el.innerHTML =
          '<div class="kv-row"><strong class="mono" style="font-size:11px;color:var(--label-1)">' + esc(s.host.toUpperCase() + ' · ' + s.sessionId.slice(0, 8)) + '</strong>' +
          '<span class="badge fleet-badge ' + badgeCls + '">' + esc(s.active ? 'RUNNING' : (s.status || 'IDLE').toUpperCase()) + '</span></div>' +
          '<div class="fleet-title" style="font-size:12px;color:var(--label-1);margin:4px 0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">' + esc(s.title || s.sessionId) + '</div>' +
          '<div class="kv-row"><span class="kv-label mono fleet-model" style="font-size:10.5px">' + esc(s.model || 'unknown') + '</span>' +
          '<span class="kv-val mono fleet-meta" style="font-size:10.5px"><span class="fleet-cost" style="color:var(--champagne);' + (s.costUsd > 0 ? '' : 'display:none') + '">' + (s.costUsd > 0 ? '$' + s.costUsd.toFixed(2) : '') + '</span><span class="fleet-time">' + (s.costUsd > 0 ? ' · ' : '') + esc(updated) + '</span></span></div>';
        el.addEventListener('click', () => {
          const sid = el.dataset.sess;
          if (sid) sendAction('select_session', sid, el);
        });
      } else {
        patchCard(el, s);
      }
      // Keep exact DOM order without unnecessary re-appends
      if (listEl.children[i] !== el) {
        listEl.insertBefore(el, listEl.children[i] || null);
      }
      if (!isNew && oldTops.has(s.sessionId)) {
        const newTop = el.getBoundingClientRect().top;
        const deltaY = oldTops.get(s.sessionId) - newTop;
        if (Math.abs(deltaY) > 1 && !reduceMotionQuery.matches) {
          el.style.transition = 'none';
          el.style.transform = 'translateY(' + deltaY.toFixed(1) + 'px)';
          el.style.opacity = '0.45';
          movedNodes.push(el);
        }
      }
    }

    if (movedNodes.length > 0) {
      requestAnimationFrame(() => {
        for (const node of movedNodes) {
          node.style.transition = 'transform 460ms cubic-bezier(0.22, 1, 0.36, 1), opacity 360ms ease';
          node.style.transform = '';
          node.style.opacity = '';
        }
      });
    }
  }

  function renderCenter() {
    const d = state.data;
    if (!d) return;
    const snap = d.snapshot;
    const heading = document.getElementById('center-heading');
    const target = document.getElementById('center-target');
    const body = document.getElementById('center-body');
    const prevScroll = body.scrollTop;
    target.textContent = snap.sessionId.slice(0, 12);

    if (state.view === 'cost') {
      heading.textContent = t('02 成本与拦截漏斗', '02 COST & CATCH FUNNEL');
      const costKey = JSON.stringify([lang(), snap.sessionId, snap.tokenBreakdown, snap.defectCatch, snap.estimatedSleepWastedTokens, snap.peakContextTokens, snap.compactionCount, snap.coordPollCalls, d.dailyTrend?.bucketCount, d.magpie]);
      if (body.dataset.viewKey === 'cost|' + costKey) return;
      body.dataset.viewKey = 'cost|' + costKey;
      body.dataset.opsKey = '';
      const tb = snap.tokenBreakdown;
      const dc = snap.defectCatch;
      const maxF = Math.max(1, dc.weighPreCheck, dc.unitTest, dc.l4Browser, dc.rsiReviewer, dc.humanRescue);
      const funnel = [
        { lbl: t('01 前置权衡', '01 Weigh Gate'), val: dc.weighPreCheck, cls: 'thermal' },
        { lbl: t('02 单测拦截', '02 Unit Catch'), val: dc.unitTest, cls: 'thermal' },
        { lbl: t('03 L4 真机修', '03 L4 FixLoop'), val: dc.l4Browser, cls: 'green' },
        { lbl: t('04 独审席位', '04 Reviewer'), val: dc.rsiReviewer, cls: 'thermal' },
        { lbl: t('05 人工救火', '05 Rescue'), val: dc.humanRescue, cls: 'red' },
      ];
      const trend = d.dailyTrend;
      const revMB = (snap.reviewers.reduce((a, r) => a + r.bytes, 0) / 1e6).toFixed(2);
      const mp = d.magpie;
      const mu = mp?.usage24h;
      const fmtMs = (ms) => ms >= 1000 ? (ms / 1000).toFixed(2) + 's' : ms + 'ms';
      const magpieCard = mp && mp.available
        ? '<div class="card"><div class="kv-row"><strong>' + esc(t('Magpie 实时网关遥测与订阅配额 (24h)', 'Magpie Gateway Telemetry & Quota (24h)')) + '</strong>' +
          '<span class="badge badge-warm mono">' + (mu ? mu.requestCount + ' reqs · $' + mu.totalCostUsd.toFixed(2) : 'ONLINE') + '</span></div>' +
          (mu
            ? '<div class="kpi-strip">' +
              '<div class="kpi-tile"><div class="k-lbl">' + esc(t('TTFT 平均 / P95', 'TTFT Avg / P95')) + '</div><div class="k-val mono">' + fmtMs(mu.avgTtftMs) + ' / ' + fmtMs(mu.p95TtftMs) + '</div></div>' +
              '<div class="kpi-tile"><div class="k-lbl">' + esc(t('路由切换 / 重试 / 错', 'Swap / Retry / Err')) + '</div><div class="k-val mono" style="color:' + (mu.errorCount > 0 || mu.swappedCount > 0 ? 'var(--orange)' : 'var(--incandescent)') + '">' + mu.swappedCount + ' / ' + mu.retryCount + ' / ' + mu.errorCount + '</div></div>' +
              '<div class="kpi-tile"><div class="k-lbl">' + esc(t('本会话精确费用', 'Session USD')) + '</div><div class="k-val mono" style="color:var(--champagne)">$' + mu.sessionCostUsd.toFixed(2) + ' (' + mu.sessionRequests + ')</div></div>' +
              '</div>'
            : '') +
          (mp.quotas && mp.quotas.length > 0
            ? '<div style="display:flex;flex-direction:column;gap:8px;margin-top:11px">' +
              mp.quotas.slice(0, 5).map((q) => {
                const fillCls = q.remainingPct <= 10 ? 'red' : q.remainingPct <= 30 ? 'orange' : 'thermal';
                const resetStr = fmtCountdown(q.resetsAt);
                return '<div class="meter-item"><div class="meter-head"><span>' + esc(q.name + (q.plan ? ' · ' + q.plan : '') + ' (' + q.windowName + ')') + '</span>' +
                  '<span class="mono">' + q.usedPct + '% used · ' + q.remainingPct + '% left · ' + esc(resetStr) + '</span></div>' +
                  '<div class="raster-track"><div class="raster-fill ' + fillCls + '" style="width:' + q.usedPct + '%"></div></div></div>';
              }).join('') +
              '</div>'
            : '') +
          '</div>'
        : '';
      body.innerHTML =
        magpieCard +
        '<div class="card"><div class="kv-row"><strong>' + esc(t('Token 与 KV Cache 构成', 'Token & KV Cache Breakdown')) + '</strong>' +
        '<span class="badge badge-warm mono">Cache ' + tb.cacheHitPct + '%</span></div>' +
        '<div class="kpi-strip">' +
        '<div class="kpi-tile"><div class="k-lbl">' + esc(t('累计总 Token', 'Total Tokens')) + '</div><div class="k-val mono">' + fmtTok(tb.totalTokens) + '</div></div>' +
        '<div class="kpi-tile"><div class="k-lbl">' + esc(t('KV Cache 命中', 'Cache Read')) + '</div><div class="k-val mono" style="color:var(--green)">' + fmtTok(tb.inputCacheRead) + '</div></div>' +
        '<div class="kpi-tile"><div class="k-lbl">' + esc(t('sleep 轮询空耗', 'Sleep Waste')) + '</div><div class="k-val mono" style="color:' + (snap.sleepPollCalls > 0 ? 'var(--red)' : 'var(--champagne)') + '">~' + fmtTok(snap.estimatedSleepWastedTokens) + '</div></div>' +
        '</div>' +
        '<div class="meter-list">' +
        '<div class="kv-row"><span class="kv-label">' + esc(t('未命中输入', 'Uncached Input')) + '</span><span class="mono" style="color:var(--champagne)">' + fmtTok(tb.inputUncached) + '</span></div>' +
        '<div class="kv-row"><span class="kv-label">' + esc(t('Cache 创建', 'Cache Creation')) + '</span><span class="mono">' + fmtTok(tb.inputCacheCreation) + '</span></div>' +
        '<div class="kv-row"><span class="kv-label">' + esc(t('输出 Output', 'Output Tokens')) + '</span><span class="mono">' + fmtTok(tb.outputTokens) + '</span></div>' +
        '<div class="kv-row"><span class="kv-label">' + esc(t('独审子代理读取', 'Reviewer Reads')) + '</span><span class="mono">' + revMB + ' MB (' + dc.rsiReviewer + ')</span></div>' +
        '<div class="kv-row"><span class="kv-label">' + esc(t('上下文轨迹 (起步/峰值/压缩)', 'Context (Start/Peak/Compacts)')) + '</span><span class="mono" style="color:' + (snap.compactionCount >= 2 ? 'var(--orange)' : 'var(--champagne)') + '">' + fmtTok(snap.startContextTokens) + ' / ' + fmtTok(snap.peakContextTokens) + ' / ' + snap.compactionCount + 'x</span></div>' +
        '<div class="kv-row"><span class="kv-label">' + esc(t('编排状态轮询', 'Coord Polls')) + '</span><span class="mono" style="color:' + (snap.coordPollCalls >= 12 ? 'var(--orange)' : 'var(--champagne)') + '">' + snap.coordPollCalls + '</span></div>' +
        '</div></div>' +

        '<div class="card"><div class="kv-row"><strong>' + esc(t('5 层缺陷拦截漏斗', '5-Layer Defect Catch Funnel')) + '</strong>' +
        '<span class="badge">' + esc(t('拦截左移 1–4 层', 'Shift catches left')) + '</span></div>' +
        '<div style="display:flex;flex-direction:column;gap:9px;margin-top:11px">' +
        funnel.map((f) =>
          '<div class="meter-item"><div class="meter-head"><span>' + esc(f.lbl) + '</span><span class="mono">' + f.val + '</span></div>' +
          '<div class="raster-track"><div class="raster-fill ' + f.cls + '" style="width:' + Math.round((f.val / maxF) * 100) + '%"></div></div></div>'
        ).join('') +
        '</div></div>' +

        '<div class="card"><div class="kv-row"><strong>' + esc(t('7 日滚动队列与版本对比', '7d Rolling Cohort & Bundle Delta')) + '</strong>' +
        '<span class="badge badge-warm mono">' + (trend?.bucketCount || 0) + 'd</span></div>' +
        (trend && trend.bucketCount > 0
          ? '<div class="kpi-strip"><div class="kpi-tile"><div class="k-lbl">' + esc(t('7日总 Token', '7d Tokens')) + '</div><div class="k-val mono">' + fmtTok(trend.rolling7d.tokens) + '</div></div>' +
            '<div class="kpi-tile"><div class="k-lbl">' + esc(t('估算费用', 'Est. Cost')) + '</div><div class="k-val mono">$' + trend.rolling7d.totalCost.toFixed(2) + '</div></div>' +
            '<div class="kpi-tile"><div class="k-lbl">' + esc(t('门禁通过/失败', 'Gates Pass/Fail')) + '</div><div class="k-val mono">' + trend.rolling7d.passCount + ' / ' + trend.rolling7d.failCount + '</div></div></div>'
          : '<div style="margin-top:8px;color:var(--label-3)">' + esc(t('暂无日度持久化样本。', 'No persisted daily samples yet.')) + '</div>') +
        '</div>';
      body.scrollTop = prevScroll;
      return;
    }

    if (state.view === 'retro') {
      heading.textContent = t('03 深度复盘与切片', '03 DEEP RETRO & SLICES');
      const retroKey = JSON.stringify([lang(), snap.sessionId, snap.ai, snap.dirtyFiles, snap.commits, snap.dirtyGroups]);
      if (body.dataset.viewKey === 'retro|' + retroKey) return;
      body.dataset.viewKey = 'retro|' + retroKey;
      body.dataset.opsKey = '';
      const ai = snap.ai;
      body.innerHTML =
        '<div class="card"><div class="kv-row"><strong>' + esc(t('AI 深度复盘与 Kit 调优', 'AI Deep Retro & Kit Actions')) + '</strong>' +
        '<div style="display:flex;gap:6px"><button class="btn btn-primary" id="btn-retro-deep" type="button">' + esc(t('触发深度复盘', 'Run Deep Retro')) + '</button>' +
        '<button class="btn" id="btn-retro-exp" type="button">' + esc(t('导出草稿', 'Export Draft')) + '</button></div></div>' +
        (ai
          ? '<div style="margin-top:10px;display:flex;gap:6px;align-items:center;flex-wrap:wrap"><span class="badge badge-warm mono">' + esc(ai.model) + '</span>' +
            '<span class="badge">' + esc(ai.intentClass) + '</span>' +
            '<span class="badge ' + (ai.driftRisk === 'high' ? 'badge-red' : ai.driftRisk === 'medium' ? 'badge-orange' : 'badge-green') + '">drift:' + esc(ai.driftRisk) + '</span>' +
            '<span class="mono" style="color:var(--label-3)">' + ai.latencyMs + 'ms</span></div>' +
            '<p style="margin:10px 0;color:var(--label-1)">' + esc(ai.diagnosis) + '</p>' +
            '<div style="display:flex;flex-direction:column;gap:5px">' +
            ai.kitRecommendations.map((r) => '<div style="color:var(--champagne)">› ' + esc(r) + '</div>').join('') + '</div>'
          : '<p style="margin:10px 0 0;color:var(--label-2)">' + esc(t('尚未生成深度复盘，点击右上「触发深度复盘」调用分析模型。', 'No AI retro yet. Click "Run Deep Retro" above.')) + '</p>') +
        '</div>' +

        '<div class="card"><div class="kv-row"><strong>' + esc(t('工作区脏文件切片分组', 'Dirty Tree Slice Groups')) + '</strong>' +
        '<span class="badge ' + (snap.dirtyFiles >= 10 ? 'badge-orange' : 'badge-green') + ' mono">dirty:' + snap.dirtyFiles + ' · commits:' + snap.commits + '</span></div>' +
        (snap.dirtyGroups.length > 0
          ? '<table class="table-lite" style="margin-top:8px"><thead><tr><th>' + esc(t('目录 / 意图', 'Area')) + '</th><th>' + esc(t('文件数', 'Count')) + '</th><th>' + esc(t('样例', 'Samples')) + '</th></tr></thead><tbody>' +
            snap.dirtyGroups.map((g) => '<tr><td class="mono" style="color:var(--champagne)">' + esc(g.area) + '</td><td class="mono">' + g.count + '</td><td class="mono" style="color:var(--label-2)">' + esc(g.samples.join(', ')) + '</td></tr>').join('') +
            '</tbody></table>'
          : '<div style="margin-top:8px;color:var(--green)">' + esc(t('工作区干净，无未提交改动。', 'Working tree is clean.')) + '</div>') +
        '</div>';
      body.scrollTop = prevScroll;
      document.getElementById('btn-retro-deep')?.addEventListener('click', () => sendAction('trigger_deep'));
      document.getElementById('btn-retro-exp')?.addEventListener('click', () => sendAction('export_retro'));
      return;
    }

    if (state.view === 'inbox') {
      heading.textContent = t('04 异步审批收件箱', '04 ASYNC APPROVAL INBOX');
      const allCards = state.inbox?.cards || [];
      const counts = state.inbox?.counts || { total: allCards.length, pending: 0, approved: 0, rejected: 0, rework: 0 };
      const filtered = state.inboxFilter === 'all' ? allCards : allCards.filter((c) => c.status === state.inboxFilter);
      if (filtered.length > 0 && (!state.selectedInboxId || !filtered.some((c) => c.id === state.selectedInboxId))) {
        state.selectedInboxId = filtered[0].id;
      }
      const selected = filtered.find((c) => c.id === state.selectedInboxId) || null;
      const inboxKey = JSON.stringify([lang(), state.inboxFilter, state.selectedInboxId, counts, filtered]);
      if (body.dataset.viewKey === 'inbox|' + inboxKey) return;
      body.dataset.viewKey = 'inbox|' + inboxKey;
      body.dataset.opsKey = '';

      const statusBadgeCls = (st) => st === 'approved' ? 'badge-green' : st === 'rejected' ? 'badge-red' : st === 'rework' ? 'badge-warm' : 'badge-orange';
      const fmtMetrics = (raw) => {
        if (!raw) return '';
        try { return JSON.stringify(JSON.parse(raw), null, 2); } catch { return String(raw); }
      };
      const draftVal = selected ? (state.inboxDrafts[selected.id] ?? selected.annotation ?? '') : '';

      const filterBar =
        '<div class="card" style="padding:9px 12px"><div class="kv-row" style="flex-wrap:wrap">' +
        '<div class="filter-row">' +
        [
          ['all', t('全部', 'ALL'), counts.total],
          ['pending', t('待审批', 'PENDING'), counts.pending],
          ['approved', t('已批准', 'APPROVED'), counts.approved],
          ['rejected', t('已拒绝', 'REJECTED'), counts.rejected],
          ['rework', t('需返工', 'REWORK'), counts.rework],
        ].map(([k, lbl, cnt]) =>
          '<button class="filter-pill" data-inbox-filter="' + k + '" aria-pressed="' + (state.inboxFilter === k) + '" type="button">' + esc(lbl) + ' ' + cnt + '</button>'
        ).join('') +
        '</div>' +
        '<button class="btn mono" id="btn-inbox-refresh" type="button">' + esc(t('↻ 刷新收件箱', '↻ Refresh Inbox')) + '</button>' +
        '</div></div>';

      if (filtered.length === 0) {
        body.innerHTML = filterBar +
          '<div class="card"><div style="color:var(--label-2)">' +
          esc(t('当前筛选条件下暂无待审批决策卡片。可通过 POST /api/inbox 或 CLI "node runtime/inbox.mts add" 投递卡片。', 'No decision cards for this filter. Enqueue via POST /api/inbox or "node runtime/inbox.mts add".')) +
          '</div></div>';
      } else {
        const listHtml = '<div class="inbox-list">' +
          filtered.map((c) => {
            const isSel = selected && c.id === selected.id;
            return '<div class="inbox-row' + (isSel ? ' selected' : '') + '" data-inbox-id="' + esc(c.id) + '">' +
              '<div class="kv-row"><strong style="font-size:12px;color:var(--label-1);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(c.title) + '</strong>' +
              '<span class="badge ' + statusBadgeCls(c.status) + ' mono">' + esc(c.status) + '</span></div>' +
              '<div style="display:flex;gap:6px;align-items:center;margin-top:5px;flex-wrap:wrap">' +
              '<span class="badge mono">' + esc(c.kind) + '</span>' +
              (c.candidateSha ? '<span class="mono" style="font-size:10.5px;color:var(--champagne)">' + esc(c.candidateSha.slice(0, 10)) + '</span>' : '') +
              '<span class="mono" style="font-size:10.5px;color:var(--label-3)">' + esc((c.createdAt || '').slice(11, 19)) + '</span>' +
              '</div></div>';
          }).join('') +
          '</div>';

        const metricsPretty = selected ? fmtMetrics(selected.metricsJson) : '';
        const detailHtml = selected
          ? '<div class="card">' +
            '<div class="kv-row" style="align-items:flex-start"><div>' +
            '<strong style="font-size:13.5px;color:var(--incandescent)">' + esc(selected.title) + '</strong>' +
            '<div class="mono" style="font-size:10.5px;color:var(--label-3);margin-top:3px">' +
            esc(selected.id) + (selected.repo ? ' · ' + esc(selected.repo) : '') + (selected.candidateSha ? ' · ' + esc(selected.candidateSha) : '') +
            '</div></div>' +
            '<div style="display:flex;gap:5px;flex-shrink:0"><span class="badge mono">' + esc(selected.kind) + '</span>' +
            '<span class="badge ' + statusBadgeCls(selected.status) + ' mono">' + esc(selected.status) + '</span></div></div>' +

            (selected.summary
              ? '<div style="margin-top:10px"><div class="kv-label mono" style="font-size:10.5px">' + esc(t('摘要 SUMMARY', 'SUMMARY')) + '</div>' +
                '<p style="margin:4px 0 0;color:var(--label-1);line-height:1.5">' + esc(selected.summary) + '</p></div>'
              : '') +

            (selected.diffExcerpt
              ? '<div style="margin-top:10px"><div class="kv-label mono" style="font-size:10.5px">' + esc(t('改动片段 DIFF EXCERPT', 'DIFF EXCERPT')) + '</div>' +
                '<pre class="inbox-pre">' + esc(selected.diffExcerpt) + '</pre></div>'
              : '') +

            (metricsPretty
              ? '<div style="margin-top:10px"><div class="kv-label mono" style="font-size:10.5px">' + esc(t('指标 METRICS JSON', 'METRICS JSON')) + '</div>' +
                '<pre class="inbox-pre">' + esc(metricsPretty) + '</pre></div>'
              : '') +

            (selected.evidencePaths && selected.evidencePaths.length > 0
              ? '<div style="margin-top:10px"><div class="kv-label mono" style="font-size:10.5px">' + esc(t('证据路径 EVIDENCE PATHS', 'EVIDENCE PATHS')) + '</div>' +
                '<div style="display:flex;flex-wrap:wrap;gap:5px;margin-top:5px">' +
                selected.evidencePaths.map((p) => '<span class="badge mono" style="user-select:text">' + esc(p) + '</span>').join('') +
                '</div></div>'
              : '') +

            '<div style="margin-top:12px;padding-top:10px;border-top:0.5px solid var(--sep)">' +
            '<div class="kv-label mono" style="font-size:10.5px;margin-bottom:5px">' + esc(t('批注与裁决 ANNOTATION & DECISION', 'ANNOTATION & DECISION')) + '</div>' +
            '<textarea class="inbox-textarea" id="inbox-annotation-input" placeholder="' + esc(t('填写审批批注或返工修改意见…', 'Add review annotation or rework instructions…')) + '">' + esc(draftVal) + '</textarea>' +
            '<div class="inbox-actions">' +
            '<button class="btn btn-approve" id="btn-inbox-approve" type="button">' + esc(t('✓ 批准 Approve', '✓ Approve')) + '</button>' +
            '<button class="btn btn-danger" id="btn-inbox-reject" type="button">' + esc(t('✕ 拒绝 Reject', '✕ Reject')) + '</button>' +
            '<button class="btn" id="btn-inbox-rework" type="button">' + esc(t('↺ 批注并返工', '↺ Annotate & Rework')) + '</button>' +
            '</div>' +
            (selected.decidedAt || selected.wakeupMessage
              ? '<div style="margin-top:10px;padding:8px 10px;border-radius:8px;background:rgba(255,255,255,0.03);box-shadow:var(--rim-card)">' +
                '<div class="kv-row"><span class="kv-label mono">' + esc(t('已裁决', 'Decided')) + '</span><span class="mono" style="color:var(--champagne)">' + esc(selected.decidedAt || '') + '</span></div>' +
                (selected.annotation ? '<div style="margin-top:4px;color:var(--label-1);font-size:11.5px">' + esc(selected.annotation) + '</div>' : '') +
                (selected.wakeupMessage ? '<pre class="inbox-pre" style="margin-top:6px;max-height:110px">' + esc(JSON.stringify(selected.wakeupMessage, null, 2)) + '</pre>' : '') +
                '</div>'
              : '') +
            '</div></div>'
          : '';

        body.innerHTML = filterBar + '<div class="inbox-split">' + listHtml + detailHtml + '</div>';
      }

      body.scrollTop = prevScroll;
      document.getElementById('btn-inbox-refresh')?.addEventListener('click', () => fetchInbox());
      body.querySelectorAll('[data-inbox-filter]').forEach((btn) => {
        btn.addEventListener('click', () => {
          state.inboxFilter = btn.dataset.inboxFilter;
          renderCenter();
        });
      });
      body.querySelectorAll('.inbox-row[data-inbox-id]').forEach((row) => {
        row.addEventListener('click', () => {
          state.selectedInboxId = row.dataset.inboxId;
          renderCenter();
        });
      });
      const annEl = document.getElementById('inbox-annotation-input');
      if (annEl && selected) {
        annEl.addEventListener('input', () => {
          state.inboxDrafts[selected.id] = annEl.value;
        });
        document.getElementById('btn-inbox-approve')?.addEventListener('click', (ev) => {
          decideInbox(selected.id, 'approved', annEl.value, ev.currentTarget);
        });
        document.getElementById('btn-inbox-reject')?.addEventListener('click', (ev) => {
          decideInbox(selected.id, 'rejected', annEl.value, ev.currentTarget);
        });
        document.getElementById('btn-inbox-rework')?.addEventListener('click', (ev) => {
          if (!annEl.value.trim()) {
            annEl.focus();
            showToast(t('请先输入返工批注意见', 'Please enter rework annotation first'));
            return;
          }
          decideInbox(selected.id, 'rework', annEl.value, ev.currentTarget);
        });
      }
      return;
    }

    // Default view: ops (Orbital Mission Control) — in-place DOM patching when structure unchanged
    heading.textContent = t('01 RSI 任务主控台', '01 RSI MISSION CONTROL');
    const phases = [
      { id: 'plan', num: '01', name: t('规划', 'Plan') },
      { id: 'weigh', num: '02', name: t('权衡', 'Weigh') },
      { id: 'code', num: '03', name: t('编码', 'Code') },
      { id: 'test', num: '04', name: t('单测', 'Test') },
      { id: 'verify_l4', num: '05', name: t('L4', 'L4') },
      { id: 'review', num: '06', name: t('独审', 'Rev') },
      { id: 'deliver', num: '07', name: t('交付', 'Ship') },
    ];
    const hc = healthColor(d.healthScore);
    const circ = 2 * Math.PI * 27;
    const dashOffset = circ * (1 - d.healthScore / 100);
    const g = snap.gauges;
    const ghostNum = 'T' + String(snap.turnsTotal || 1);
    const hasMagpieStrip = Boolean(d.magpie && d.magpie.available && (d.magpie.usage24h || (d.magpie.quotas && d.magpie.quotas.length > 0)));
    const opsKey = lang() + '|' + (hasMagpieStrip ? 1 : 0) + '|' + snap.auditorChecks.length + '|' + snap.lanes.map((l) => l.id).join(',');

    if (body.dataset.opsKey === opsKey && document.getElementById('ops-ring-arc')) {
      const setTxt = (id, val) => { const el = document.getElementById(id); if (el && el.textContent !== val) el.textContent = val; };
      setTxt('ops-ghost', ghostNum);
      const arc = document.getElementById('ops-ring-arc');
      arc.setAttribute('stroke', hc);
      arc.setAttribute('stroke-dashoffset', dashOffset.toFixed(1));
      const rval = document.getElementById('ops-ring-val');
      if (rval) { rval.style.color = hc; rollNum(rval, String(d.healthScore)); }
      setTxt('ops-title', snap.sessionTitle || snap.sessionId);
      const led = document.getElementById('ops-ledger');
      if (led) {
        led.className = 'badge ' + (snap.ledgerExists ? 'badge-green' : 'badge-orange') + ' mono';
        led.textContent = snap.ledgerExists ? t('账本(' + snap.ledgerRuns + ')', 'Ledger(' + snap.ledgerRuns + ')') : t('账本缺失', 'No Ledger');
      }
      setTxt('ops-branch', snap.branch || 'HEAD');
      rollNum(document.getElementById('ops-kpi-orbit'), snap.phaseProgressPct + '% · ' + fmtDur(snap.elapsedSec));
      rollNum(document.getElementById('ops-kpi-ctx'), fmtTok(snap.latestContextTokens) + ' · T' + snap.turnsTotal);
      rollNum(document.getElementById('ops-kpi-kv'), snap.tokenBreakdown.cacheHitPct + '% · ' + fmtTok(snap.totalTokensUsed));
      const tf = document.getElementById('ops-track-fill');
      if (tf) tf.style.width = snap.phaseProgressPct + '%';

      body.querySelectorAll('[data-phase]').forEach((btn) => {
        const pid = btn.dataset.phase;
        const isCur = snap.currentPhase === pid;
        const visited = snap.phasesVisited.includes(pid);
        const isFilt = state.phaseLogFilter === pid;
        const nextCls = (isCur ? 'launch-node current' : visited ? 'launch-node done' : 'launch-node') + (isFilt ? ' filtered' : '');
        if (btn.className !== nextCls) btn.className = nextCls;
      });

      const patchMeter = (idVal, idFill, pct, cls) => {
        rollNum(document.getElementById(idVal), pct + '%');
        const f = document.getElementById(idFill);
        if (f) {
          const nextCls = 'raster-fill ' + cls;
          if (f.className !== nextCls) f.className = nextCls;
          const nextW = pct + '%';
          if (f.style.width !== nextW) f.style.width = nextW;
        }
      };
      patchMeter('ops-mv-gate', 'ops-mf-gate', g.gateCompliancePct, g.gateCompliancePct >= 75 ? 'green' : 'orange');
      patchMeter('ops-mv-gov', 'ops-mf-gov', g.governanceTaxPct, g.governanceTaxPct > 35 ? 'red' : 'thermal');
      patchMeter('ops-mv-resc', 'ops-mf-resc', g.humanRescuePct, g.humanRescuePct >= 30 ? 'red' : 'green');
      patchMeter('ops-mv-kv', 'ops-mf-kv', snap.tokenBreakdown.cacheHitPct, 'thermal');

      if (hasMagpieStrip) {
        const mu = d.magpie.usage24h;
        const lowestQ = (d.magpie.quotas || []).slice().sort((a, b) => a.remainingPct - b.remainingPct)[0];
        const fmtMs = (ms) => ms >= 1000 ? (ms / 1000).toFixed(1) + 's' : ms + 'ms';
        setTxt('ops-magpie-text', 'MAGPIE ' + (mu ? '$' + mu.totalCostUsd.toFixed(2) + ' · TTFT ' + fmtMs(mu.avgTtftMs) + ' · swap:' + mu.swappedCount + ' retry:' + mu.retryCount : 'ONLINE'));
        const mb = document.getElementById('ops-magpie-badge');
        if (mb) {
          const bCls = lowestQ ? (lowestQ.remainingPct <= 10 ? 'badge-red' : lowestQ.remainingPct <= 30 ? 'badge-orange' : 'badge-warm') : 'badge-warm';
          mb.className = 'badge ' + bCls + ' mono';
          mb.textContent = lowestQ ? lowestQ.name + ' ' + lowestQ.windowName + ': ' + lowestQ.remainingPct + '% · ' + fmtCountdown(lowestQ.resetsAt) + ' ›' : '02 COST ›';
        }
      }

      setTxt('ops-agent-state', snap.agentState);
      snap.auditorChecks.forEach((ck, idx) => {
        const row = body.querySelector('[data-gate="' + idx + '"]');
        if (!row) return;
        const bCls = ck.status === 'pass' ? 'badge-green' : ck.status === 'warn' ? 'badge-orange' : ck.status === 'fail' ? 'badge-red' : '';
        const icon = ck.status === 'pass' ? 'OK' : ck.status === 'warn' ? 'WARN' : ck.status === 'fail' ? 'FAIL' : ck.status.toUpperCase();
        const badge = row.querySelector('.gate-badge');
        if (badge) { badge.className = 'badge gate-badge ' + bCls + ' mono'; badge.textContent = icon; }
        const lbl = row.querySelector('.gate-label');
        const lblTxt = locGateLabel(ck);
        if (lbl && lbl.textContent !== lblTxt) lbl.textContent = lblTxt;
        const det = row.querySelector('.gate-detail');
        const detTxt = locGateDetail(ck) + ' ›';
        if (det && det.textContent !== detTxt) det.textContent = detTxt;
      });

      snap.lanes.forEach((rawLane) => {
        const lane = locLane(rawLane);
        const card = body.querySelector('[data-lane="' + lane.id + '"]');
        if (!card) return;
        const barCls = lane.status === 'error' ? 'red' : lane.status === 'warn' ? 'orange' : lane.status === 'done' ? 'green' : 'thermal';
        const bCls = lane.status === 'error' ? 'badge-red' : lane.status === 'warn' ? 'badge-orange' : lane.status === 'done' ? 'badge-green' : 'badge-warm';
        const b = card.querySelector('.lane-badge');
        if (b) { b.className = 'badge lane-badge ' + bCls + ' mono'; b.textContent = lane.status.toUpperCase(); }
        const act = card.querySelector('.lane-action');
        if (act && act.textContent !== '$ ' + lane.currentAction) act.textContent = '$ ' + lane.currentAction;
        const fill = card.querySelector('.lane-fill');
        if (fill) { fill.className = 'raster-fill lane-fill ' + barCls; fill.style.width = lane.progressPct + '%'; }
        const det = card.querySelector('.lane-detail');
        if (det && det.textContent !== lane.detail) det.textContent = lane.detail;
        const pct = card.querySelector('.lane-pct');
        if (pct) rollNum(pct, lane.progressPct + '%');
      });
      return;
    }

    body.dataset.opsKey = opsKey;
    body.dataset.viewKey = '';
    body.innerHTML =
      // Card 1: Hero Telemetry with Ghost Watermark & Launch Track
      '<div class="card">' +
      '<div class="hero-ghost" id="ops-ghost" aria-hidden="true">' + esc(ghostNum) + '</div>' +
      '<div class="hero-grid">' +
      '<div class="health-ring-wrap">' +
      '<svg class="health-ring-svg" viewBox="0 0 64 64" aria-hidden="true">' +
      '<circle cx="32" cy="32" r="27" fill="none" stroke="rgba(255,244,224,0.10)" stroke-width="4" stroke-dasharray="2.5 3.5"/>' +
      '<circle id="ops-ring-arc" cx="32" cy="32" r="27" fill="none" stroke="' + hc + '" stroke-width="4" stroke-linecap="round" stroke-dasharray="' + circ.toFixed(1) + '" stroke-dashoffset="' + dashOffset.toFixed(1) + '" style="transition:stroke-dashoffset 480ms var(--spring)"/>' +
      '</svg>' +
      '<div class="health-ring-val"><strong id="ops-ring-val" class="mono" style="color:' + hc + '">' + d.healthScore + '</strong><span>HEALTH</span></div>' +
      '</div>' +
      '<div style="min-width:0">' +
      '<div class="kv-row"><strong id="ops-title" style="font-size:14.5px;letter-spacing:-0.02em;color:var(--incandescent);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(snap.sessionTitle || snap.sessionId) + '</strong>' +
      '<div style="display:flex;gap:6px;flex-shrink:0"><span id="ops-ledger" class="badge ' + (snap.ledgerExists ? 'badge-green' : 'badge-orange') + ' mono">' +
      esc(snap.ledgerExists ? t('账本(' + snap.ledgerRuns + ')', 'Ledger(' + snap.ledgerRuns + ')') : t('账本缺失', 'No Ledger')) + '</span>' +
      '<span id="ops-branch" class="badge badge-warm mono">' + esc(snap.branch || 'HEAD') + '</span></div></div>' +
      '<div class="kpi-strip">' +
      '<div class="kpi-tile"><div class="k-lbl">' + esc(t('轨道进度', 'Orbit')) + '</div><div id="ops-kpi-orbit" class="k-val mono">' + snap.phaseProgressPct + '% · ' + fmtDur(snap.elapsedSec) + '</div></div>' +
      '<div class="kpi-tile"><div class="k-lbl">' + esc(t('上下文水位', 'Context')) + '</div><div id="ops-kpi-ctx" class="k-val mono">' + fmtTok(snap.latestContextTokens) + ' · T' + snap.turnsTotal + '</div></div>' +
      '<div class="kpi-tile"><div class="k-lbl">' + esc(t('KV Cache', 'KV Cache')) + '</div><div id="ops-kpi-kv" class="k-val mono">' + snap.tokenBreakdown.cacheHitPct + '% · ' + fmtTok(snap.totalTokensUsed) + '</div></div>' +
      '</div></div></div>' +
      '<div class="launch-track">' +
      phases.map((p, idx) => {
        const isCur = snap.currentPhase === p.id;
        const visited = snap.phasesVisited.includes(p.id);
        const isFilt = state.phaseLogFilter === p.id;
        const cls = (isCur ? 'launch-node current' : visited ? 'launch-node done' : 'launch-node') + (isFilt ? ' filtered' : '');
        const sep = idx < phases.length - 1 ? '<span class="launch-sep">—</span>' : '';
        return '<button type="button" class="' + cls + '" data-phase="' + p.id + '" title="' + esc(t('点击过滤右侧该阶段日志', 'Click to filter logs by phase')) + '"><span class="mono">' + p.num + '</span> ' + esc(p.name) + '</button>' + sep;
      }).join('') +
      '</div>' +
      '<div class="raster-track" style="margin-top:10px"><div id="ops-track-fill" class="raster-fill thermal" style="width:' + snap.phaseProgressPct + '%"></div></div>' +
      '</div>' +

      // Card 2: Actions + Halftone Raster Health Gauges (+ Magpie Quota Strip if available)
      '<div class="card">' +
      '<div class="action-grid-3">' +
      '<button class="btn btn-primary" id="act-ai" type="button">' + esc(t('AI 快速体检', 'Fast AI Audit')) + '</button>' +
      '<button class="btn" id="act-deep" type="button">' + esc(t('深度 Kit 复盘', 'Deep Kit Retro')) + '</button>' +
      '<button class="btn" id="act-export" type="button">' + esc(t('导出复盘草稿', 'Export Draft')) + '</button>' +
      '</div>' +
      '<div class="meter-list">' +
      '<div class="meter-item"><div class="meter-head"><span>' + esc(t('门禁合规率', 'Gate Pass')) + '</span><span id="ops-mv-gate" class="mono">' + g.gateCompliancePct + '%</span></div><div class="raster-track"><div id="ops-mf-gate" class="raster-fill ' + (g.gateCompliancePct >= 75 ? 'green' : 'orange') + '" style="width:' + g.gateCompliancePct + '%"></div></div></div>' +
      '<div class="meter-item"><div class="meter-head"><span>' + esc(t('治理税占比', 'Gov Tax')) + '</span><span id="ops-mv-gov" class="mono">' + g.governanceTaxPct + '%</span></div><div class="raster-track"><div id="ops-mf-gov" class="raster-fill ' + (g.governanceTaxPct > 35 ? 'red' : 'thermal') + '" style="width:' + g.governanceTaxPct + '%"></div></div></div>' +
      '<div class="meter-item"><div class="meter-head"><span>' + esc(t('人工救火率', 'Rescue Rate')) + '</span><span id="ops-mv-resc" class="mono">' + g.humanRescuePct + '%</span></div><div class="raster-track"><div id="ops-mf-resc" class="raster-fill ' + (g.humanRescuePct >= 30 ? 'red' : 'green') + '" style="width:' + g.humanRescuePct + '%"></div></div></div>' +
      '<div class="meter-item"><div class="meter-head"><span>' + esc(t('KV Cache 命中', 'KV Cache Hit')) + '</span><span id="ops-mv-kv" class="mono">' + snap.tokenBreakdown.cacheHitPct + '%</span></div><div class="raster-track"><div id="ops-mf-kv" class="raster-fill thermal" style="width:' + snap.tokenBreakdown.cacheHitPct + '%"></div></div></div>' +
      '</div>' +
      (hasMagpieStrip
        ? (() => {
            const mu = d.magpie.usage24h;
            const lowestQ = (d.magpie.quotas || []).slice().sort((a, b) => a.remainingPct - b.remainingPct)[0];
            const fmtMs = (ms) => ms >= 1000 ? (ms / 1000).toFixed(1) + 's' : ms + 'ms';
            return '<div class="magpie-strip" id="btn-magpie-cost" title="' + esc(t('点击查看 02 成本与完整配额', 'Click to open 02 Cost & Quota')) + '">' +
              '<span id="ops-magpie-text" class="mono" style="color:var(--champagne)">MAGPIE ' +
              (mu ? '$' + mu.totalCostUsd.toFixed(2) + ' · TTFT ' + fmtMs(mu.avgTtftMs) + ' · swap:' + mu.swappedCount + ' retry:' + mu.retryCount : 'ONLINE') +
              '</span>' +
              (lowestQ
                ? '<span id="ops-magpie-badge" class="badge ' + (lowestQ.remainingPct <= 10 ? 'badge-red' : lowestQ.remainingPct <= 30 ? 'badge-orange' : 'badge-warm') + ' mono">' +
                  esc(lowestQ.name + ' ' + lowestQ.windowName + ': ' + lowestQ.remainingPct + '% · ' + fmtCountdown(lowestQ.resetsAt)) + ' ›</span>'
                : '<span id="ops-magpie-badge" class="badge badge-warm mono">02 COST ›</span>') +
              '</div>';
          })()
        : '') +
      '</div>' +

      // Card 3: Bypass Gate Audit
      '<div class="card">' +
      '<div class="kv-row" style="margin-bottom:5px"><strong style="font-size:12.5px;letter-spacing:0.02em">' + esc(t('旁路门禁审计', 'BYPASS GATE AUDIT')) + '</strong>' +
      '<span id="ops-agent-state" class="badge mono">' + esc(snap.agentState) + '</span></div>' +
      snap.auditorChecks.map((ck, idx) => {
        const bCls = ck.status === 'pass' ? 'badge-green' : ck.status === 'warn' ? 'badge-orange' : ck.status === 'fail' ? 'badge-red' : '';
        const icon = ck.status === 'pass' ? 'OK' : ck.status === 'warn' ? 'WARN' : ck.status === 'fail' ? 'FAIL' : ck.status.toUpperCase();
        return '<div class="gate-row" data-gate="' + idx + '" title="' + esc(t('点击查看详情与修复命令', 'Click to inspect & copy fix command')) + '"><div><span class="badge gate-badge ' + bCls + ' mono">' + esc(icon) + '</span> <span class="gate-label" style="margin-left:6px;color:var(--label-1)">' + esc(locGateLabel(ck)) + '</span></div>' +
          '<span class="mono gate-detail" style="color:var(--label-3);font-size:11px">' + esc(locGateDetail(ck)) + ' ›</span></div>';
      }).join('') +
      '</div>' +

      // Card 4: 3 Parallel Lane Tiles
      '<div class="lanes-grid">' +
      snap.lanes.map((rawLane) => {
        const lane = locLane(rawLane);
        const barCls = lane.status === 'error' ? 'red' : lane.status === 'warn' ? 'orange' : lane.status === 'done' ? 'green' : 'thermal';
        const bCls = lane.status === 'error' ? 'badge-red' : lane.status === 'warn' ? 'badge-orange' : lane.status === 'done' ? 'badge-green' : 'badge-warm';
        return '<div class="card interactive" data-lane="' + esc(lane.id) + '">' +
          '<div class="kv-row"><strong style="font-size:12px">' + esc(lane.label) + '</strong><span class="badge lane-badge ' + bCls + ' mono">' + esc(lane.status.toUpperCase()) + '</span></div>' +
          '<div style="font-size:11px;color:var(--label-3);margin-top:4px">' + esc(lane.role) + '</div>' +
          '<div class="mono lane-action" style="font-size:10.5px;color:var(--label-2);margin:7px 0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">$ ' + esc(lane.currentAction) + '</div>' +
          '<div class="raster-track"><div class="raster-fill lane-fill ' + barCls + '" style="width:' + lane.progressPct + '%"></div></div>' +
          '<div class="kv-row" style="margin-top:6px"><span class="mono lane-detail" style="font-size:10.5px;color:var(--label-3)">' + esc(lane.detail) + '</span><span class="mono lane-pct" style="font-size:10.5px;color:var(--incandescent)">' + lane.progressPct + '%</span></div>' +
          '</div>';
      }).join('') +
      '</div>';
    body.scrollTop = prevScroll;

    document.getElementById('act-ai')?.addEventListener('click', (ev) => sendAction('trigger_ai', undefined, ev.currentTarget));
    document.getElementById('act-deep')?.addEventListener('click', (ev) => sendAction('trigger_deep', undefined, ev.currentTarget));
    document.getElementById('act-export')?.addEventListener('click', (ev) => sendAction('export_retro', undefined, ev.currentTarget));
    document.getElementById('btn-magpie-cost')?.addEventListener('click', () => switchView('cost'));

    body.querySelectorAll('[data-phase]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const pid = btn.dataset.phase;
        state.phaseLogFilter = state.phaseLogFilter === pid ? null : pid;
        renderCenter();
        renderLogs();
        showToast(state.phaseLogFilter ? t('已按阶段过滤日志: ' + pid, 'Filtered logs: ' + pid) : t('已恢复全量日志', 'Showing all logs'));
      });
    });

    body.querySelectorAll('[data-gate]').forEach((row) => {
      row.addEventListener('click', () => {
        const curSnap = state.data?.snapshot;
        const ck = curSnap?.auditorChecks?.[Number(row.dataset.gate)];
        if (!ck) return;
        const fixCmd = ck.stage === 'pre_code'
          ? 'rsi weigh --root ' + curSnap.repoRoot
          : ck.stage === 'pre_claim'
            ? 'rsi eval --root ' + curSnap.repoRoot
            : 'git -C ' + curSnap.repoRoot + ' status --short';
        const html =
          '<div class="card"><div class="kv-row"><strong>' + esc(locGateLabel(ck)) + '</strong><span class="badge mono">' + esc(ck.status.toUpperCase()) + '</span></div>' +
          '<div style="margin-top:8px;color:var(--label-2)">' + esc(locGateDetail(ck)) + '</div></div>' +
          '<div class="cmd-box"><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(fixCmd) + '</span>' +
          '<button class="btn" id="btn-copy-gate-cmd" type="button">' + esc(t('复制命令', 'Copy')) + '</button></div>';
        openInspector(t('门禁审计详情 · ' + ck.stage, 'Gate Audit · ' + ck.stage), html);
        document.getElementById('btn-copy-gate-cmd')?.addEventListener('click', (ev) => copyText(fixCmd, ev.currentTarget));
      });
    });
    body.querySelectorAll('[data-lane]').forEach((card) => {
      card.addEventListener('click', () => {
        const curSnap = state.data?.snapshot;
        const lid = card.dataset.lane;
        const rawLane = curSnap?.lanes?.find((l) => l.id === lid);
        if (!rawLane) return;
        const lane = locLane(rawLane);
        let extra = '';
        if (lid === 'reviewer' && curSnap.reviewers.length > 0) {
          extra = '<table class="table-lite"><thead><tr><th>Agent</th><th>Status</th><th>Size</th><th>Time</th></tr></thead><tbody>' +
            curSnap.reviewers.map((r) => '<tr><td class="mono">' + esc(r.agentId) + '</td><td>' + esc(r.status) + '</td><td class="mono">' + Math.round(r.bytes / 1024) + ' KB</td><td class="mono">' + r.durationSec + 's</td></tr>').join('') +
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
    document.getElementById('swim-title').textContent = t('泳道矩阵 · 归因', 'SWIMLANE · ATTRIBUTION');
    document.getElementById('swim-badge').textContent = snap.activeTurnRunning ? 'LIVE' : 'IDLE';

    const cellClass = (c) => c === '<>' ? 'c-gate' : c === '##' ? 'c-edit' : c === '==' ? 'c-test' : c === 'XX' ? 'c-stall' : c === '||' ? 'c-io' : '';
    const cellDesc = (c) => c === '<>' ? t('门禁 / 决策', 'Gate / Decision') : c === '##' ? t('代码修改', 'Code Edit') : c === '==' ? t('测试 / L4 / 独审', 'Test / L4 / Review') : c === 'XX' ? t('停滞 / sleep / 救火', 'Stall / Sleep / Rescue') : c === '||' ? t('IO / 读档', 'IO / Read') : t('空闲', 'Idle');
    const swimHtml = snap.timeline.map((row) =>
      '<div class="swimlane-row"><span class="mono" style="color:' + (row.id === 'human' ? 'var(--champagne)' : 'var(--label-2)') + '">' + esc(row.label) + '</span>' +
      '<div class="swim-cells">' + row.cells.slice(-34).map((c, ci) => '<span class="swim-cell ' + cellClass(c) + '" data-srow="' + esc(row.label) + '" data-scell="' + esc(c) + '" data-sidx="' + ci + '"></span>').join('') + '</div></div>'
    ).join('');

    const attrHtml = snap.attribution.map((a) => {
      const cls = a.id === 'tests_l4' ? 'green' : 'thermal';
      return '<div class="meter-item"><div class="meter-head"><span>' + esc(locAttrLabel(a)) + '</span><span class="mono">' + a.pct + '%</span></div>' +
        '<div class="raster-track"><div class="raster-fill ' + cls + '" style="width:' + a.pct + '%"></div></div></div>';
    }).join('');

    const dc = snap.defectCatch;
    const swimBody = document.getElementById('swim-body');
    const swimKey = lang() + '|' + snap.timeline.map((r) => r.id + ':' + r.cells.slice(-34).join('')).join('/') + '|' + snap.attribution.map((a) => a.pct).join(',') + '|' + JSON.stringify(dc);
    if (swimBody.dataset.swimKey === swimKey) return;
    swimBody.dataset.swimKey = swimKey;
    const prevSwimScroll = swimBody.scrollTop;
    swimBody.innerHTML =
      '<div>' + swimHtml + '</div>' +
      '<div class="swim-caption" id="swim-caption">' + esc(t('悬停格查看动作 · 点击定位日志', 'Hover cell to inspect · Click to jump log')) + '</div>' +
      '<div style="display:flex;gap:10px;flex-wrap:wrap;font-size:10px;color:var(--label-3);padding-bottom:7px;border-bottom:0.5px solid var(--sep)">' +
      '<span><span style="color:var(--champagne)">■</span> ' + esc(t('门禁', 'Gate')) + '</span>' +
      '<span><span style="color:var(--orange)">■</span> ' + esc(t('改码', 'Edit')) + '</span>' +
      '<span><span style="color:var(--green)">■</span> ' + esc(t('测试/L4', 'Test/L4')) + '</span>' +
      '<span><span style="color:var(--red)">■</span> ' + esc(t('停滞/救火', 'Stall')) + '</span></div>' +
      '<div style="display:flex;flex-direction:column;gap:7px">' + attrHtml + '</div>' +
      '<div style="display:flex;gap:5px;flex-wrap:wrap;margin-top:2px">' +
      '<span class="badge badge-warm mono">' + esc(t('单测', 'Unit')) + ' ' + dc.unitTest + '</span>' +
      '<span class="badge badge-green mono">L4 ' + dc.l4Browser + '</span>' +
      '<span class="badge mono">' + esc(t('独审', 'Rev')) + ' ' + dc.rsiReviewer + '</span>' +
      '<span class="badge ' + (dc.humanRescue > 0 ? 'badge-red' : '') + ' mono">' + esc(t('救火', 'Resc')) + ' ' + dc.humanRescue + '</span>' +
      '</div>';
    swimBody.scrollTop = prevSwimScroll;

    const capEl = document.getElementById('swim-caption');
    swimBody.querySelectorAll('.swim-cell').forEach((cell) => {
      cell.addEventListener('mouseenter', () => {
        if (capEl) capEl.textContent = cell.dataset.srow + ' #' + (Number(cell.dataset.sidx) + 1) + ' · ' + cellDesc(cell.dataset.scell);
      });
      cell.addEventListener('click', () => {
        const sym = cell.dataset.scell;
        if (sym === 'XX') {
          state.logLevel = 'warn';
          document.querySelectorAll('[data-loglvl]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.loglvl === 'warn')));
        } else {
          state.logLevel = 'all';
          document.querySelectorAll('[data-loglvl]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.loglvl === 'all')));
        }
        state.highlightLogIdx = 0;
        renderLogs();
        showToast(t('已联动定位日志: ' + cell.dataset.srow + ' · ' + cellDesc(sym), 'Jumped log: ' + cell.dataset.srow));
      });
    });
  }

  function matchesPhaseFilter(log, pid) {
    if (!pid) return true;
    const hay = (log.actor + ' ' + log.text).toLowerCase();
    if (pid === 'plan') return hay.includes('plan') || hay.includes('user');
    if (pid === 'weigh') return hay.includes('weigh') || hay.includes('damn') || hay.includes('auditor');
    if (pid === 'code') return hay.includes('edit') || hay.includes('write') || hay.includes('main');
    if (pid === 'test') return hay.includes('test') || hay.includes('pytest') || hay.includes('unittest');
    if (pid === 'verify_l4') return hay.includes('l4') || hay.includes('eval') || hay.includes('browser');
    if (pid === 'review') return hay.includes('review') || hay.includes('agent-');
    if (pid === 'deliver') return hay.includes('commit') || hay.includes('git') || hay.includes('ship');
    return true;
  }

  function renderLogs() {
    const d = state.data;
    if (!d) return;
    const phaseChip = document.getElementById('log-phase-chip');
    if (state.phaseLogFilter) {
      phaseChip.style.display = 'inline-flex';
      phaseChip.textContent = state.phaseLogFilter + ' ×';
    } else {
      phaseChip.style.display = 'none';
    }

    const logs = (d.snapshot.logs || []).filter((l) => {
      if (l.ts < state.clearedLogBeforeTs) return false;
      if (state.logLevel === 'warn' && l.level !== 'warn' && l.level !== 'crit') return false;
      if (!matchesPhaseFilter(l, state.phaseLogFilter)) return false;
      return true;
    });
    const el = document.getElementById('log-body');
    const jumpBtn = document.getElementById('btn-log-jump');
    const wasAtBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 36;
    const prevCount = state.lastLogCount;
    const deltaLogs = Math.max(0, logs.length - prevCount);
    state.lastLogCount = logs.length;

    const sliced = logs.slice(-80);
    const lastLog = sliced[sliced.length - 1];
    const logKey = lang() + '|' + state.logLevel + '|' + (state.phaseLogFilter || '') + '|' + state.clearedLogBeforeTs + '|' + state.highlightLogIdx + '|' + sliced.length + '|' + (lastLog ? lastLog.ts + ':' + lastLog.text : '');
    if (el.dataset.logKey === logKey) return;
    el.dataset.logKey = logKey;
    const prevLogScroll = el.scrollTop;
    el.innerHTML = sliced.map((l, idx) => {
      const dt = new Date(l.ts);
      const ts = String(dt.getHours()).padStart(2, '0') + ':' + String(dt.getMinutes()).padStart(2, '0');
      const lvl = l.level === 'crit' ? 'lvl-crit' : l.level === 'warn' ? 'lvl-warn' : l.level === 'ok' ? 'lvl-ok' : '';
      const hl = state.highlightLogIdx >= 0 && idx === sliced.length - 1 ? ' hl' : '';
      return '<div class="log-line' + hl + '" data-logcopy="' + esc('[' + ts + '] [' + l.actor + '] ' + l.text) + '" title="' + esc(t('点击复制日志', 'Click to copy')) + '"><span class="log-ts">' + ts + '</span><span class="log-actor">' + esc(l.actor) + '</span><span class="log-msg ' + lvl + '">' + esc(l.text) + '</span></div>';
    }).join('');
    state.highlightLogIdx = -1;

    el.querySelectorAll('[data-logcopy]').forEach((row) => {
      row.addEventListener('click', () => copyText(row.dataset.logcopy));
    });

    if (wasAtBottom) {
      el.scrollTop = el.scrollHeight;
      state.unreadLogs = 0;
      jumpBtn.classList.remove('visible');
    } else {
      el.scrollTop = prevLogScroll;
      if (deltaLogs > 0) {
        state.unreadLogs += deltaLogs;
        jumpBtn.textContent = t('↓ ' + state.unreadLogs + ' 条新事件', '↓ ' + state.unreadLogs + ' new');
        jumpBtn.classList.add('visible');
      }
    }
  }

  function renderReplayBar() {
    const rp = state.data?.ui?.replay;
    const bar = document.getElementById('replay-bar');
    if (!bar) return;
    if (!rp || !rp.active) {
      bar.classList.remove('visible');
      return;
    }
    bar.classList.add('visible');
    document.getElementById('replay-badge').textContent = t('回放', 'REPLAY');
    document.getElementById('btn-replay-prev').title = t('后退一步', 'Step back');
    document.getElementById('btn-replay-next').title = t('前进一步', 'Step forward');
    document.getElementById('btn-replay-play').textContent = rp.playing ? '⏸' : '▶';
    document.getElementById('btn-replay-speed').textContent = rp.speed + 'x';
    document.getElementById('btn-replay-exit').textContent = t('✕ 退出回放', '✕ Exit');
    const slider = document.getElementById('replay-slider');
    slider.max = String(Math.max(1, rp.total));
    if (!state.replayDragging) {
      slider.value = String(rp.index);
      const tsStr = rp.currentTs ? ' · ' + new Date(rp.currentTs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '';
      document.getElementById('replay-meta').textContent = rp.index + ' / ' + rp.total + tsStr;
    }
  }

  function renderAll() {
    renderTopBar();
    renderReplayBar();
    renderFleet();
    renderCenter();
    renderSwimlaneAndAttribution();
    renderLogs();
  }

  async function boot() {
    try {
      const res = await fetch('/api/state', { cache: 'no-store' });
      ingestState(await res.json());
    } catch (err) {
      document.getElementById('sse-status').textContent = 'OFFLINE';
    }
    fetchInbox();

    const es = new EventSource('/api/events');
    es.addEventListener('state', (ev) => {
      try {
        document.getElementById('sse-status').textContent = 'SSE LIVE';
        document.getElementById('sse-dot').style.background = 'var(--green)';
        ingestState(JSON.parse(ev.data));
      } catch {}
    });
    es.addEventListener('inbox', (ev) => {
      try {
        ingestInbox(JSON.parse(ev.data));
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
  let ownedInbox: ApprovalInbox | null = opts.inbox ? null : opts.inboxDbPath ? new ApprovalInbox(opts.inboxDbPath) : null
  const getInbox = (): ApprovalInbox => {
    if (opts.inbox) return opts.inbox
    if (!ownedInbox) {
      const repoRoot = opts.getState().snapshot.repoRoot || process.cwd()
      ownedInbox = new ApprovalInbox(resolveInboxPath(repoRoot, opts.inboxDbPath))
    }
    return ownedInbox
  }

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

  const broadcastInbox = (): void => {
    if (clients.size === 0) return
    const inbox = opts.inbox ?? ownedInbox
    if (!inbox) return
    const payload = `event: inbox\ndata: ${JSON.stringify({ counts: inbox.counts(), cards: inbox.list() })}\n\n`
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
    const parsedUrl = new URL(rawUrl, `http://${host}`)
    const pathOnly = parsedUrl.pathname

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

    if (req.method === 'GET' && pathOnly === '/api/inbox') {
      try {
        const statusParam = parsedUrl.searchParams.get('status') ?? undefined
        const kindParam = parsedUrl.searchParams.get('kind') ?? undefined
        const repoParam = parsedUrl.searchParams.get('repo') ?? undefined
        const limitParam = parsedUrl.searchParams.get('limit')
        if (statusParam && !isInboxCardStatus(statusParam)) {
          sendJson(res, 400, { ok: false, error: `invalid status: ${statusParam}` })
          return
        }
        if (kindParam && !isInboxCardKind(kindParam)) {
          sendJson(res, 400, { ok: false, error: `invalid kind: ${kindParam}` })
          return
        }
        const inbox = getInbox()
        const cards = inbox.list({
          status: statusParam as InboxCardStatus | undefined,
          kind: kindParam as InboxCardKind | undefined,
          repo: repoParam,
          limit: limitParam ? Number(limitParam) : undefined,
        })
        sendJson(res, 200, { ok: true, dbPath: inbox.dbPath, counts: inbox.counts(), cards })
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) })
      }
      return
    }

    if (req.method === 'POST' && pathOnly === '/api/inbox') {
      try {
        const parsed = (await readJsonBody(req, 512 * 1024)) as Partial<InboxCardInput>
        if (!parsed || typeof parsed.title !== 'string' || !parsed.title.trim()) {
          sendJson(res, 400, { ok: false, error: 'missing title' })
          return
        }
        if (parsed.kind !== undefined && !isInboxCardKind(String(parsed.kind))) {
          sendJson(res, 400, { ok: false, error: `invalid kind: ${String(parsed.kind)}` })
          return
        }
        const inbox = getInbox()
        const card = inbox.add({
          id: typeof parsed.id === 'string' ? parsed.id : undefined,
          kind: parsed.kind,
          title: parsed.title,
          summary: typeof parsed.summary === 'string' ? parsed.summary : undefined,
          repo: typeof parsed.repo === 'string' ? parsed.repo : undefined,
          candidateSha: typeof parsed.candidateSha === 'string' ? parsed.candidateSha : undefined,
          diffExcerpt: typeof parsed.diffExcerpt === 'string' ? parsed.diffExcerpt : undefined,
          metricsJson: parsed.metricsJson,
          evidencePaths: Array.isArray(parsed.evidencePaths) ? parsed.evidencePaths.map(String) : undefined,
          taskId: typeof parsed.taskId === 'string' ? parsed.taskId : undefined,
          dispatchId: typeof parsed.dispatchId === 'string' ? parsed.dispatchId : undefined,
        })
        broadcastInbox()
        sendJson(res, 200, { ok: true, card, counts: inbox.counts() })
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) })
      }
      return
    }

    if (req.method === 'POST' && pathOnly === '/api/inbox/decide') {
      try {
        const parsed = (await readJsonBody(req)) as { id?: unknown; decision?: unknown; annotation?: unknown }
        if (!parsed || typeof parsed.id !== 'string' || !parsed.id.trim()) {
          sendJson(res, 400, { ok: false, error: 'missing id' })
          return
        }
        if (typeof parsed.decision !== 'string' || !isInboxDecision(parsed.decision)) {
          sendJson(res, 400, { ok: false, error: 'invalid decision (expected approved | rejected | rework)' })
          return
        }
        const inbox = getInbox()
        const card = inbox.decide(parsed.id, {
          decision: parsed.decision,
          annotation: typeof parsed.annotation === 'string' ? parsed.annotation : '',
        })
        broadcastInbox()
        sendJson(res, 200, { ok: true, card, wakeupMessage: card.wakeupMessage, counts: inbox.counts() })
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        sendJson(res, msg.includes('not found') ? 404 : 400, { ok: false, error: msg })
      }
      return
    }

    if (req.method === 'GET' && pathOnly === '/api/events') {
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
      })
      res.write(`event: state\ndata: ${JSON.stringify(opts.getState())}\n\n`)
      const activeInbox = opts.inbox ?? ownedInbox
      if (activeInbox) {
        res.write(`event: inbox\ndata: ${JSON.stringify({ counts: activeInbox.counts(), cards: activeInbox.list() })}\n\n`)
      }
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
    if (ownedInbox) {
      ownedInbox.close()
      ownedInbox = null
    }
  }

  return { server, host, port: boundPort, url, broadcast, broadcastInbox, close }
}
