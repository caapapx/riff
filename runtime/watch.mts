import { createHash } from 'node:crypto'
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import {
  AiJudgeController,
  DEFAULT_DEEP_MODEL,
  DEFAULT_FAST_MODEL,
  createDshHeadlessJudge,
  createOpenAiCompatJudge,
  probeOpenAiCompatGateway,
} from './watch-ai.mts'
import {
  DEFAULT_DAILY_CACHE_DIR,
  appendDailyMetricsSample,
  loadDailyMetrics,
  summarizeDailyMetrics,
} from './watch-daily.mts'
import type { DailyTrendSummary } from './watch-daily.mts'
import { GenericHostFollower, scanHostsForRepo } from './watch-hosts.mts'
import type { HostKind, HostSessionSummary, MultiHostScanResult } from './watch-hosts.mts'
import { KimiSessionFollower, discoverKimiSession, probeRepoSnapshot, writeRetroDraft, writeSnapshotCache } from './watch-kimi.mts'
import type { ObserverEvent, PhaseId, WatchSnapshot, WindowScope } from './watch-model.mts'
import { WatchEngine } from './watch-model.mts'
import type { HitRegion, MouseAction, OverlayTarget, TuiViewMode, UiLang } from './watch-tui.mts'
import { diffFrameLines, hitTest, parseMouseInput, renderTuiFrame, renderTuiLayout } from './watch-tui.mts'
import {
  mergeMagpieSessionsIntoHostScan,
  probeMagpieSessions,
  probeMagpieSessionsAsync,
  probeMagpieTelemetry,
  probeMagpieTelemetryAsync,
} from './watch-magpie.mts'
import type { MagpieSessionRecord, MagpieTelemetrySnapshot } from './watch-magpie.mts'
import { computeWebHealthScore, startWatchWebServer } from './watch-web.mts'

const PACKAGE_ROOT = dirname(dirname(fileURLToPath(import.meta.url)))

const USAGE = [
  'Usage: rsi watch [--root REPO] [options]',
  '',
  'Options:',
  '  --root, --repo <path> Target git repo root (default: .)',
  '  --host <name>         Preferred host or brand: auto | kimi | claude | antigravity | codex (default: auto)',
  '  --scan-hosts          Scan active/recent sessions across kimi, claude, antigravity, codex',
  '  --daily-dir <path>    Override daily cohort JSONL dir (default: ~/.cache/rsi-watch)',
  '  --session <path>      Explicit Kimi session dir or wire.jsonl path',
  '  --live                Live tail mode (auto-enables AI if Magpie gateway answers)',
  '  --web                 Launch local Web Control Tower (HTTP + SSE, default 127.0.0.1:9088)',
  '  --port <n>            Port for --web mode (default: 9088)',
  '  --replay              Animated replay of full session history',
  '  --once                Render one snapshot frame and exit',
  '  --json                Output canonical WatchSnapshot + hostScan + dailyTrend JSON and exit',
  '  --digest              Output ultra-compact ObserverDigest + AI JSON for Agents',
  '  --export-retro        Write <git-common-dir>/rsi-retro-draft.md and exit',
  '  --no-persist          Skip writing snapshot cache and daily-metrics.jsonl',
  '  --view <mode>         ops | cost | retro (default: ops)',
  '  --window <scope>      task | 30m | all (default: task in --live, all otherwise)',
  '  --lang <en|zh>        UI and AI output language (default: en)',
  '  --no-mouse            Disable terminal SGR 1006 mouse click/scroll support',
  '  --speed <n>           Replay speed multiplier (default: 40 events/tick)',
  '  --cols <n>            Override terminal columns',
  '  --rows <n>            Override terminal rows',
  '  --no-anim             Disable pulsing animations',
  '  --ai                  Enable optional async AI semantic judge',
  '  --no-ai               Disable AI auto-activation in --live mode',
  '  --deep                Run deep RSI Kit retro diagnosis (uses --deep-model)',
  '  --ai-backend <kind>   api | dsh (default: api)',
  '  --ai-base <url>       OpenAI-compatible base URL (default: http://127.0.0.1:3425/v1)',
  `  --ai-model <name>     Fast judge model (default: ${DEFAULT_FAST_MODEL})`,
  `  --deep-model <name>   Deep retro model for [R]/--deep (default: ${DEFAULT_DEEP_MODEL})`,
  '  --dsh-profile <name>  dsh profile name when --ai-backend dsh',
  '  -h, --help            Show help',
].join('\n')

type SessionFollowerLike = {
  poll(includeRepo?: boolean): number | { newEvents: number }
  loadAllForReplay?: () => ObserverEvent[]
}

function pollNewEventsCount(res: number | { newEvents: number }): number {
  return typeof res === 'number' ? res : res.newEvents
}

function getKimiSessionMtimeMs(wirePath: string): number {
  try {
    return statSync(wirePath).mtimeMs
  } catch {
    return 0
  }
}

function createFollowerForHostSession(
  hs: HostSessionSummary,
  repoRoot: string,
): { engine: WatchEngine; follower: SessionFollowerLike; sessionRoot: string } {
  if (hs.host === 'kimi') {
    const kimiSess = discoverKimiSession({ root: repoRoot, session: hs.rawPath })
    if (kimiSess) {
      const eng = new WatchEngine({
        sessionId: kimiSess.sessionId,
        sessionTitle: kimiSess.title,
        host: 'kimi-code',
        repoRoot: kimiSess.cwd,
      })
      return { engine: eng, follower: new KimiSessionFollower(kimiSess, eng), sessionRoot: kimiSess.cwd }
    }
  }
  const targetRoot = hs.workspacePath ?? repoRoot
  const eng = new WatchEngine({
    sessionId: hs.sessionId,
    sessionTitle: hs.title,
    host: hs.host,
    repoRoot: targetRoot,
    model: hs.model,
  })
  return { engine: eng, follower: new GenericHostFollower(hs, eng, targetRoot), sessionRoot: targetRoot }
}

