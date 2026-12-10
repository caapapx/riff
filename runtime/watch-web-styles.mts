export const WATCH_WEB_CSS = `:root {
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
  gap: 10px;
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
  flex: 0 1 210px;
}

.brand-mark {
  width: 28px;
  height: 28px;
  flex-shrink: 0;
  display: block;
  cursor: pointer;
  image-rendering: pixelated;
  filter: drop-shadow(0 0 8px rgba(229, 169, 60, 0.28));
  transition: filter 160ms ease;
}

.brand-mark:hover {
  filter: drop-shadow(0 0 10px rgba(229, 169, 60, 0.5));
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
  flex-wrap: wrap;
  gap: 2px;
  flex-shrink: 1;
  min-width: 0;
}

.nav-tab {
  appearance: none;
  border: none;
  background: transparent;
  color: var(--label-3);
  font-family: inherit;
  font-size: 11.5px;
  font-weight: 500;
  letter-spacing: 0.02em;
  padding: 6px 10px;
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
  left: 10px;
  right: 10px;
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
  gap: 7px;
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

/* ── Approval Inbox View & Best-of-K Comparison Grid ───────────────────── */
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

.bok-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
  gap: 9px;
  margin-top: 8px;
}
.bok-card {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 10px 11px;
  border-radius: 9px;
  background: rgba(0, 0, 0, 0.42);
  box-shadow: var(--rim-card);
}
.bok-card.winner {
  background: rgba(48, 209, 88, 0.08);
  box-shadow: inset 0 0 0 1px rgba(48, 209, 88, 0.48);
}
.bok-card.reverted {
  opacity: 0.62;
  background: rgba(255, 69, 58, 0.05);
}
.bok-meta-row {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  font-size: 10.5px;
  color: var(--label-2);
}
.bok-diff-pre {
  margin: 0;
  padding: 7px 8px;
  border-radius: 6px;
  background: rgba(0, 0, 0, 0.56);
  box-shadow: var(--rim-card);
  font-family: var(--font-mono);
  font-size: 10.5px;
  line-height: 1.42;
  color: var(--champagne);
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 120px;
  overflow-y: auto;
}

/* ── 05 Execution Dials Panel ──────────────────────────────────────────── */
.dials-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}
@media (max-width: 1120px) {
  .dials-grid { grid-template-columns: 1fr; }
}
.dial-card {
  padding: 11px 12px;
  border-radius: 9px;
  background: rgba(0, 0, 0, 0.38);
  box-shadow: var(--rim-card);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.dial-range {
  width: 100%;
  accent-color: var(--incandescent);
  cursor: pointer;
}
.dial-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}
.dial-pill {
  appearance: none;
  border: none;
  background: rgba(255, 255, 255, 0.04);
  color: var(--label-2);
  font-family: var(--font-mono);
  font-size: 11px;
  padding: 4px 9px;
  border-radius: 6px;
  cursor: pointer;
  box-shadow: var(--rim-card);
  transition: background-color 140ms ease, color 140ms ease;
}
.dial-pill[aria-pressed="true"] {
  background: var(--incandescent);
  color: #060608;
  font-weight: 600;
}
.dial-budget-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
}
@media (max-width: 1120px) {
  .dial-budget-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
.dial-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.dial-input, .intake-input, .intake-select {
  width: 100%;
  padding: 6px 9px;
  border-radius: 7px;
  border: none;
  background: rgba(0, 0, 0, 0.54);
  box-shadow: var(--rim-card);
  color: var(--label-1);
  font-family: var(--font-mono);
  font-size: 11.5px;
}
.dial-input:focus, .intake-input:focus, .intake-select:focus {
  outline: none;
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.42);
}
.gate-preview-box {
  padding: 10px 12px;
  border-radius: 9px;
  background: rgba(255, 255, 255, 0.03);
  box-shadow: var(--rim-card);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

/* ── 06 Intake Compiler Panel ──────────────────────────────────────────── */
.intake-form-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 9px;
}
@media (max-width: 1120px) {
  .intake-form-grid { grid-template-columns: 1fr; }
}
.intake-textarea {
  width: 100%;
  min-height: 76px;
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
}
.intake-textarea:focus {
  outline: none;
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.42);
}
.assertion-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 8px;
}
.assertion-item {
  padding: 7px 9px;
  border-radius: 7px;
  background: rgba(0, 0, 0, 0.42);
  box-shadow: var(--rim-card);
  font-size: 11.5px;
}

/* ── 07 Attribution & Dual-Layer Memory Panel ──────────────────────────── */
.attr-kpi-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
  margin-top: 8px;
}
@media (max-width: 1180px) {
  .attr-kpi-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
.attr-chart-wrap {
  margin-top: 10px;
  padding: 10px;
  border-radius: 9px;
  background: rgba(0, 0, 0, 0.48);
  box-shadow: var(--rim-card);
}
.attr-svg {
  width: 100%;
  height: 116px;
  display: block;
}
.patch-list, .taste-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 9px;
}
.patch-card {
  padding: 10px 11px;
  border-radius: 9px;
  background: rgba(0, 0, 0, 0.42);
  box-shadow: var(--rim-card);
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.taste-row {
  padding: 8px 10px;
  border-radius: 8px;
  background: rgba(0, 0, 0, 0.36);
  box-shadow: var(--rim-card);
  font-size: 11.5px;
}
`
