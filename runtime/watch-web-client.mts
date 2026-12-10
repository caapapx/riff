export const WATCH_WEB_CLIENT_JS = String.raw`(() => {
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
    dials: null,
    dialsPath: '.rsi/dials.json',
    dialsPersisted: false,
    effectiveGatePreview: null,
    gateContext: {
      changeKind: 'fix',
      blastRadius: 'single_module',
      reversibility: 'git_revert_only',
      environmentRole: 'local',
    },
    intakeDraft: {
      prompt: '',
      specPath: '',
      specText: '',
      prototypePathsText: '',
      referenceRepo: '',
      tasteAnchor: '',
    },
    intakeResult: null,
    attribution: null,
    memory: { dbPath: '', exists: false, patches: [], tastePreferences: [], stats: null },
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
      .replace(/^缺\s*/, 'Missing ')
      .replace('L4验收', 'L4')
      .replace('独审', 'Review')
      .replace(/^脏文件=(\d+)\s+提交=(\d+)$/, 'dirty=$1 commits=$2')
      .replace(/^越界\((\d+)文件\/0提交\)$/, 'Over-limit ($1 files / 0 commits)')
      .replace(/^已切片提交\s+(\d+)\s+次$/, '$1 slice commit(s)');
  };
  const locLane = (lane) => {
    if (lang() !== 'en') return lane;
    const label = lane.id === 'main' ? 'main · Primary' : lane.id === 'reviewer' ? 'rsi-reviewer · Audit' : lane.label;
    const role = lane.id === 'l4'
      ? 'Live interaction + evidence gate'
      : String(lane.role || '').replace(/^(\d+)\s*席只读$/, '$1 read-only seat(s)');
    const currentAction = lane.currentAction === '尚未派发独立审查员'
      ? 'No independent reviewer dispatched'
      : String(lane.currentAction || '').replace('[盲读重]', '[heavy read]');
    const detail = lane.detail === '缺独审回执'
      ? 'No reviewer receipt'
      : String(lane.detail || '')
          .replace(/^(T\d+\.s\d+)\s+改(\d+)\s+测(\d+)$/, '$1 edits:$2 tests:$3')
          .replace(/^浏览器\s+(\d+)\s+次\s*·\s*pack\s+(\d+)\s+次$/, 'browser $1 · pack $2');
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

  // ── riff mark: improvised jazz phrases with top-row inertia ─────────────
  // Idle: improvises across phrase pool each measure. Hover: double time.
  // Click: chord hit with inertia pop. Reduced motion holds the rest pose.
  const RIFF = window.__RIFF_MARK__ || null;
  const markCanvas = document.getElementById('brand-mark');
  const markCtx = markCanvas && RIFF ? markCanvas.getContext('2d') : null;
  const markCell = markCanvas && RIFF ? markCanvas.width / RIFF.grid : 1;
  let markPhase = 0;
  let markLast = 0;
  let markLastStep = -1;
  let markPhraseIdx = 0;
  let markCapState = RIFF ? RIFF.bars.map(() => ({ cap: 0, held: false })) : [];
  let markHover = false;
  let markAccentUntil = 0;
  if (markCanvas && RIFF) {
    markCanvas.addEventListener('pointerenter', () => { markHover = true; });
    markCanvas.addEventListener('pointerleave', () => { markHover = false; });
    markCanvas.addEventListener('click', () => {
      markAccentUntil = performance.now() + RIFF.stepMs * 4;
      if (RIFF.phrases && RIFF.phrases.length > 1) {
        markPhraseIdx = (markPhraseIdx + 1 + Math.floor(Math.random() * (RIFF.phrases.length - 1))) % RIFF.phrases.length;
      }
      if (reduceMotionQuery.matches) drawRiffMark();
    });
  }

  function drawRiffMark() {
    if (!markCtx) return;
    const now = performance.now();
    const still = reduceMotionQuery.matches;
    const phrases = RIFF.phrases && RIFF.phrases.length ? RIFF.phrases : [RIFF.beat];
    const phraseLen = phrases[0][0].length;
    if (!still && markLast) markPhase += (now - markLast) / (RIFF.stepMs / (markHover ? 2 : 1));
    markLast = now;
    const rawStep = still ? -1 : Math.floor(markPhase);
    const step = rawStep < 0 ? -1 : ((rawStep % phraseLen) + phraseLen) % phraseLen;
    if (!still && rawStep !== markLastStep) {
      if (markLastStep >= 0 && Math.floor(rawStep / phraseLen) !== Math.floor(markLastStep / phraseLen) && phrases.length > 1) {
        markPhraseIdx = (markPhraseIdx + 1 + Math.floor(Math.random() * (phrases.length - 1))) % phrases.length;
      }
      markLastStep = rawStep;
      const curPhrase = phrases[markPhraseIdx];
      RIFF.bars.forEach((_, b) => {
        const body = Math.max(0, curPhrase[b][step] || 0);
        const st = markCapState[b];
        if (body >= st.cap) {
          st.cap = body;
          st.held = body > 0;
        } else if (st.held) {
          st.held = false;
        } else {
          st.cap = Math.max(body, st.cap - 1);
        }
      });
    }
    const accent = now < markAccentUntil;
    const c = markCell;
    const curPhrase = phrases[markPhraseIdx];
    markCtx.clearRect(0, 0, markCanvas.width, markCanvas.height);
    RIFF.bars.forEach((bar, b) => {
      const base = step < 0 ? 0 : (curPhrase[b][step] || 0);
      const lift = accent ? Math.max(base, 0) + 1 : base;
      const capGap = accent ? 1 : (step < 0 ? 0 : Math.max(0, markCapState[b].cap - Math.max(0, base)));
      const up = Math.max(0, lift);
      const top = bar.bottom - RIFF.shape.length + 1;
      markCtx.fillStyle = bar.accent ? RIFF.colors.brass : RIFF.colors.ivory;
      markCtx.globalAlpha = lift > 0 || capGap > 0 ? 1 : 0.88;
      RIFF.shape.forEach((span, row) => {
        const extra = row === 0 ? capGap : 0;
        for (let x = span[0]; x <= span[1]; x++) {
          markCtx.fillRect((bar.x + x) * c, (top + row - up - extra) * c, c, c);
        }
      });
    });
    markCtx.globalAlpha = 1;
  }

  function drawOrbitalFrame() {
    drawRiffMark();
    const w = window.innerWidth;
    const h = window.innerHeight;
    if (w > 0 && h > 0) {
      orbCtx.fillStyle = '#020203';
      orbCtx.fillRect(0, 0, w, h);

      const breathe = reduceMotionQuery.matches ? 1 : 0.94 + Math.sin(tick * 0.015) * 0.06;

      const g1 = orbCtx.createRadialGradient(w * 0.04, h * 0.72, 10, w * 0.08, h * 0.68, Math.max(w, h) * 0.65);
      g1.addColorStop(0, 'rgba(255, 255, 255,' + (0.44 * breathe).toFixed(3) + ')');
      g1.addColorStop(0.24, 'rgba(212, 212, 218,' + (0.22 * breathe).toFixed(3) + ')');
      g1.addColorStop(0.52, 'rgba(110, 110, 116,' + (0.09 * breathe).toFixed(3) + ')');
      g1.addColorStop(1, 'rgba(2, 2, 3, 0)');
      orbCtx.fillStyle = g1;
      orbCtx.fillRect(0, 0, w, h);

      const gH = orbCtx.createLinearGradient(0, h * 0.88, w * 0.75, h);
      gH.addColorStop(0, 'rgba(255, 255, 255, 0.18)');
      gH.addColorStop(0.45, 'rgba(180, 180, 186, 0.07)');
      gH.addColorStop(1, 'rgba(2, 2, 3, 0)');
      orbCtx.fillStyle = gH;
      orbCtx.fillRect(0, h * 0.88, w, h * 0.12);

      for (const st of stars) {
        orbCtx.fillStyle = 'rgba(255, 255, 255,' + st.a.toFixed(2) + ')';
        orbCtx.fillRect(st.x * w, st.y * h, st.r, st.r);
      }

      const p0 = { x: w * 0.26, y: h * 0.66 };
      const p1 = { x: w * 0.44, y: h * 0.28 };
      const p2 = { x: w * 0.88, y: h * 0.02 };

      const plume = orbCtx.createRadialGradient(p0.x, p0.y, 4, p0.x + 28, p0.y - 24, 150);
      plume.addColorStop(0, 'rgba(255, 255, 255, 0.36)');
      plume.addColorStop(0.35, 'rgba(200, 200, 206, 0.14)');
      plume.addColorStop(1, 'rgba(2, 2, 3, 0)');
      orbCtx.fillStyle = plume;
      orbCtx.beginPath();
      orbCtx.arc(p0.x + 24, p0.y - 20, 150, 0, Math.PI * 2);
      orbCtx.fill();

      orbCtx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
      orbCtx.lineWidth = 1;
      orbCtx.beginPath();
      orbCtx.moveTo(p0.x, p0.y);
      orbCtx.quadraticCurveTo(p1.x, p1.y, p2.x, p2.y);
      orbCtx.stroke();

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

      const tip = quadPt(p0, p1, p2, progressU);
      const tipGlow = orbCtx.createRadialGradient(tip.x, tip.y, 1, tip.x, tip.y, 18 * breathe);
      tipGlow.addColorStop(0, 'rgba(255, 255, 255, 0.95)');
      tipGlow.addColorStop(0.4, 'rgba(210, 210, 216, 0.40)');
      tipGlow.addColorStop(1, 'rgba(2, 2, 3, 0)');
      orbCtx.fillStyle = tipGlow;
      orbCtx.beginPath();
      orbCtx.arc(tip.x, tip.y, 18 * breathe, 0, Math.PI * 2);
      orbCtx.fill();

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

  async function selectBestOfKCandidateUi(cardId, candidateId, annotation, btnEl) {
    if (btnEl) btnEl.classList.add('is-loading');
    try {
      const res = await fetch('/api/inbox/select-candidate', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ cardId, candidateId, annotation }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        showToast('✕ ' + (json.error || 'Selection failed'));
        return;
      }
      delete state.inboxDrafts[cardId];
      showToast('✓ ' + t('已选定胜出候选并更新品味记忆: ', 'Selected winner & recorded taste: ') + candidateId);
      await Promise.all([fetchInbox(), fetchMemory()]);
    } catch (err) {
      console.error('select candidate failed', err);
      showToast(t('✕ Best-of-K 选型失败', '✕ Failed to select candidate'));
    } finally {
      if (btnEl) btnEl.classList.remove('is-loading');
    }
  }

  async function fetchDials() {
    try {
      const q = new URLSearchParams(state.gateContext).toString();
      const res = await fetch('/api/dials?' + q, { cache: 'no-store' });
      if (!res.ok) return;
      const json = await res.json();
      if (json.ok && json.dials) {
        state.dials = json.dials;
        state.dialsPath = json.path || '.rsi/dials.json';
        state.dialsPersisted = Boolean(json.persisted);
        state.effectiveGatePreview = json.effectiveGatePreview || null;
        if (state.view === 'dials') renderCenter();
      }
    } catch {}
  }

  async function saveDialsUi(patch, btnEl) {
    if (btnEl) btnEl.classList.add('is-loading');
    try {
      const res = await fetch('/api/dials', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...patch, gateContext: state.gateContext }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        showToast('✕ ' + (json.error || 'Failed to save dials'));
        return;
      }
      state.dials = json.dials;
      state.dialsPath = json.path || '.rsi/dials.json';
      state.dialsPersisted = true;
      state.effectiveGatePreview = json.effectiveGatePreview || null;
      showToast('✓ ' + t('已保存 .rsi/dials.json', 'Saved .rsi/dials.json'));
      if (state.view === 'dials') renderCenter();
    } catch {
      showToast(t('✕ 保存 Dials 失败', '✕ Failed to save dials'));
    } finally {
      if (btnEl) btnEl.classList.remove('is-loading');
    }
  }

  async function runIntakeUi(applyMode, btnEl) {
    if (btnEl) btnEl.classList.add('is-loading');
    try {
      const protoPaths = state.intakeDraft.prototypePathsText
        .split(/[\n,]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const payload = {
        prompt: state.intakeDraft.prompt,
        specPath: state.intakeDraft.specPath || undefined,
        specText: state.intakeDraft.specText || undefined,
        prototypePaths: protoPaths.length > 0 ? protoPaths : undefined,
        referenceRepo: state.intakeDraft.referenceRepo || undefined,
        tasteAnchor: state.intakeDraft.tasteAnchor || undefined,
      };
      const endpoint = applyMode ? '/api/intake/apply' : '/api/intake/preview';
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        showToast('✕ ' + (json.error || 'Intake compile failed'));
        return;
      }
      state.intakeResult = json;
      showToast(
        applyMode
          ? '✓ ' + t('已生成 .rsi/intent.json 与 backlog.json', 'Wrote .rsi/intent.json & backlog.json')
          : '✓ ' + t('已完成 Intake 预编译', 'Compiled Intake preview'),
      );
      if (state.view === 'intake') renderCenter();
    } catch {
      showToast(t('✕ Intake 编译请求失败', '✕ Intake request failed'));
    } finally {
      if (btnEl) btnEl.classList.remove('is-loading');
    }
  }

  async function fetchAttribution() {
    try {
      const res = await fetch('/api/attribution', { cache: 'no-store' });
      if (!res.ok) return;
      const json = await res.json();
      if (json.ok) {
        state.attribution = json;
        if (state.view === 'attr') renderCenter();
      }
    } catch {}
  }

  async function fetchMemory() {
    try {
      const res = await fetch('/api/memory/patches', { cache: 'no-store' });
      if (!res.ok) return;
      const json = await res.json();
      if (json.ok) {
        state.memory = {
          dbPath: json.dbPath || '',
          exists: Boolean(json.exists),
          patches: Array.isArray(json.patches) ? json.patches : [],
          tastePreferences: Array.isArray(json.tastePreferences) ? json.tastePreferences : [],
          stats: json.stats || null,
        };
        if (state.view === 'attr') renderCenter();
      }
    } catch {}
  }

  async function patchMemoryAction(id, action, force, reason, btnEl) {
    if (btnEl) btnEl.classList.add('is-loading');
    try {
      const res = await fetch('/api/memory/patches/action', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id, action, force, reason }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        showToast('✕ ' + (json.error || 'Patch action failed'));
        return;
      }
      showToast('✓ Patch ' + action + ' · ' + id);
      await fetchMemory();
    } catch {
      showToast(t('✕ Patch 操作失败', '✕ Patch action failed'));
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
      if (nextView === 'dials') void fetchDials();
      if (nextView === 'attr') {
        void fetchAttribution();
        void fetchMemory();
      }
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
    if (state.view === 'dials') void fetchDials();
    if (state.view === 'attr') {
      void fetchAttribution();
      void fetchMemory();
    }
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

  // ── Desktop Keyboard Shortcuts (1-7, /, ↑/↓, R, Esc) ──────────────────
  document.addEventListener('keydown', (ev) => {
    const tag = document.activeElement?.tagName;
    const inInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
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
    else if (ev.key === '5') switchView('dials');
    else if (ev.key === '6') switchView('intake');
    else if (ev.key === '7') switchView('attr');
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
    document.getElementById('brand-name').textContent = 'riff';
    document.getElementById('brand-sub').textContent = (snap.repoRoot.split('/').pop() || 'repo') + ' · ' + (snap.branch || 'HEAD');
    document.getElementById('tab-ops').textContent = t('01 控台', '01 OPS');
    document.getElementById('tab-cost').textContent = t('02 成本', '02 COST');
    document.getElementById('tab-retro').textContent = t('03 复盘', '03 RETRO');
    const inboxLbl = document.getElementById('tab-inbox-label');
    if (inboxLbl) inboxLbl.textContent = t('04 收件箱', '04 INBOX');
    const dialsTab = document.getElementById('tab-dials');
    if (dialsTab) dialsTab.textContent = t('05 旋钮', '05 DIALS');
    const intakeTab = document.getElementById('tab-intake');
    if (intakeTab) intakeTab.textContent = t('06 入口', '06 INTAKE');
    const attrTab = document.getElementById('tab-attr');
    if (attrTab) attrTab.textContent = t('07 归因与记忆', '07 ATTR & MEM');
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
    document.getElementById('hotkey-hint').textContent = t('1-7 视图 · / 搜索 · ↑↓ 会话 · R 刷新', '1-7 Views · / Search · ↑↓ Fleet · R Refresh');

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

  function renderDialsView(body, heading, prevScroll) {
    heading.textContent = t('05 全局 6 维执行旋钮', '05 EXECUTION DIALS CONTROL');
    const d = state.dials || {
      schema: 'rsi-dials/v1',
      autonomy: 1,
      exploration: 0.3,
      branching_k: 1,
      rigor: 'standard',
      taste_anchor: 'guided',
      budget: { max_tasks: 5, max_wall_min: 60, max_tokens: 120000, max_consecutive_failures: 2 },
      updated_at: '',
    };
    const gate = state.effectiveGatePreview;
    const viewKey = JSON.stringify([lang(), d, state.dialsPersisted, state.gateContext, gate]);
    if (body.dataset.viewKey === 'dials|' + viewKey) return;
    body.dataset.viewKey = 'dials|' + viewKey;
    body.dataset.opsKey = '';

    const autonomyLabels = [
      t('0 顾问', '0 Advisor'),
      t('1 步步审批', '1 Step Approval'),
      t('2 有界自治', '2 Bounded Auto'),
      t('3 托管', '3 E2E Managed'),
    ];
    const rigors = ['prototype', 'standard', 'production'];
    const anchors = ['free', 'guided', 'pixel_locked'];

    body.innerHTML =
      '<div class="card">' +
      '<div class="kv-row"><strong>' + esc(t('全局 6 维旋钮 · ExecutionDials', 'Global 6-Axis ExecutionDials')) + '</strong>' +
      '<div style="display:flex;gap:6px;align-items:center">' +
      '<span class="badge ' + (state.dialsPersisted ? 'badge-green' : 'badge-warm') + ' mono">' + (state.dialsPersisted ? 'PERSISTED' : 'DEFAULT') + '</span>' +
      '<button class="btn" id="btn-dials-refresh" type="button">' + esc(t('↻ 读取', '↻ Reload')) + '</button>' +
      '<button class="btn btn-primary" id="btn-dials-save" type="button">' + esc(t('写入 .rsi/dials.json', 'Save Dials')) + '</button>' +
      '</div></div>' +
      '<div class="mono" style="font-size:10.5px;color:var(--label-3);margin-top:4px">' + esc(state.dialsPath) + (d.updated_at ? ' · ' + esc(d.updated_at) : '') + '</div>' +
      '</div>' +

      '<div class="dials-grid">' +
      '<div class="dial-card">' +
      '<div class="kv-row"><strong>1. Autonomy</strong><span class="badge badge-warm mono" id="dial-autonomy-val">' + esc(autonomyLabels[d.autonomy] || String(d.autonomy)) + '</span></div>' +
      '<input class="dial-range" id="dial-autonomy" type="range" min="0" max="3" step="1" value="' + d.autonomy + '">' +
      '<div class="dial-pills">' +
      [0, 1, 2, 3].map((lvl) => '<button type="button" class="dial-pill" data-dial-autonomy="' + lvl + '" aria-pressed="' + (d.autonomy === lvl) + '">' + esc(autonomyLabels[lvl]) + '</button>').join('') +
      '</div></div>' +

      '<div class="dial-card">' +
      '<div class="kv-row"><strong>2. Exploration</strong><span class="badge badge-warm mono" id="dial-exploration-val">' + Number(d.exploration).toFixed(2) + '</span></div>' +
      '<input class="dial-range" id="dial-exploration" type="range" min="0" max="1" step="0.05" value="' + d.exploration + '">' +
      '<div class="kv-row"><span class="kv-label mono">0.00 Conservative</span><span class="kv-label mono">1.00 Exploratory</span></div>' +
      '</div>' +

      '<div class="dial-card">' +
      '<div class="kv-row"><strong>3. Branching K (Best-of-K)</strong><span class="badge badge-warm mono" id="dial-branching-val">K=' + d.branching_k + '</span></div>' +
      '<input class="dial-range" id="dial-branching-k" type="range" min="1" max="4" step="1" value="' + d.branching_k + '">' +
      '<div class="dial-pills">' +
      [1, 2, 3, 4].map((k) => '<button type="button" class="dial-pill" data-dial-k="' + k + '" aria-pressed="' + (d.branching_k === k) + '">K=' + k + '</button>').join('') +
      '</div></div>' +

      '<div class="dial-card">' +
      '<div class="kv-row"><strong>4. Rigor &amp; 5. Taste Anchor</strong></div>' +
      '<div class="dial-pills">' +
      rigors.map((r) => '<button type="button" class="dial-pill" data-dial-rigor="' + r + '" aria-pressed="' + (d.rigor === r) + '">' + esc(r) + '</button>').join('') +
      '</div>' +
      '<div class="dial-pills" style="margin-top:4px">' +
      anchors.map((a) => '<button type="button" class="dial-pill" data-dial-anchor="' + a + '" aria-pressed="' + (d.taste_anchor === a) + '">' + esc(a) + '</button>').join('') +
      '</div></div>' +
      '</div>' +

      '<div class="card">' +
      '<div class="kv-row"><strong>6. Budget Guardrails</strong><span class="mono" style="color:var(--label-3)">BoundedGrant Defaults</span></div>' +
      '<div class="dial-budget-grid" style="margin-top:8px">' +
      '<div class="dial-field"><label class="kv-label mono">max_tasks</label><input class="dial-input" id="dial-max-tasks" type="number" min="1" step="1" value="' + d.budget.max_tasks + '"></div>' +
      '<div class="dial-field"><label class="kv-label mono">max_wall_min</label><input class="dial-input" id="dial-max-wall" type="number" min="1" step="1" value="' + d.budget.max_wall_min + '"></div>' +
      '<div class="dial-field"><label class="kv-label mono">max_tokens</label><input class="dial-input" id="dial-max-tokens" type="number" min="4096" step="1000" value="' + d.budget.max_tokens + '"></div>' +
      '<div class="dial-field"><label class="kv-label mono">max_consec_failures</label><input class="dial-input" id="dial-max-fail" type="number" min="1" step="1" value="' + d.budget.max_consecutive_failures + '"></div>' +
      '</div></div>' +

      '<div class="card">' +
      '<div class="kv-row"><strong>EffectiveGate = min(UserDials.autonomy, HardRedlines)</strong>' +
      '<span class="badge ' + (gate?.clamped ? 'badge-orange' : 'badge-green') + ' mono">' +
      (gate ? 'effective=' + gate.effective_autonomy + ' / cap=' + gate.hard_redline_cap + (gate.clamped ? ' (CLAMPED)' : '') : 'loading') +
      '</span></div>' +
      '<div class="dial-budget-grid" style="margin-top:8px">' +
      '<div class="dial-field"><label class="kv-label mono">changeKind</label><select class="intake-select" id="gate-change-kind">' +
      ['fix', 'feature', 'refactor', 'schema_api', 'security_auth', 'perf', 'deps_ci', 'docs_test', 'hotfix'].map((v) => '<option value="' + v + '"' + (state.gateContext.changeKind === v ? ' selected' : '') + '>' + v + '</option>').join('') +
      '</select></div>' +
      '<div class="dial-field"><label class="kv-label mono">blastRadius</label><select class="intake-select" id="gate-blast">' +
      ['single_module', 'cross_module', 'public_api', 'control_plane_infra'].map((v) => '<option value="' + v + '"' + (state.gateContext.blastRadius === v ? ' selected' : '') + '>' + v + '</option>').join('') +
      '</select></div>' +
      '<div class="dial-field"><label class="kv-label mono">reversibility</label><select class="intake-select" id="gate-rev">' +
      ['git_revert_only', 'config_toggle', 'stateful_migration', 'irreversible'].map((v) => '<option value="' + v + '"' + (state.gateContext.reversibility === v ? ' selected' : '') + '>' + v + '</option>').join('') +
      '</select></div>' +
      '<div class="dial-field"><label class="kv-label mono">environmentRole</label><select class="intake-select" id="gate-env">' +
      ['local', 'dev_canary', 'staging', 'prod'].map((v) => '<option value="' + v + '"' + (state.gateContext.environmentRole === v ? ' selected' : '') + '>' + v + '</option>').join('') +
      '</select></div>' +
      '</div>' +
      (gate ? '<div class="gate-preview-box" style="margin-top:9px"><div class="kv-row"><span class="mono">reason: ' + esc(gate.reason) + '</span><span class="mono">redlines: ' + esc((gate.redlines || []).join(', ') || 'none') + '</span></div></div>' : '') +
      '</div>';

    body.scrollTop = prevScroll;

    const collectPatch = () => ({
      autonomy: Number(document.getElementById('dial-autonomy')?.value ?? d.autonomy),
      exploration: Number(document.getElementById('dial-exploration')?.value ?? d.exploration),
      branching_k: Number(document.getElementById('dial-branching-k')?.value ?? d.branching_k),
      rigor: d.rigor,
      taste_anchor: d.taste_anchor,
      budget: {
        max_tasks: Number(document.getElementById('dial-max-tasks')?.value ?? d.budget.max_tasks),
        max_wall_min: Number(document.getElementById('dial-max-wall')?.value ?? d.budget.max_wall_min),
        max_tokens: Number(document.getElementById('dial-max-tokens')?.value ?? d.budget.max_tokens),
        max_consecutive_failures: Number(document.getElementById('dial-max-fail')?.value ?? d.budget.max_consecutive_failures),
      },
    });

    document.getElementById('btn-dials-refresh')?.addEventListener('click', () => void fetchDials());
    document.getElementById('btn-dials-save')?.addEventListener('click', (ev) => void saveDialsUi(collectPatch(), ev.currentTarget));
    document.getElementById('dial-autonomy')?.addEventListener('change', (ev) => void saveDialsUi({ ...collectPatch(), autonomy: Number(ev.target.value) }));
    document.getElementById('dial-exploration')?.addEventListener('input', (ev) => {
      const lbl = document.getElementById('dial-exploration-val');
      if (lbl) lbl.textContent = Number(ev.target.value).toFixed(2);
    });
    document.getElementById('dial-exploration')?.addEventListener('change', (ev) => void saveDialsUi({ ...collectPatch(), exploration: Number(ev.target.value) }));
    document.getElementById('dial-branching-k')?.addEventListener('change', (ev) => void saveDialsUi({ ...collectPatch(), branching_k: Number(ev.target.value) }));

    body.querySelectorAll('[data-dial-autonomy]').forEach((btn) => {
      btn.addEventListener('click', () => void saveDialsUi({ ...collectPatch(), autonomy: Number(btn.dataset.dialAutonomy) }, btn));
    });
    body.querySelectorAll('[data-dial-k]').forEach((btn) => {
      btn.addEventListener('click', () => void saveDialsUi({ ...collectPatch(), branching_k: Number(btn.dataset.dialK) }, btn));
    });
    body.querySelectorAll('[data-dial-rigor]').forEach((btn) => {
      btn.addEventListener('click', () => void saveDialsUi({ ...collectPatch(), rigor: btn.dataset.dialRigor }, btn));
    });
    body.querySelectorAll('[data-dial-anchor]').forEach((btn) => {
      btn.addEventListener('click', () => void saveDialsUi({ ...collectPatch(), taste_anchor: btn.dataset.dialAnchor }, btn));
    });

    const onCtxChange = () => {
      state.gateContext = {
        changeKind: document.getElementById('gate-change-kind')?.value || 'fix',
        blastRadius: document.getElementById('gate-blast')?.value || 'single_module',
        reversibility: document.getElementById('gate-rev')?.value || 'git_revert_only',
        environmentRole: document.getElementById('gate-env')?.value || 'local',
      };
      void fetchDials();
    };
    ['gate-change-kind', 'gate-blast', 'gate-rev', 'gate-env'].forEach((id) => {
      document.getElementById(id)?.addEventListener('change', onCtxChange);
    });
  }

  function renderIntakeView(body, heading, prevScroll) {
    heading.textContent = t('06 多模态需求入口编译', '06 MULTIMODAL INTAKE COMPILER');
    const res = state.intakeResult;
    const viewKey = JSON.stringify([lang(), res?.intent?.intent_id, res?.intent?.created_at, res?.written]);
    if (body.dataset.viewKey === 'intake|' + viewKey) return;
    body.dataset.viewKey = 'intake|' + viewKey;
    body.dataset.opsKey = '';

    const intent = res?.intent;
    const backlog = res?.backlog;
    const ambPct = intent ? Math.round(intent.ambiguity_score * 100) : 0;

    body.innerHTML =
      '<div class="card">' +
      '<div class="kv-row"><strong>' + esc(t('异构输入编译 -> IntentIR & Backlog', 'Compile Prompt / Spec / Prototype / Reference -> IntentIR')) + '</strong>' +
      '<div style="display:flex;gap:6px">' +
      '<button class="btn" id="btn-intake-preview" type="button">' + esc(t('预览编译 Preview', 'Preview Compile')) + '</button>' +
      '<button class="btn btn-primary" id="btn-intake-apply" type="button">' + esc(t('写入 .rsi/intent.json', 'Apply & Write')) + '</button>' +
      '</div></div>' +
      '<div style="margin-top:9px"><label class="kv-label mono">' + esc(t('一句话需求 / Prompt', 'Prompt / Goal')) + '</label>' +
      '<textarea class="intake-textarea" id="intake-prompt" placeholder="' + esc(t('例如：在 runtime/watch-web.mts 新增 Dials 面板并补齐单元测试', 'e.g., Add Dials panel in runtime/watch-web.mts with unit tests')) + '">' + esc(state.intakeDraft.prompt) + '</textarea></div>' +
      '<div class="intake-form-grid" style="margin-top:8px">' +
      '<div class="dial-field"><label class="kv-label mono">Spec Path</label><input class="intake-input" id="intake-spec-path" placeholder="docs/spec.md" value="' + esc(state.intakeDraft.specPath) + '"></div>' +
      '<div class="dial-field"><label class="kv-label mono">Reference Repo (path / URL / owner/repo)</label><input class="intake-input" id="intake-ref-repo" placeholder="../ref-repo or org/repo" value="' + esc(state.intakeDraft.referenceRepo) + '"></div>' +
      '<div class="dial-field"><label class="kv-label mono">Prototype Paths (.html/.svg/.png, comma/line)</label><input class="intake-input" id="intake-proto-paths" placeholder="mockups/tower.html, mockups/flow.png" value="' + esc(state.intakeDraft.prototypePathsText) + '"></div>' +
      '<div class="dial-field"><label class="kv-label mono">Taste Anchor Override</label><select class="intake-select" id="intake-anchor">' +
      '<option value="">(use .rsi/dials.json)</option>' +
      ['free', 'guided', 'pixel_locked'].map((m) => '<option value="' + m + '"' + (state.intakeDraft.tasteAnchor === m ? ' selected' : '') + '>' + m + '</option>').join('') +
      '</select></div></div>' +
      '<div style="margin-top:8px"><label class="kv-label mono">Inline Spec Markdown (optional)</label>' +
      '<textarea class="intake-textarea" id="intake-spec-text" style="min-height:56px" placeholder="# Title\n- Requirement 1...">' + esc(state.intakeDraft.specText) + '</textarea></div>' +
      '</div>' +

      (intent
        ? '<div class="card">' +
          '<div class="kv-row"><strong>' + esc(intent.title) + '</strong>' +
          '<div style="display:flex;gap:6px"><span class="badge ' + (res.written ? 'badge-green' : 'badge-warm') + ' mono">' + (res.written ? 'WRITTEN' : 'PREVIEW') + '</span>' +
          '<span class="badge ' + (intent.ambiguity_score >= 0.7 ? 'badge-red' : intent.ambiguity_score >= 0.4 ? 'badge-orange' : 'badge-green') + ' mono">ambiguity ' + intent.ambiguity_score.toFixed(2) + '</span></div></div>' +
          '<div class="raster-track" style="margin-top:8px"><div class="raster-fill ' + (intent.ambiguity_score >= 0.7 ? 'red' : intent.ambiguity_score >= 0.4 ? 'orange' : 'green') + '" style="width:' + ambPct + '%"></div></div>' +
          (intent.ambiguity_reasons?.length ? '<div class="mono" style="font-size:10.5px;color:var(--orange);margin-top:5px">reasons: ' + esc(intent.ambiguity_reasons.join(', ')) + '</div>' : '') +
          '<div style="margin-top:10px"><div class="kv-label mono">MACHINE ASSERTIONS (' + intent.machine_assertions.length + ')</div>' +
          '<div class="assertion-list">' +
          intent.machine_assertions.map((a) => '<div class="assertion-item"><div class="kv-row"><span class="badge badge-warm mono">' + esc(a.kind) + '</span><span class="mono" style="color:var(--label-3)">' + (a.required ? 'REQUIRED' : 'OPTIONAL') + '</span></div><div style="margin-top:4px">' + esc(a.description) + '</div>' + (a.command ? '<div class="mono" style="font-size:10.5px;color:var(--champagne);margin-top:2px">$ ' + esc(a.command) + '</div>' : '') + '</div>').join('') +
          '</div></div>' +
          '<div style="margin-top:10px"><div class="kv-label mono">TASTE ANCHORS &amp; ANTI-EXAMPLES (' + esc(intent.taste_anchor_mode) + ')</div>' +
          '<div style="display:flex;flex-wrap:wrap;gap:5px;margin-top:5px">' +
          intent.taste_anchors.map((x) => '<span class="badge badge-green mono">+ ' + esc(x) + '</span>').join('') +
          intent.taste_anti_examples.map((x) => '<span class="badge badge-red mono">- ' + esc(x) + '</span>').join('') +
          '</div></div>' +
          '<div style="margin-top:10px"><div class="kv-label mono">DERIVED BACKLOG TASKS (' + (backlog?.tasks?.length || 0) + ')</div>' +
          '<table class="table-lite" style="margin-top:6px"><thead><tr><th>Task</th><th>Goal</th><th>Owns</th><th>Effort</th></tr></thead><tbody>' +
          (backlog?.tasks || []).map((tk) => '<tr><td class="mono">' + esc(tk.taskId) + '</td><td>' + esc(tk.goal) + '</td><td class="mono" style="color:var(--champagne)">' + esc((tk.owns || []).join(', ') || '*') + '</td><td class="mono">' + esc(tk.effort + '/' + tk.topology) + '</td></tr>').join('') +
          '</tbody></table></div></div>'
        : '<div class="card"><div style="color:var(--label-2)">' + esc(t('填写上方任一输入后点击「预览编译」查看派生断言、品味锚点与初始 Backlog。', 'Provide any input above and click "Preview Compile" to inspect assertions, taste anchors, and initial backlog.')) + '</div></div>');

    body.scrollTop = prevScroll;

    const bindInput = (id, key) => {
      document.getElementById(id)?.addEventListener('input', (ev) => {
        state.intakeDraft[key] = ev.target.value;
      });
    };
    bindInput('intake-prompt', 'prompt');
    bindInput('intake-spec-path', 'specPath');
    bindInput('intake-spec-text', 'specText');
    bindInput('intake-proto-paths', 'prototypePathsText');
    bindInput('intake-ref-repo', 'referenceRepo');
    document.getElementById('intake-anchor')?.addEventListener('change', (ev) => {
      state.intakeDraft.tasteAnchor = ev.target.value;
    });
    document.getElementById('btn-intake-preview')?.addEventListener('click', (ev) => void runIntakeUi(false, ev.currentTarget));
    document.getElementById('btn-intake-apply')?.addEventListener('click', (ev) => void runIntakeUi(true, ev.currentTarget));
  }

  function renderAttrAndMemoryView(body, heading, prevScroll) {
    heading.textContent = t('07 工程归因与双层记忆', '07 PIPELINE ATTRIBUTION & MEMORY');
    const attr = state.attribution;
    const mem = state.memory;
    const viewKey = JSON.stringify([lang(), attr, mem]);
    if (body.dataset.viewKey === 'attr|' + viewKey) return;
    body.dataset.viewKey = 'attr|' + viewKey;
    body.dataset.opsKey = '';

    const exp = attr?.overallExperience || { totalRuns: 0, cleanPasses: 0, regressions: 0, harnessPipelineFaults: 0, infraFrictionRuns: 0, firstPassRate: 1, scopeCleanRate: 1, totalFrictionEvents: 0 };
    const cap = attr?.capability || { averageTrust: 1, minTrust: 1, evaluatedRuns: 0, cleanPassRate: 1, introducedFailures: 0, soakRegressions: 0, escapes: 0, circuitBreakerCount: 0 };
    const series = attr?.series || [];

    let chartSvg = '<div style="color:var(--label-3);font-size:11.5px">' + esc(t('暂无归因序列样本。运行 delivery record 后自动生成能力分 vs 链路故障趋势。', 'No attribution outcome series yet.')) + '</div>';
    if (series.length > 0) {
      const w = 520;
      const h = 110;
      const pad = 10;
      const n = series.length;
      const xOf = (i) => n === 1 ? w / 2 : pad + (i / (n - 1)) * (w - pad * 2);
      const yRate = (r) => h - pad - Math.max(0, Math.min(1, r)) * (h - pad * 2);
      const capPts = series.map((pt, i) => xOf(i).toFixed(1) + ',' + yRate(pt.capabilityTrust).toFixed(1)).join(' ');
      const expPts = series.map((pt, i) => xOf(i).toFixed(1) + ',' + yRate(pt.experienceSuccessRate).toFixed(1)).join(' ');
      const maxFaults = Math.max(1, ...series.map((pt) => pt.harnessFaultsCumulative || 0));
      const faultBars = series.map((pt, i) => {
        const fh = ((pt.harnessFaultsCumulative || 0) / maxFaults) * (h - pad * 2) * 0.45;
        return '<rect x="' + (xOf(i) - 3).toFixed(1) + '" y="' + (h - pad - fh).toFixed(1) + '" width="6" height="' + fh.toFixed(1) + '" fill="rgba(255,159,10,0.45)" rx="1"/>';
      }).join('');
      chartSvg =
        '<svg class="attr-svg" viewBox="0 0 ' + w + ' ' + h + '" preserveAspectRatio="none">' +
        '<line x1="' + pad + '" y1="' + (h - pad) + '" x2="' + (w - pad) + '" y2="' + (h - pad) + '" stroke="rgba(255,255,255,0.12)" stroke-width="1"/>' +
        faultBars +
        '<polyline fill="none" stroke="#FFFFFF" stroke-width="1.8" stroke-dasharray="3 3" points="' + expPts + '"/>' +
        '<polyline fill="none" stroke="#30D158" stroke-width="2.2" points="' + capPts + '"/>' +
        '</svg>' +
        '<div style="display:flex;gap:12px;font-size:10.5px;color:var(--label-2);margin-top:4px">' +
        '<span><span style="color:#30D158">━</span> ' + esc(t('能力信任分 Capability Trust', 'Capability Trust')) + '</span>' +
        '<span><span style="color:#FFFFFF">┅</span> ' + esc(t('全量体验成功率 Experience Rate', 'Experience Rate')) + '</span>' +
        '<span><span style="color:var(--orange)">■</span> ' + esc(t('工程链路故障累计 Harness Faults', 'Harness Faults')) + '</span>' +
        '</div>';
    }

    const patchBadge = (st) => st === 'mounted' ? 'badge-green' : st === 'rolled_back' ? 'badge-red' : st === 'disabled' ? 'badge-orange' : 'badge-warm';

    body.innerHTML =
      '<div class="card">' +
      '<div class="kv-row"><strong>' + esc(t('工程链路故障 vs 能力分解耦视图', 'Harness Pipeline Faults vs Capability Score')) + '</strong>' +
      '<div style="display:flex;gap:6px"><span class="badge ' + (attr?.exists ? 'badge-green' : '') + ' mono">' + (attr?.exists ? exp.totalRuns + ' RUNS' : 'EMPTY') + '</span>' +
      '<button class="btn" id="btn-attr-refresh" type="button">↻</button></div></div>' +
      '<div class="attr-kpi-grid">' +
      '<div class="kpi-tile"><div class="k-lbl">' + esc(t('能力信任均值', 'Cap Trust Avg')) + '</div><div class="k-val mono" style="color:var(--green)">' + Number(cap.averageTrust).toFixed(2) + '</div></div>' +
      '<div class="kpi-tile"><div class="k-lbl">' + esc(t('代码引入失败', 'Code Regressions')) + '</div><div class="k-val mono" style="color:' + (cap.introducedFailures > 0 ? 'var(--red)' : 'var(--incandescent)') + '">' + cap.introducedFailures + '</div></div>' +
      '<div class="kpi-tile"><div class="k-lbl">' + esc(t('工程链路故障', 'Harness Faults')) + '</div><div class="k-val mono" style="color:' + (exp.harnessPipelineFaults > 0 ? 'var(--orange)' : 'var(--champagne)') + '">' + exp.harnessPipelineFaults + '</div></div>' +
      '<div class="kpi-tile"><div class="k-lbl">' + esc(t('全量首次通过率', 'First-Pass Rate')) + '</div><div class="k-val mono">' + Math.round((exp.firstPassRate || 0) * 100) + '%</div></div>' +
      '</div>' +
      '<div class="attr-chart-wrap">' + chartSvg + '</div>' +
      ((attr?.buckets?.length || 0) > 0
        ? '<table class="table-lite" style="margin-top:9px"><thead><tr><th>Bucket</th><th>Tier</th><th>Trust</th><th>Faults</th><th>Regress</th></tr></thead><tbody>' +
          attr.buckets.map((b) => '<tr><td class="mono">' + esc(b.bucketKey) + '</td><td class="mono">' + esc(b.autonomyTier) + '</td><td class="mono" style="color:var(--green)">' + Number(b.codeQualityTrust).toFixed(2) + '</td><td class="mono" style="color:var(--orange)">' + b.harnessPipelineFaults + '</td><td class="mono">' + b.introducedFailures + '</td></tr>').join('') +
          '</tbody></table>'
        : '') +
      '</div>' +

      '<div class="card">' +
      '<div class="kv-row"><strong>' + esc(t('程序性记忆 Skill Patches (热挂载 / 撤回)', 'Procedural Memory · Skill Patches')) + '</strong>' +
      '<span class="badge badge-warm mono">' + mem.patches.length + ' PATCHES</span></div>' +
      (mem.patches.length > 0
        ? '<div class="patch-list">' +
          mem.patches.map((p) =>
            '<div class="patch-card">' +
            '<div class="kv-row"><div><strong style="font-size:12px">' + esc(p.title) + '</strong> <span class="mono" style="font-size:10.5px;color:var(--label-3)">' + esc(p.id) + '</span></div>' +
            '<span class="badge ' + patchBadge(p.status) + ' mono">' + esc(p.status) + '</span></div>' +
            '<div class="bok-meta-row mono">' +
            '<span>gap=' + Number(p.scoreGap).toFixed(2) + '</span>' +
            '<span>ab=' + (p.abVerified ? 'verified (+' + Number(p.abDelta).toFixed(2) + ')' : 'unverified') + '</span>' +
            (p.rollbackReason ? '<span style="color:var(--red)">reason=' + esc(p.rollbackReason) + '</span>' : '') +
            '</div>' +
            '<pre class="bok-diff-pre">' + esc(p.patchText) + '</pre>' +
            '<div style="display:flex;gap:6px;flex-wrap:wrap">' +
            (p.status !== 'mounted'
              ? '<button class="btn btn-approve" data-patch-act="mount" data-patch-id="' + esc(p.id) + '" data-patch-force="' + (!p.abVerified ? '1' : '0') + '" type="button">' + esc(!p.abVerified ? t('强制挂载 Mount', 'Force Mount') : t('✓ 挂载 Mount', '✓ Mount')) + '</button>'
              : '<button class="btn" data-patch-act="unmount" data-patch-id="' + esc(p.id) + '" type="button">' + esc(t('停用 Unmount', 'Unmount')) + '</button>') +
            (p.status !== 'rolled_back'
              ? '<button class="btn btn-danger" data-patch-act="rollback" data-patch-id="' + esc(p.id) + '" type="button">' + esc(t('↺ 撤回 Rollback', '↺ Rollback')) + '</button>'
              : '') +
            '</div></div>'
          ).join('') +
          '</div>'
        : '<div style="margin-top:8px;color:var(--label-3)">' + esc(t('暂无程序性 Skill Patch。', 'No procedural skill patches recorded yet.')) + '</div>') +
      '</div>' +

      '<div class="card">' +
      '<div class="kv-row"><strong>' + esc(t('语义品味记忆 Semantic Taste Preferences', 'Semantic Taste Preferences')) + '</strong>' +
      '<span class="badge badge-warm mono">' + mem.tastePreferences.length + ' ITEMS</span></div>' +
      (mem.tastePreferences.length > 0
        ? '<div class="taste-list">' +
          mem.tastePreferences.map((tp) =>
            '<div class="taste-row">' +
            '<div class="kv-row"><span class="badge mono">' + esc(tp.domain) + '</span><span class="mono" style="color:var(--champagne)">conf=' + Number(tp.confidence).toFixed(2) + ' · hits=' + tp.evidenceCount + '</span></div>' +
            '<div style="margin-top:5px"><span style="color:var(--green)">+</span> ' + esc(tp.preferredPattern) + '</div>' +
            (tp.antiPattern ? '<div style="margin-top:2px"><span style="color:var(--red)">-</span> ' + esc(tp.antiPattern) + '</div>' : '') +
            (tp.rationale ? '<div class="mono" style="font-size:10.5px;color:var(--label-3);margin-top:3px">' + esc(tp.rationale) + '</div>' : '') +
            '</div>'
          ).join('') +
          '</div>'
        : '<div style="margin-top:8px;color:var(--label-3)">' + esc(t('暂无品味偏好记录。在 04 INBOX 选型后自动沉淀。', 'No taste preferences recorded yet.')) + '</div>') +
      '</div>';

    body.scrollTop = prevScroll;
    document.getElementById('btn-attr-refresh')?.addEventListener('click', () => {
      void fetchAttribution();
      void fetchMemory();
    });
    body.querySelectorAll('[data-patch-act]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const pid = btn.dataset.patchId;
        const act = btn.dataset.patchAct;
        const force = btn.dataset.patchForce === '1';
        void patchMemoryAction(pid, act, force, act === 'rollback' ? 'control_tower_rollback' : undefined, btn);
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
    const prevScroll = body.scrollTop;
    target.textContent = snap.sessionId.slice(0, 12);

    if (state.view === 'dials') {
      renderDialsView(body, heading, prevScroll);
      return;
    }

    if (state.view === 'intake') {
      renderIntakeView(body, heading, prevScroll);
      return;
    }

    if (state.view === 'attr') {
      renderAttrAndMemoryView(body, heading, prevScroll);
      return;
    }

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
      const parseMetricsObj = (raw) => {
        if (!raw) return null;
        try { return JSON.parse(raw); } catch { return null; }
      };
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
            const mObj = parseMetricsObj(c.metricsJson);
            const hasBok = Boolean(mObj?.bestOfK?.candidates?.length);
            return '<div class="inbox-row' + (isSel ? ' selected' : '') + '" data-inbox-id="' + esc(c.id) + '">' +
              '<div class="kv-row"><strong style="font-size:12px;color:var(--label-1);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(c.title) + '</strong>' +
              '<span class="badge ' + statusBadgeCls(c.status) + ' mono">' + esc(c.status) + '</span></div>' +
              '<div style="display:flex;gap:6px;align-items:center;margin-top:5px;flex-wrap:wrap">' +
              '<span class="badge mono">' + esc(c.kind) + '</span>' +
              (hasBok ? '<span class="badge badge-warm mono">BEST-OF-' + mObj.bestOfK.k + '</span>' : '') +
              (c.candidateSha ? '<span class="mono" style="font-size:10.5px;color:var(--champagne)">' + esc(c.candidateSha.slice(0, 10)) + '</span>' : '') +
              '<span class="mono" style="font-size:10.5px;color:var(--label-3)">' + esc((c.createdAt || '').slice(11, 19)) + '</span>' +
              '</div></div>';
          }).join('') +
          '</div>';

        const selectedMetrics = selected ? parseMetricsObj(selected.metricsJson) : null;
        const bok = selectedMetrics?.bestOfK;
        const bokHtml = bok && Array.isArray(bok.candidates) && bok.candidates.length > 0
          ? '<div style="margin-top:11px"><div class="kv-row"><span class="kv-label mono" style="font-size:10.5px">' +
            esc(t('BEST-OF-K 候选并排对比 (' + bok.survivingCount + '/' + bok.k + ' 存活)', 'BEST-OF-K SIDE-BY-SIDE COMPARISON (' + bok.survivingCount + '/' + bok.k + ' SURVIVED)')) +
            '</span>' + (bok.selectedCandidateId ? '<span class="badge badge-green mono">WINNER: ' + esc(bok.selectedCandidateId) + '</span>' : '') + '</div>' +
            '<div class="bok-grid">' +
            bok.candidates.map((cand) => {
              const isWinner = bok.selectedCandidateId === cand.candidateId;
              const isRev = cand.ratchetVerdict === 'revert' || !cand.verifyPassed;
              const selectable = !isRev && selected.status === 'pending';
              return '<div class="bok-card' + (isWinner ? ' winner' : isRev ? ' reverted' : '') + '">' +
                '<div class="kv-row"><strong class="mono">' + esc(cand.candidateId) + ' #' + cand.rank + '</strong>' +
                '<span class="badge ' + (isWinner ? 'badge-green' : isRev ? 'badge-red' : 'badge-warm') + ' mono">' + esc(cand.ratchetVerdict) + '</span></div>' +
                '<div class="bok-meta-row mono">' +
                '<span>' + esc(cand.model || cand.adapter || 'adapter') + '</span>' +
                '<span>files:' + cand.changedFiles + ' lines:' + cand.changedLines + '</span>' +
                (cand.heldOutScore !== undefined ? '<span>HO:' + Number(cand.heldOutScore).toFixed(2) + '</span>' : '') +
                '</div>' +
                '<pre class="bok-diff-pre">' + esc(cand.diffExcerpt || '(no diff excerpt)') + '</pre>' +
                (selectable
                  ? '<button class="btn btn-approve" data-bok-select="' + esc(cand.candidateId) + '" type="button">' + esc(t('✓ 选定此候选并沉淀品味', '✓ Select Winner & Save Taste')) + '</button>'
                  : isWinner
                    ? '<span class="badge badge-green mono">SELECTED WINNER</span>'
                    : '<span class="mono" style="font-size:10.5px;color:var(--label-3)">' + (isRev ? 'Reverted / Failed' : 'Decided') + '</span>') +
                '</div>';
            }).join('') +
            '</div></div>'
          : '';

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

            bokHtml +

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
        body.querySelectorAll('[data-bok-select]').forEach((btn) => {
          btn.addEventListener('click', () => {
            void selectBestOfKCandidateUi(selected.id, btn.dataset.bokSelect, annEl.value, btn);
          });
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

    // Default view: ops (Orbital Mission Control)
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
    } catch {
      document.getElementById('sse-status').textContent = 'OFFLINE';
    }
    void fetchInbox();
    void fetchDials();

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
    es.addEventListener('dials', (ev) => {
      try {
        const payload = JSON.parse(ev.data);
        if (payload && payload.dials) {
          state.dials = payload.dials;
          state.dialsPath = payload.path || state.dialsPath;
          state.dialsPersisted = Boolean(payload.persisted);
          state.effectiveGatePreview = payload.effectiveGatePreview || state.effectiveGatePreview;
          if (state.view === 'dials') renderCenter();
        }
      } catch {}
    });
    es.addEventListener('memory', (ev) => {
      try {
        const payload = JSON.parse(ev.data);
        if (payload) {
          state.memory = {
            dbPath: payload.dbPath || state.memory.dbPath,
            exists: Boolean(payload.exists ?? true),
            patches: Array.isArray(payload.patches) ? payload.patches : state.memory.patches,
            tastePreferences: Array.isArray(payload.tastePreferences) ? payload.tastePreferences : state.memory.tastePreferences,
            stats: payload.stats || state.memory.stats,
          };
          if (state.view === 'attr') renderCenter();
        }
      } catch {}
    });
    es.onerror = () => {
      document.getElementById('sse-status').textContent = 'RECONNECTING';
      document.getElementById('sse-dot').style.background = 'var(--orange)';
    };
  }

  boot();
})();`