function parseWindowFlag(raw: string | undefined, fallback: WindowScope): WindowScope {
  if (raw === 'task' || raw === 'current_task') return 'current_task'
  if (raw === '30m' || raw === 'last_30m') return 'last_30m'
  if (raw === 'all') return 'all'
  return fallback
}

function parsePreferredHost(raw: string | undefined): HostKind | 'auto' {
  if (!raw) return 'auto'
  const low = raw.trim().toLowerCase()
  if (low === 'kimi' || low === 'kimi-code') return 'kimi'
  if (low === 'claude' || low === 'claude-code') return 'claude'
  if (low === 'antigravity') return 'antigravity'
  if (low === 'codex') return 'codex'
  return 'auto'
}

function readBundleSha(repoRoot: string): string {
  try {
    const lockPath = join(repoRoot, '.rsi', 'lock.json')
    if (existsSync(lockPath)) {
      const parsed = JSON.parse(readFileSync(lockPath, 'utf8')) as { bundle_sha256?: unknown }
      if (typeof parsed.bundle_sha256 === 'string' && parsed.bundle_sha256.trim()) return parsed.bundle_sha256.trim()
    }
  } catch {
    // ignore invalid lock
  }
  try {
    const manifestPath = join(PACKAGE_ROOT, 'integration', 'release-files.json')
    if (existsSync(manifestPath)) {
      const names = JSON.parse(readFileSync(manifestPath, 'utf8')) as string[]
      const sorted: Record<string, string> = {}
      for (const name of [...names].sort()) {
        const full = join(PACKAGE_ROOT, name)
        if (existsSync(full)) sorted[name] = createHash('sha256').update(readFileSync(full)).digest('hex')
      }
      return createHash('sha256').update(JSON.stringify(sorted)).digest('hex')
    }
  } catch {
    // ignore manifest fallback failure
  }
  return 'unknown'
}

function compactHostScanSummary(scan: MultiHostScanResult | null): Record<string, unknown> | null {
  if (!scan) return null
  return {
    preferredHost: scan.preferredHost,
    selectedHost: scan.selectedHost,
    selectedSession: scan.selectedSession,
    totalSessions: scan.sessions.length,
    byHostCounts: {
      kimi: scan.byHost.kimi.length,
      claude: scan.byHost.claude.length,
      antigravity: scan.byHost.antigravity.length,
      codex: scan.byHost.codex.length,
    },
    sessions: scan.sessions.slice(0, 12),
    diagnostics: scan.diagnostics,
    scannedAtIso: scan.scannedAtIso,
  }
}

function parseViewFlag(raw: string | undefined): TuiViewMode {
  if (raw === 'cost') return 'cost'
  if (raw === 'retro') return 'retro'
  return 'ops'
}

function formatRetroMarkdown(snap: WatchSnapshot): string {
  const lines: string[] = [
    `# RSI Retro Draft · ${snap.sessionId}`,
    '',
    `- Repo: \`${snap.repoRoot}\` (\`${snap.branch || 'HEAD'}\`)`,
    `- Host/Model: \`${snap.host}\` · \`${snap.model}\` · Window: \`${snap.windowScope}\``,
    `- Banner: **[${snap.actionBanner.level.toUpperCase()}]** ${snap.actionBanner.headlineZh} (${snap.actionBanner.detailZh})`,
    `- Tokens: total=${snap.tokenBreakdown.totalTokens}, uncached=${snap.tokenBreakdown.inputUncached}, cacheRead=${snap.tokenBreakdown.inputCacheRead} (${snap.tokenBreakdown.cacheHitPct}% hit), sleepWasted~=${snap.estimatedSleepWastedTokens}`,
    `- Defect Catch Funnel: weigh=${snap.defectCatch.weighPreCheck} -> unit=${snap.defectCatch.unitTest} -> l4=${snap.defectCatch.l4Browser} -> review=${snap.defectCatch.rsiReviewer} -> rescue=${snap.defectCatch.humanRescue}`,
    '',
    '## Alerts',
    ...(snap.alerts.length > 0 ? snap.alerts.map(a => `- [${a.severity}] ${a.message}`) : ['- None']),
    '',
    '## AI Assessment',
    ...(snap.ai
      ? [
          `- Model: \`${snap.ai.model}\` (${snap.ai.intentClass} / drift=${snap.ai.driftRisk})`,
          `- Diagnosis: ${snap.ai.diagnosis}`,
          ...snap.ai.kitRecommendations.map(r => `- Recommendation: ${r}`),
        ]
      : ['- No AI assessment recorded.']),
    '',
    '## Dirty Tree Groups',
    ...(snap.dirtyGroups.length > 0 ? snap.dirtyGroups.map(g => `- \`${g.area}\`: ${g.count} (${g.samples.join(', ')})`) : ['- Clean']),
    '',
  ]
  return lines.join('\n')
}

