import { riffMarkClientData } from './riff-mark.mts'
import { WATCH_WEB_CLIENT_JS } from './watch-web-client.mts'
import { WATCH_WEB_CSS } from './watch-web-styles.mts'

export function renderWatchWebHtml(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark">
<title>riff · Control Tower</title>
<style>
${WATCH_WEB_CSS}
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
      <canvas id="brand-mark" class="brand-mark" width="56" height="56" title="riff" aria-hidden="true"></canvas>
      <div class="brand-title">
        <strong id="brand-name">riff</strong>
        <span id="brand-sub" class="mono">connecting...</span>
      </div>
    </div>

    <nav class="nav-tabs" role="tablist" aria-label="Console Views">
      <button class="nav-tab" role="tab" data-view="ops" aria-selected="true" id="tab-ops">01 OPS</button>
      <button class="nav-tab" role="tab" data-view="cost" aria-selected="false" id="tab-cost">02 COST</button>
      <button class="nav-tab" role="tab" data-view="retro" aria-selected="false" id="tab-retro">03 RETRO</button>
      <button class="nav-tab" role="tab" data-view="inbox" aria-selected="false" id="tab-inbox"><span id="tab-inbox-label">04 INBOX</span><span class="badge badge-orange mono" id="inbox-tab-badge" style="display:none;margin-left:5px">0</span></button>
      <button class="nav-tab" role="tab" data-view="dials" aria-selected="false" id="tab-dials">05 DIALS</button>
      <button class="nav-tab" role="tab" data-view="intake" aria-selected="false" id="tab-intake">06 INTAKE</button>
      <button class="nav-tab" role="tab" data-view="attr" aria-selected="false" id="tab-attr">07 ATTR &amp; MEM</button>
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
      <span class="hotkey-hint" id="hotkey-hint">1-7 Views · / Search · ↑↓ Fleet · R Refresh</span>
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
window.__RIFF_MARK__ = ${JSON.stringify(riffMarkClientData())};
${WATCH_WEB_CLIENT_JS}
</script>
</body>
</html>`
}