function buildAiController(
  engine: WatchEngine,
  opts: { backend: 'api' | 'dsh'; baseUrl?: string; fastModel?: string; deepModel?: string; dshProfile?: string; lang: UiLang },
): AiJudgeController {
  if (opts.backend === 'dsh') {
    const port = createDshHeadlessJudge({ profile: opts.dshProfile })
    return new AiJudgeController(port, engine, 15_000, undefined, opts.lang)
  }
  const fastModel = opts.fastModel || process.env.RSI_OBSERVER_MODEL || DEFAULT_FAST_MODEL
  const deepModel = opts.deepModel || process.env.RSI_OBSERVER_DEEP_MODEL || DEFAULT_DEEP_MODEL
  const fastPort = createOpenAiCompatJudge({ baseUrl: opts.baseUrl, model: fastModel })
  const deepPort = createOpenAiCompatJudge({ baseUrl: opts.baseUrl, model: deepModel, timeoutMs: 45_000 })
  return new AiJudgeController(fastPort, engine, 15_000, deepPort, opts.lang)
}

async function run(): Promise<void> {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: {
      root: { type: 'string' },
      repo: { type: 'string' },
      host: { type: 'string' },
      'scan-hosts': { type: 'boolean' },
      'daily-dir': { type: 'string' },
      session: { type: 'string' },
      live: { type: 'boolean' },
      web: { type: 'boolean' },
      port: { type: 'string' },
      replay: { type: 'boolean' },
      once: { type: 'boolean' },
      json: { type: 'boolean' },
      digest: { type: 'boolean' },
      'export-retro': { type: 'boolean' },
      'no-persist': { type: 'boolean' },
      view: { type: 'string' },
      window: { type: 'string' },
      lang: { type: 'string' },
      'no-mouse': { type: 'boolean' },
      speed: { type: 'string' },
      cols: { type: 'string' },
      rows: { type: 'string' },
      'no-anim': { type: 'boolean' },
      ai: { type: 'boolean' },
      'no-ai': { type: 'boolean' },
      deep: { type: 'boolean' },
      'ai-backend': { type: 'string' },
      'ai-base': { type: 'string' },
      'ai-model': { type: 'string' },
      'deep-model': { type: 'string' },
      'dsh-profile': { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  })

  if (values.help) {
    process.stdout.write(`${USAGE}\n`)
    return
  }

  let lang: UiLang = values.lang === 'zh' ? 'zh' : 'en'
  let view: TuiViewMode = parseViewFlag(values.view)
  const root = realpathSync(values.root ?? values.repo ?? '.')
  const preferredHost = parsePreferredHost(values.host)
  const dailyDir = values['daily-dir'] || process.env.RSI_WATCH_DAILY_DIR || DEFAULT_DAILY_CACHE_DIR
  const bundleSha = readBundleSha(root)
  const isSingleShot = Boolean(values.json || values.digest || values['export-retro'] || values.once || (!values.live && !values.replay && !values.web && !process.stdout.isTTY))

  let hostScan: MultiHostScanResult | null =
    !values.replay && (Boolean(values['scan-hosts']) || Boolean(values.web) || isSingleShot || preferredHost !== 'auto' || !values.session)
      ? scanHostsForRepo(root, preferredHost)
      : null
  if (hostScan && (Boolean(values.web) || (!values.session && Boolean(values['scan-hosts'])))) {
    hostScan = mergeMagpieSessionsIntoHostScan(hostScan, probeMagpieSessions(root))
  }

  const selectedHostSession = hostScan?.selectedSession ?? null
  let session = values.session
    ? discoverKimiSession({ root, session: values.session })
    : preferredHost === 'auto' || preferredHost === 'kimi'
      ? discoverKimiSession({ root })
      : null

  if (!session && !values.session && (preferredHost === 'auto' || preferredHost === 'kimi') && selectedHostSession?.host === 'kimi' && selectedHostSession.rawPath.endsWith('.jsonl')) {
    session = discoverKimiSession({ root, session: selectedHostSession.rawPath })
  }

  let preferHostScanSession = false
  if (!values.session && selectedHostSession) {
    if (selectedHostSession.host !== 'kimi') {
      if (!session) {
        preferHostScanSession = true
      } else if (preferredHost === 'auto') {
        const kimiMtimeMs = getKimiSessionMtimeMs(session.mainWirePath)
        preferHostScanSession = selectedHostSession.active || selectedHostSession.updatedAtMs > kimiMtimeMs
      }
    }
  }

  const useKimiFollower = Boolean(session && !preferHostScanSession && (preferredHost === 'auto' || preferredHost === 'kimi' || values.session))
  if (!useKimiFollower && !selectedHostSession && !values['scan-hosts'] && !values.json && !values.once) {
    throw Error(`no session found for repo ${root} (pass --session <dir|wire.jsonl> or --scan-hosts)`)
  }

  let engine: WatchEngine
  let follower: SessionFollowerLike | null
  let sessionRoot: string
  if (useKimiFollower && session) {
    engine = new WatchEngine({
      sessionId: session.sessionId,
      sessionTitle: session.title,
      host: 'kimi-code',
      repoRoot: session.cwd,
    })
    follower = new KimiSessionFollower(session, engine)
    sessionRoot = session.cwd
  } else if (selectedHostSession) {
    const bound = createFollowerForHostSession(selectedHostSession, root)
    engine = bound.engine
    follower = bound.follower
    sessionRoot = bound.sessionRoot
  } else {
    const resolvedHost = values.host && values.host !== 'auto' ? values.host : 'auto'
    engine = new WatchEngine({
      sessionId: 'host-scan',
      sessionTitle: basename(root),
      host: resolvedHost,
      repoRoot: root,
    })
    follower = null
    sessionRoot = root
  }

  const aiBackend: 'api' | 'dsh' = values['ai-backend'] === 'dsh' ? 'dsh' : 'api'
  const persistCache = !values['no-persist']
  const mouseEnabled = !values['no-mouse']
  let windowScope: WindowScope = parseWindowFlag(values.window, !isSingleShot && !values.replay ? 'current_task' : 'all')

  let fastModel = values['ai-model'] || process.env.RSI_OBSERVER_MODEL || DEFAULT_FAST_MODEL
  let deepModel = values['deep-model'] || process.env.RSI_OBSERVER_DEEP_MODEL || DEFAULT_DEEP_MODEL
  let aiEnabled = Boolean((values.ai || values.deep) && !values['no-ai'])

  if (!isSingleShot && !values.replay && !values['no-ai'] && !aiEnabled && aiBackend === 'api') {
    const probe = await probeOpenAiCompatGateway(values['ai-base'], 400)
    if (probe.reachable) {
      aiEnabled = true
      if (!values['ai-model'] && !process.env.RSI_OBSERVER_MODEL && probe.models.length > 0 && !probe.models.includes(fastModel)) {
        fastModel = probe.models[0]
      }
      if (!values['deep-model'] && !process.env.RSI_OBSERVER_DEEP_MODEL && probe.models.length > 0 && !probe.models.includes(deepModel)) {
        deepModel = fastModel
      }
    }
  }

  let aiCtrl: AiJudgeController | null = aiEnabled
    ? buildAiController(engine, {
        backend: aiBackend,
        baseUrl: values['ai-base'],
        fastModel,
        deepModel,
        dshProfile: values['dsh-profile'],
        lang,
      })
    : null

  const getTermSize = () => ({
    cols: Number(values.cols) || process.stdout.columns || 106,
    rows: Number(values.rows) || process.stdout.rows || 42,
  })

  if (isSingleShot) {
    if (follower) {
      follower.poll(true)
    } else {
      engine.ingest(probeRepoSnapshot(root))
      if (selectedHostSession?.status === 'active') {
        engine.ingest({ type: 'agent.evidence', ts: selectedHostSession.updatedAtMs, state: 'verified_working' })
      }
    }
    if (aiCtrl) {
      await aiCtrl.trigger(values.deep ? 'retro_deep' : 'manual', true, lang)
    }
    const snap = engine.getSnapshot(Date.now(), windowScope)
    const digest = engine.buildAiDigest(windowScope)
    let cachePath: string | null = null
    if (persistCache) {
      cachePath = writeSnapshotCache(sessionRoot, { updatedAt: Date.now(), digest, ai: snap.ai, snapshot: snap })
      appendDailyMetricsSample(dailyDir, { ...snap, bundle_sha256: bundleSha })
    }
    const dailyTrend: DailyTrendSummary = summarizeDailyMetrics(loadDailyMetrics(dailyDir, 7))
    if (values['export-retro']) {
      const retroPath = writeRetroDraft(sessionRoot, formatRetroMarkdown(snap))
      process.stdout.write(`${JSON.stringify({ ok: true, retroPath, cachePath })}\n`)
    } else if (values.digest) {
      process.stdout.write(`${JSON.stringify({ ok: true, digest, ai: snap.ai, cachePath, hostScan: compactHostScanSummary(hostScan), dailyTrend })}\n`)
    } else if (values.json) {
      const magpie = !values.session ? probeMagpieTelemetry({ repoRoot: root, sessionId: snap.sessionId }) : null
      process.stdout.write(`${JSON.stringify({ ok: true, cachePath, hostScan: compactHostScanSummary(hostScan), dailyTrend, magpie, ...snap })}\n`)
    } else {
      const { cols, rows } = getTermSize()
      const frame = renderTuiFrame(snap, {
        cols,
        rows,
        animate: !values['no-anim'],
        animTick: 0,
        compactView: 'overview',
        view,
        windowScope,
        lang,
        aiEnabled,
        hostScan,
        dailyTrend,
      })
      process.stdout.write(`${frame}\n`)
    }
    aiCtrl?.dispose()
    return
  }

  if (values.web) {
    let paused = false
    let statusNotice = ''
    let replayActive = false
    let replayPlaying = false
    let replaySpeed: 1 | 2 | 5 = 1
    let replayEvents: ObserverEvent[] = []
    let replayIdx = 0
    let replayEngine: WatchEngine | null = null

    const rebuildReplayEngine = (targetIdx: number): void => {
      const clamped = Math.max(0, Math.min(replayEvents.length, Math.floor(targetIdx)))
      const meta = engine.getSnapshot(Date.now(), windowScope)
      if (!replayEngine || clamped < replayIdx) {
        replayEngine = new WatchEngine({
          sessionId: meta.sessionId,
          sessionTitle: meta.sessionTitle,
          host: meta.host,
          repoRoot: meta.repoRoot,
          model: meta.model,
        })
        for (let i = 0; i < clamped; i++) {
          replayEngine.ingest(replayEvents[i])
        }
      } else {
        for (let i = replayIdx; i < clamped; i++) {
          replayEngine.ingest(replayEvents[i])
        }
      }
      replayIdx = clamped
    }

    const enterReplay = (): { ok: boolean; error?: string } => {
      const evs = follower?.loadAllForReplay ? follower.loadAllForReplay() : []
      if (evs.length === 0) {
        return { ok: false, error: lang === 'en' ? 'No replay events for this session' : '该会话暂无可回放历史事件' }
      }
      replayEvents = evs
      replayActive = true
      replayPlaying = true
      replayIdx = 0
      replayEngine = null
      rebuildReplayEngine(Math.min(replayEvents.length, 3))
      statusNotice = lang === 'en' ? `Replay started (${replayEvents.length} events)` : `已进入回放模式 (${replayEvents.length} 条事件)`
      return { ok: true }
    }

    const exitReplay = (): void => {
      replayActive = false
      replayPlaying = false
      replayEngine = null
      replayEvents = []
      replayIdx = 0
    }
    let dailyTrend: DailyTrendSummary = summarizeDailyMetrics(loadDailyMetrics(dailyDir, 7))
    let magpieTelemetry: MagpieTelemetrySnapshot = {
      available: false,
      checkedAtIso: new Date().toISOString(),
      sessionsCount: 0,
      quotas: [],
      usage24h: null,
    }
    let latestMagpieSessions: MagpieSessionRecord[] = []
    let magpieRefreshing = false
    const scanHostsMerged = (): MultiHostScanResult => {
      const raw = scanHostsForRepo(root, preferredHost)
      return latestMagpieSessions.length > 0 ? mergeMagpieSessionsIntoHostScan(raw, latestMagpieSessions) : raw
    }
    const refreshMagpieBackground = (force = false): void => {
      if (magpieRefreshing) return
      magpieRefreshing = true
      const curSid = engine.getSnapshot(Date.now(), windowScope).sessionId
      void Promise.all([
        probeMagpieSessionsAsync(root, force),
        probeMagpieTelemetryAsync({ repoRoot: root, sessionId: curSid, force }),
      ])
        .then(([mpSessions, mpTel]) => {
          magpieTelemetry = mpTel
          if (mpSessions.length > 0) {
            latestMagpieSessions = mpSessions
            if (hostScan) {
              hostScan = mergeMagpieSessionsIntoHostScan(hostScan, latestMagpieSessions)
            }
          }
          handle.broadcast()
        })
        .finally(() => {
          magpieRefreshing = false
        })
    }
    if (follower) {
      follower.poll(true)
    } else {
      engine.ingest(probeRepoSnapshot(root))
      if (selectedHostSession?.status === 'active') {
        engine.ingest({ type: 'agent.evidence', ts: selectedHostSession.updatedAtMs, state: 'verified_working' })
      }
    }

    const ensureWebAiCtrl = (): AiJudgeController => {
      if (!aiCtrl) {
        aiEnabled = true
        aiCtrl = buildAiController(engine, {
          backend: aiBackend,
          baseUrl: values['ai-base'],
          fastModel,
          deepModel,
          dshProfile: values['dsh-profile'],
          lang,
        })
      }
      return aiCtrl
    }

    const buildWebState = () => {
      const activeEngine = replayActive && replayEngine ? replayEngine : engine
      const snap = activeEngine.getSnapshot(Date.now(), windowScope)
      return {
        snapshot: snap,
        hostScan,
        dailyTrend,
        magpie: magpieTelemetry,
        healthScore: computeWebHealthScore(snap),
        ui: {
          lang,
          windowScope,
          aiEnabled,
          aiPending: Boolean(aiCtrl?.inFlight),
          paused,
          statusNotice,
          updatedAtIso: new Date().toISOString(),
          replay: {
            active: replayActive,
            playing: replayPlaying,
            speed: replaySpeed,
            index: replayIdx,
            total: replayEvents.length,
            currentTs: replayIdx > 0 && replayIdx <= replayEvents.length ? replayEvents[replayIdx - 1].ts : (replayEvents[0]?.ts ?? 0),
          },
        },
      }
    }

    const webPort = values.port !== undefined ? Number(values.port) : 9088
    const handle = await startWatchWebServer({
      host: '127.0.0.1',
      port: Number.isFinite(webPort) && webPort >= 0 ? webPort : 9088,
      repoRoot: root,
      getState: buildWebState,
      onAction: async (req) => {
        const action: string = req.action
        if (req.action === 'refresh') {
          if (follower) follower.poll(true)
          else engine.ingest(probeRepoSnapshot(root))
          hostScan = scanHostsMerged()
          dailyTrend = summarizeDailyMetrics(loadDailyMetrics(dailyDir, 7))
          refreshMagpieBackground(true)
          statusNotice = lang === 'en' ? 'Refreshed live telemetry' : '已刷新实时观测数据'
          return { ok: true, notice: statusNotice }
        }
        if (req.action === 'cycle_window') {
          windowScope = windowScope === 'current_task' ? 'last_30m' : windowScope === 'last_30m' ? 'all' : 'current_task'
          statusNotice = ''
          return { ok: true }
        }
        if (req.action === 'set_window' && req.value) {
          windowScope = parseWindowFlag(req.value, windowScope)
          return { ok: true }
        }
        if (req.action === 'set_lang' && (req.value === 'zh' || req.value === 'en')) {
          lang = req.value
          statusNotice = ''
          return { ok: true }
        }
        if (req.action === 'toggle_pause') {
          paused = !paused
          return { ok: true }
        }
        if (req.action === 'export_retro') {
          const snap = engine.getSnapshot(Date.now(), windowScope)
          const retroPath = writeRetroDraft(sessionRoot, formatRetroMarkdown(snap))
          if (!retroPath) {
            return { ok: false, error: lang === 'en' ? 'Failed to write retro draft' : '写入复盘草稿失败' }
          }
          statusNotice = lang === 'en' ? `Exported ${basename(retroPath)}` : `已导出 ${basename(retroPath)}`
          return { ok: true, notice: statusNotice }
        }
        if (req.action === 'trigger_ai' || req.action === 'trigger_deep') {
          const ctrl = ensureWebAiCtrl()
          const isDeep = req.action === 'trigger_deep'
          statusNotice = isDeep ? (lang === 'en' ? 'Running deep retro...' : '正在运行深度复盘...') : (lang === 'en' ? 'Running AI audit...' : '正在运行 AI 体检...')
          void ctrl.trigger(isDeep ? 'retro_deep' : 'manual', true, lang).finally(() => {
            statusNotice = ''
            handle.broadcast()
          })
          return { ok: true, notice: statusNotice }
        }
        if (req.action === 'select_session' && req.value) {
          const targetKey = req.value
          const matched = hostScan?.sessions.find(s => s.sessionId === targetKey || s.rawPath === targetKey)
          if (matched) {
            const bound = createFollowerForHostSession(matched, root)
            engine = bound.engine
            follower = bound.follower
            sessionRoot = bound.sessionRoot
            follower.poll(true)
            if (aiCtrl) {
              aiCtrl.dispose()
              aiCtrl = null
            }
            statusNotice =
              lang === 'en'
                ? `Switched to ${matched.host} · ${matched.sessionId.slice(0, 8)}`
                : `已切换 ${matched.host} · ${matched.sessionId.slice(0, 8)}`
            if (replayActive) {
              const r = enterReplay()
              if (!r.ok) exitReplay()
            }
            refreshMagpieBackground(false)
            return { ok: true, notice: statusNotice }
          }
          const next = targetKey.endsWith('wire.jsonl') ? discoverKimiSession({ root, session: targetKey }) : null
          if (!next) return { ok: false, error: `session not found: ${targetKey}` }
          session = next
          sessionRoot = next.cwd
          engine = new WatchEngine({
            sessionId: next.sessionId,
            sessionTitle: next.title,
            host: 'kimi-code',
            repoRoot: next.cwd,
          })
          const nextFollower = new KimiSessionFollower(next, engine)
          follower = nextFollower
          nextFollower.poll(true)
          if (aiCtrl) {
            aiCtrl.dispose()
            aiCtrl = null
          }
          statusNotice = lang === 'en' ? `Switched to ${next.sessionId.slice(0, 8)}` : `已切换会话 ${next.sessionId.slice(0, 8)}`
          if (replayActive) {
            const r = enterReplay()
            if (!r.ok) exitReplay()
          }
          return { ok: true, notice: statusNotice }
        }
        if (action === 'replay_enter') {
          const r = enterReplay()
          if (!r.ok) return { ok: false, error: r.error }
          return { ok: true, notice: statusNotice }
        }
        if (action === 'replay_exit') {
          exitReplay()
          statusNotice = lang === 'en' ? 'Returned to live telemetry' : '已切回实时观测'
          return { ok: true, notice: statusNotice }
        }
        if (action === 'replay_toggle') {
          if (!replayActive) {
            const r = enterReplay()
            if (!r.ok) return { ok: false, error: r.error }
            return { ok: true, notice: statusNotice }
          }
          if (!replayPlaying && replayIdx >= replayEvents.length) {
            replayIdx = 0
            replayEngine = null
            rebuildReplayEngine(Math.min(replayEvents.length, 3))
          }
          replayPlaying = !replayPlaying
          return { ok: true }
        }
        if (action === 'replay_seek' && req.value !== undefined) {
          if (!replayActive) return { ok: false, error: 'replay not active' }
          const n = Number(req.value)
          if (!Number.isFinite(n)) return { ok: false, error: 'invalid seek index' }
          replayPlaying = false
          rebuildReplayEngine(n)
          return { ok: true }
        }
        if (action === 'replay_step') {
          if (!replayActive) return { ok: false, error: 'replay not active' }
          replayPlaying = false
          const delta = Number(req.value)
          const step = Number.isFinite(delta) && delta !== 0 ? delta : Math.max(1, Math.round(replayEvents.length / 40))
          rebuildReplayEngine(replayIdx + step)
          return { ok: true }
        }
        if (action === 'replay_speed') {
          replaySpeed = replaySpeed === 1 ? 2 : replaySpeed === 2 ? 5 : 1
          return { ok: true }
        }
        return { ok: false, error: `unsupported action: ${req.action}` }
      },
    })

    process.stdout.write(`RSI Watch Web Console listening on ${handle.url}\n`)
    refreshMagpieBackground(true)
    let tickCount = 0
    const pollTimer = setInterval(() => {
      if (paused) return
      tickCount += 1
      let changed = false
      if (follower) {
        const res = follower.poll(tickCount % 3 === 0)
        changed = pollNewEventsCount(res) > 0 || tickCount % 2 === 0
      } else if (tickCount % 3 === 0) {
        engine.ingest(probeRepoSnapshot(root))
        changed = true
      }
      if (tickCount % 6 === 0) {
        hostScan = scanHostsMerged()
        dailyTrend = summarizeDailyMetrics(loadDailyMetrics(dailyDir, 7))
        changed = true
      }
      if (tickCount % 12 === 0) {
        refreshMagpieBackground(false)
      }
      if (changed && !replayActive) handle.broadcast()
    }, 1000)

    const replayTimer = setInterval(() => {
      if (!replayActive || !replayPlaying || replayEvents.length === 0) return
      if (replayIdx >= replayEvents.length) {
        replayPlaying = false
        handle.broadcast()
        return
      }
      const batch = Math.max(1, Math.round(replaySpeed * Math.max(1, replayEvents.length / 90)))
      rebuildReplayEngine(replayIdx + batch)
      if (replayIdx >= replayEvents.length) {
        replayPlaying = false
      }
      handle.broadcast()
    }, 350)

    await new Promise<void>((resolve) => {
      const shutdown = () => {
        clearInterval(pollTimer)
        clearInterval(replayTimer)
        aiCtrl?.dispose()
        void handle.close().finally(resolve)
      }
      process.once('SIGINT', shutdown)
      process.once('SIGTERM', shutdown)
    })
    return
  }

  // Interactive TTY mode (--live or --replay)
  const replayMode = Boolean(values.replay)
  const replayEvents = replayMode && follower?.loadAllForReplay ? follower.loadAllForReplay() : []
  const batchSize = Math.max(1, Number(values.speed) || 40)
  let replayIdx = 0
  let paused = false
  let animate = !values['no-anim']
  let animTick = 0
  let compactView: 'overview' | 'timeline' = 'overview'
  let logScrollOffset = 0
  let overlay: OverlayTarget = null
  let statusNotice = ''
  let currentHits: HitRegion[] = []
  let prevLines: string[] = []
  let dailyTrend: DailyTrendSummary = summarizeDailyMetrics(loadDailyMetrics(dailyDir, 7))

  if (!replayMode) {
    if (follower) {
      follower.poll(true)
    } else {
      engine.ingest(probeRepoSnapshot(root))
      if (selectedHostSession?.status === 'active') {
        engine.ingest({ type: 'agent.evidence', ts: selectedHostSession.updatedAtMs, state: 'verified_working' })
      }
    }
  }

  let prevSnap = engine.getSnapshot(Date.now(), windowScope)
  let prevPhase: PhaseId = prevSnap.currentPhase
  let prevVisited = new Set<PhaseId>(prevSnap.phasesVisited)
  const phaseFadeTicks: Partial<Record<PhaseId, number>> = {}
  let lastCacheWriteAt = 0

  const updatePhaseFades = (nextSnap: WatchSnapshot) => {
    if (animate && !paused) {
      for (const k of Object.keys(phaseFadeTicks) as PhaseId[]) {
        const cur = phaseFadeTicks[k] ?? 0
        if (cur <= 1) delete phaseFadeTicks[k]
        else phaseFadeTicks[k] = cur - 1
      }
    }
    for (const p of nextSnap.phasesVisited) {
      if (p !== nextSnap.currentPhase && (p === prevPhase || !prevVisited.has(p))) {
        phaseFadeTicks[p] = 6
      }
    }
    prevPhase = nextSnap.currentPhase
    prevVisited = new Set(nextSnap.phasesVisited)
  }

  if (aiCtrl && !replayMode) {
    void aiCtrl.trigger(values.deep ? 'retro_deep' : 'manual', true, lang)
  }

  let closed = false
  const render = (forceFull = false) => {
    if (closed) return
    const { cols, rows } = getTermSize()
    const layout = renderTuiLayout(engine.getSnapshot(Date.now(), windowScope), {
      cols,
      rows,
      animate,
      animTick,
      compactView,
      view,
      windowScope,
      overlay,
      lang,
      logScrollOffset,
      paused,
      aiPending: aiCtrl?.inFlight ?? false,
      aiEnabled,
      statusNotice,
      phaseFadeTicks,
      hostScan,
      dailyTrend,
    })
    currentHits = layout.hits
    const nextLines = layout.frame.split('\n')
    const patch = diffFrameLines(prevLines, nextLines, forceFull)
    prevLines = nextLines
    if (patch) process.stdout.write(patch)
  }

  const ensureController = (): AiJudgeController => {
    if (!aiCtrl) {
      aiEnabled = true
      aiCtrl = buildAiController(engine, {
        backend: aiBackend,
        baseUrl: values['ai-base'],
        fastModel,
        deepModel,
        dshProfile: values['dsh-profile'],
        lang,
      })
    }
    return aiCtrl
  }

  const cleanup = () => {
    if (closed) return
    closed = true
    clearInterval(timer)
    aiCtrl?.dispose()
    if (persistCache && !replayMode) {
      const snap = engine.getSnapshot(Date.now(), windowScope)
      writeSnapshotCache(sessionRoot, { updatedAt: Date.now(), digest: engine.buildAiDigest(windowScope), ai: snap.ai, snapshot: snap })
      appendDailyMetricsSample(dailyDir, { ...snap, bundle_sha256: bundleSha })
    }
    if (process.stdin.isTTY) {
      try {
        process.stdin.setRawMode(false)
      } catch {
        // ignore
      }
      process.stdin.pause()
    }
    const mouseOff = mouseEnabled ? '\x1b[?1006l\x1b[?1000l' : ''
    process.stdout.write(`${mouseOff}\x1b[?25h\x1b[?1049l`)
  }

  const dispatchAction = (action: MouseAction) => {
    switch (action) {
      case 'quit':
        cleanup()
        process.exit(0)
        break
      case 'view_ops':
        view = 'ops'
        overlay = null
        render(true)
        break
      case 'view_cost':
        view = 'cost'
        overlay = null
        render(true)
        break
      case 'view_retro':
        view = 'retro'
        overlay = null
        render(true)
        break
      case 'cycle_window': {
        windowScope = windowScope === 'current_task' ? 'last_30m' : windowScope === 'last_30m' ? 'all' : 'current_task'
        prevSnap = engine.getSnapshot(Date.now(), windowScope)
        prevPhase = prevSnap.currentPhase
        prevVisited = new Set(prevSnap.phasesVisited)
        for (const k of Object.keys(phaseFadeTicks) as PhaseId[]) delete phaseFadeTicks[k]
        render(true)
        break
      }
      case 'toggle_view':
        compactView = compactView === 'overview' ? 'timeline' : 'overview'
        render(true)
        break
      case 'toggle_pause':
        paused = !paused
        render(false)
        break
      case 'toggle_lang': {
        lang = lang === 'zh' ? 'en' : 'zh'
        aiCtrl?.setLang(lang)
        if (aiCtrl && engine.getSnapshot().ai) {
          void aiCtrl.trigger('manual', true, lang).then(() => render(false))
        }
        render(true)
        break
      }
      case 'trigger_ai':
        void ensureController().trigger('manual', true, lang).then(() => render(false))
        render(false)
        break
      case 'trigger_deep':
        void ensureController().trigger('retro_deep', true, lang).then(() => render(false))
        render(false)
        break
      case 'export_retro': {
        const snap = engine.getSnapshot(Date.now(), windowScope)
        const p = writeRetroDraft(sessionRoot, formatRetroMarkdown(snap))
        statusNotice = p ? (lang === 'en' ? `Saved retro draft` : `已导出复盘草稿`) : 'export failed'
        render(false)
        break
      }
      case 'inspect_ai':
        overlay = overlay === 'ai' ? null : 'ai'
        render(true)
        break
      case 'inspect_alerts':
        overlay = overlay === 'alerts' ? null : 'alerts'
        render(true)
        break
      case 'inspect_main':
        overlay = overlay === 'lane_main' ? null : 'lane_main'
        render(true)
        break
      case 'inspect_l4':
        overlay = overlay === 'lane_l4' ? null : 'lane_l4'
        render(true)
        break
      case 'inspect_reviewer':
        overlay = overlay === 'lane_reviewer' ? null : 'lane_reviewer'
        render(true)
        break
      case 'close_overlay':
        if (overlay !== null) {
          overlay = null
          render(true)
        }
        break
      case 'scroll_log_up': {
        const maxOff = Math.max(0, engine.getSnapshot(Date.now(), windowScope).logs.length - 4)
        logScrollOffset = Math.min(maxOff, logScrollOffset + 2)
        render(false)
        break
      }
      case 'scroll_log_down':
        logScrollOffset = Math.max(0, logScrollOffset - 2)
        render(false)
        break
    }
  }

  const mouseOn = mouseEnabled ? '\x1b[?1000h\x1b[?1006h' : ''
  process.stdout.write(`\x1b[?1049h\x1b[?25l${mouseOn}`)
  render(true)

  if (process.stdin.isTTY) {
    process.stdin.setRawMode(true)
    process.stdin.resume()
    process.stdin.setEncoding('utf8')
    process.stdin.on('data', (chunk: string) => {
      let keys = chunk
      if (mouseEnabled) {
        const parsed = parseMouseInput(chunk)
        keys = parsed.remainder
        for (const ev of parsed.events) {
          if (ev.button === 64) {
            dispatchAction('scroll_log_up')
          } else if (ev.button === 65) {
            dispatchAction('scroll_log_down')
          } else if (!ev.release && (ev.button & 0x03) === 0) {
            const action = hitTest(currentHits, ev.col, ev.row)
            if (action) dispatchAction(action)
          }
        }
      }
      if (keys === '\x03') {
        dispatchAction('quit')
        return
      }
      if (keys === '\x1b') {
        dispatchAction('close_overlay')
        return
      }
      for (const ch of keys) {
        if (ch === 'q' || ch === 'Q') dispatchAction('quit')
        else if (ch === '1') dispatchAction('view_ops')
        else if (ch === '2') dispatchAction('view_cost')
        else if (ch === '3') dispatchAction('view_retro')
        else if (ch === 'w' || ch === 'W') dispatchAction('cycle_window')
        else if (ch === 'e' || ch === 'E') dispatchAction('export_retro')
        else if (ch === 'l' || ch === 'L') dispatchAction('toggle_lang')
        else if (ch === '\t') dispatchAction('toggle_view')
        else if (ch === ' ') dispatchAction('toggle_pause')
        else if (ch === 'a' || ch === 'A') dispatchAction('trigger_ai')
        else if (ch === 'r' || ch === 'R') dispatchAction('trigger_deep')
      }
    })
  }

  process.on('SIGINT', () => {
    cleanup()
    process.exit(0)
  })
  process.on('SIGTERM', () => {
    cleanup()
    process.exit(0)
  })
  process.stdout.on('resize', () => render(true))

  const timer = setInterval(() => {
    if (animate) animTick += 1
    if (!paused) {
      if (replayMode) {
        const end = Math.min(replayEvents.length, replayIdx + batchSize)
        for (; replayIdx < end; replayIdx++) {
          engine.ingest(replayEvents[replayIdx])
        }
        const replaySnap = engine.getSnapshot(Date.now(), windowScope)
        updatePhaseFades(replaySnap)
        prevSnap = replaySnap
      } else {
        const delta = follower ? pollNewEventsCount(follower.poll(false)) : 0
        const nowSnap = engine.getSnapshot(Date.now(), windowScope)
        updatePhaseFades(nowSnap)
        if (delta > 0 && aiCtrl) {
          if (nowSnap.humanPrompts > prevSnap.humanPrompts) {
            void aiCtrl.trigger('user_prompt', false, lang)
          } else if (nowSnap.alerts.length > prevSnap.alerts.length || nowSnap.sleepPollCalls > prevSnap.sleepPollCalls) {
            void aiCtrl.trigger('anti_pattern', false, lang)
          } else if (nowSnap.currentPhase === 'review' && prevSnap.currentPhase !== 'review') {
            void aiCtrl.trigger('review_or_done', false, lang)
          }
        }
        if (persistCache && Date.now() - lastCacheWriteAt >= 3000) {
          lastCacheWriteAt = Date.now()
          writeSnapshotCache(sessionRoot, { updatedAt: lastCacheWriteAt, digest: engine.buildAiDigest(windowScope), ai: nowSnap.ai, snapshot: nowSnap })
          appendDailyMetricsSample(dailyDir, { ...nowSnap, bundle_sha256: bundleSha })
          dailyTrend = summarizeDailyMetrics(loadDailyMetrics(dailyDir, 7))
        }
        prevSnap = nowSnap
      }
    }
    render(false)
  }, 250)
}

try {
  await run()
} catch (error) {
  process.stdout.write(`${JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) })}\n`)
  process.exitCode = 2
}
