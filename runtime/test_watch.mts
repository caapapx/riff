import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { apply as applyDshPlugin } from './dsh-plugin.mts'
import { AiJudgeController, createInjectedLlmJudge, parseAiJudgeResponse, probeOpenAiCompatGateway } from './watch-ai.mts'
import { resolveHarnessBrand, resolveModelBrand } from './watch-brands.mts'
import { appendDailyMetricsSample, loadDailyMetrics, resolveDailyMetricsPath, summarizeDailyMetrics } from './watch-daily.mts'
import { GenericHostFollower, parseHostTranscriptLine, scanHostsForRepo } from './watch-hosts.mts'
import { createTailState, deriveKimiAgentEvidence, discoverKimiSession, parseKimiWireLine, readTailLines, writeSnapshotCache } from './watch-kimi.mts'
import { WatchEngine, gateStatusLabel, summarizeGateChecks } from './watch-model.mts'
import { buildRiffBeatBanner, computeHealthScore, diffFrameLines, displayWidth, hitTest, parseMouseInput, renderTuiFrame, renderTuiLayout, stripAnsi, wrapWidth } from './watch-tui.mts'
import { mergeMagpieSessionsIntoHostScan, parseMagpieQuotaJson, parseMagpieSessionsJson, parseMagpieUsageCsv } from './watch-magpie.mts'
import { computeWebHealthScore, startWatchWebServer } from './watch-web.mts'

test('WatchEngine computes phases, governance tax, sleep polling waste, and rescue rate', () => {
  const engine = new WatchEngine({ sessionId: 's1', host: 'kimi-code', repoRoot: '/tmp/demo' })
  const baseTs = 1_796_630_000_000

  engine.ingest({ type: 'turn.start', ts: baseTs, turnId: '1', source: 'user', summary: '开始重构' })
  engine.ingest({ type: 'user.prompt', ts: baseTs, turnId: '1', text: '反思一下为什么又停滞了，继续推进' })
  engine.ingest({ type: 'user.prompt', ts: baseTs + 1000, turnId: '2', text: '新增一个导出按钮' })
  engine.ingest({ type: 'context.tokens', ts: baseTs + 1200, agentId: 'main', tokens: 300_000 })
  engine.ingest({ type: 'tool.call', ts: baseTs + 2000, turnId: '2', step: 1, toolName: 'Edit', category: 'code', summary: 'app.py', isWrite: true })
  engine.ingest({ type: 'tool.call', ts: baseTs + 2100, turnId: '2', step: 1, toolName: 'Edit', category: 'code', summary: 'db.py', isWrite: true })
  engine.ingest({ type: 'tool.call', ts: baseTs + 2200, turnId: '2', step: 1, toolName: 'Edit', category: 'code', summary: 'api.py', isWrite: true })
  engine.ingest({ type: 'tool.call', ts: baseTs + 3000, turnId: '2', step: 2, toolName: 'Bash', category: 'test', summary: 'pytest -q' })
  engine.ingest({ type: 'tool.call', ts: baseTs + 4000, turnId: '2', step: 3, toolName: 'mcp__desktop_browser__run', category: 'l4_browser', summary: 'page.elements.snapshot' })
  engine.ingest({ type: 'tool.call', ts: baseTs + 5000, turnId: '2', step: 4, toolName: 'Skill', category: 'rsi_skill', summary: 'rsi-review' })
  engine.ingest({ type: 'tool.call', ts: baseTs + 6000, turnId: '2', step: 5, toolName: 'Bash', category: 'sleep_poll', summary: 'sleep 30' })
  engine.ingest({ type: 'tool.call', ts: baseTs + 7000, turnId: '2', step: 6, toolName: 'Bash', category: 'sleep_poll', summary: 'sleep 45' })
  engine.ingest({
    type: 'subagent.update',
    ts: baseTs + 8000,
    agentId: 'agent-172',
    profileName: 'rsi-reviewer',
    status: 'running',
    bytes: 1_800_000,
    durationSec: 420,
  })
  engine.ingest({
    type: 'repo.snapshot',
    ts: baseTs + 9000,
    root: '/tmp/demo',
    branch: 'master',
    dirtyCount: 15,
    dirtySamples: ['a.py', 'b.ts'],
    ledgerExists: false,
    ledgerRuns: 0,
    lockMatches: true,
  })

  const snap = engine.getSnapshot(baseTs + 10_000)
  assert.equal(snap.currentPhase, 'review')
  assert.equal(snap.humanPrompts, 2)
  assert.equal(snap.humanRescuePrompts, 1)
  assert.equal(snap.gauges.humanRescuePct, 50)
  assert.equal(snap.sleepPollCalls, 2)
  assert.equal(snap.estimatedSleepWastedTokens, 600_000)
  assert.equal(snap.l4BrowserCalls, 1)
  assert.equal(snap.lanes[2].status, 'warn')
  assert.ok(snap.alerts.some(a => a.code === 'sleep_polling'))
  assert.ok(snap.alerts.some(a => a.code === 'heavy_reviewer_blind_read'))
  assert.ok(snap.alerts.some(a => a.code === 'missing_ledger'))
  assert.ok(snap.alerts.some(a => a.code === 'dirty_tree_unsplit'))
  assert.ok(snap.alerts.some(a => a.code === 'context_bloat'))

  const digest = engine.buildAiDigest()
  assert.equal(digest.auditorChecks.length, 3)
  assert.deepEqual(digest.dirtySamples, ['a.py', 'b.ts'])
  assert.equal(digest.activeReviewerDetail?.agentId, 'agent-172')
  assert.equal(digest.activeReviewerDetail?.bytes, 1_800_000)
})

test('watch-kimi incremental byte-offset tailing avoids duplicates and parses wire events', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rsi-watch-tail-'))
  try {
    const wire = join(dir, 'wire.jsonl')
    const line1 = JSON.stringify({
      type: 'turn.prompt',
      turnId: 7,
      time: 1_796_630_000_000,
      origin: { kind: 'user' },
      input: [{ type: 'text', text: '继续推进不要停' }],
    })
    const line2 = JSON.stringify({
      type: 'context.append_loop_event',
      time: 1_796_630_001_000,
      event: { type: 'tool.call', turnId: '7', step: 2, toolName: 'Bash', arguments: { command: 'sleep 25' } },
    })
    writeFileSync(wire, `${line1}\n${line2.slice(0, 20)}`, 'utf8')
    const tail = createTailState(wire)
    const first = readTailLines(tail)
    assert.equal(first.length, 1)
    const ev1 = parseKimiWireLine(first[0])
    assert.equal(ev1.length, 2)
    assert.equal(ev1[1].type, 'user.prompt')

    appendFileSync(wire, `${line2.slice(20)}\n`, 'utf8')
    const second = readTailLines(tail)
    assert.equal(second.length, 1)
    const ev2 = parseKimiWireLine(second[0])
    assert.equal(ev2.length, 1)
    assert.equal(ev2[0].type, 'tool.call')
    if (ev2[0].type === 'tool.call') assert.equal(ev2[0].category, 'sleep_poll')

    assert.equal(readTailLines(tail).length, 0)

    const discovered = discoverKimiSession({ root: dir, session: wire })
    assert.ok(discovered)
    assert.equal(discovered.mainWirePath, realpathSync(wire))

    const cachePath = writeSnapshotCache(dir, { ok: true, marker: 'cached' })
    assert.ok(cachePath)
    assert.equal(JSON.parse(readFileSync(cachePath, 'utf8')).marker, 'cached')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('watch-tui CJK displayWidth alignment holds across full and compact sizes', () => {
  assert.equal(displayWidth('abc中文'), 7)
  assert.equal(displayWidth('\x1b[38;2;92;226;156m门禁\x1b[0m'), 4)

  const engine = new WatchEngine({ sessionId: 's2', host: 'kimi-code', repoRoot: '/tmp/demo-service' })
  engine.ingest({ type: 'turn.start', ts: 1_796_630_000_000, turnId: '1', source: 'user', summary: '测试中文对齐' })
  engine.ingest({ type: 'user.prompt', ts: 1_796_630_000_000, turnId: '1', text: '反思为什么又停了' })
  engine.ingest({ type: 'tool.call', ts: 1_796_630_005_000, turnId: '1', step: 1, toolName: 'Edit', category: 'code', summary: 'admin.py', isWrite: true })
  const snap = engine.getSnapshot(1_796_630_010_000)

  for (const [cols, rows, view, lang] of [
    [106, 44, 'overview', 'zh'],
    [106, 44, 'overview', 'en'],
    [84, 26, 'overview', 'zh'],
    [84, 26, 'timeline', 'en'],
  ] as const) {
    const frame = renderTuiFrame(snap, { cols, rows, animate: true, animTick: 1, compactView: view, lang, aiEnabled: true })
    const lines = frame.split('\n')
    assert.equal(lines.length, rows, `expected ${rows} lines for ${cols}x${rows}`)
    for (const line of lines) {
      const w = displayWidth(line)
      assert.ok(w <= cols, `line overflow (${w} > ${cols}): ${stripAnsi(line)}`)
    }
  }
})

test('watch-tui bilingual English chrome, SGR 1006 mouse hits, and log scroll work accurately', () => {
  const engine = new WatchEngine({ sessionId: 's-en', host: 'kimi-code', repoRoot: '/tmp/demo' })
  const base = 1_796_630_000_000
  engine.ingest({ type: 'turn.start', ts: base, turnId: '1', source: 'user', summary: 'add rate limit' })
  engine.ingest({ type: 'user.prompt', ts: base, turnId: '1', text: 'add rate limit' })
  for (let i = 1; i <= 16; i++) {
    engine.ingest({ type: 'tool.call', ts: base + i * 1000, turnId: '1', step: i, toolName: 'Edit', category: 'code', summary: `f${i}.ts`, isWrite: true })
  }
  const snap = engine.getSnapshot(base + 10_000)

  const layoutEn = renderTuiLayout(snap, { cols: 106, rows: 44, animate: true, animTick: 0, compactView: 'overview', lang: 'en', aiEnabled: true })
  const cleanEn = stripAnsi(layoutEn.frame)
  assert.ok(cleanEn.includes('Gate Pass'))
  assert.ok(cleanEn.includes('AI Judge'))
  assert.ok(cleanEn.includes('+ Plan'))
  assert.ok(cleanEn.includes('/ Code'))
  assert.equal(/[\u4e00-\u9fff]/.test(cleanEn), false, 'unexpected Chinese UI text in English mode')

  // Parse SGR 1006 click and scroll events without leaking M/m keys
  const parsed = parseMouseInput('\x1b[<0;12;44M\x1b[<64;20;36M\x1b[<65;20;36Mqq')
  assert.equal(parsed.events.length, 3)
  assert.equal(parsed.events[0].col, 12)
  assert.equal(parsed.events[0].row, 44)
  assert.equal(parsed.events[0].release, false)
  assert.equal(parsed.events[1].button, 64)
  assert.equal(parsed.events[2].button, 65)
  assert.equal(parsed.remainder, 'qq')

  // Hit-test unified bottom footer menu chips (and ensure top header has no duplicated menu items)
  const langHit = layoutEn.hits.find(h => h.action === 'toggle_lang' && h.y1 === 44)
  const aiHit = layoutEn.hits.find(h => h.action === 'trigger_ai' && h.y1 === 44)
  const quitHit = layoutEn.hits.find(h => h.action === 'quit' && h.y1 === 44)
  assert.ok(langHit && aiHit && quitHit)
  assert.equal(hitTest(layoutEn.hits, langHit.x1, langHit.y1), 'toggle_lang')
  assert.equal(hitTest(layoutEn.hits, aiHit.x1, aiHit.y1), 'trigger_ai')
  assert.equal(hitTest(layoutEn.hits, quitHit.x1, quitHit.y1), 'quit')

  const headerLine = layoutEn.frame.split('\n')[0].replace(/\x1b\[[0-9;]*m/g, '')
  const footerLine = layoutEn.frame.split('\n')[43].replace(/\x1b\[[0-9;]*m/g, '')
  assert.doesNotMatch(headerLine, /\[1\]Ops|\[W:All\]|\[AI:OFF\]|\[EN\|ZH\]/)
  assert.match(footerLine, /\[1\]Ops/)
  assert.match(footerLine, /\[R\]Deep/)
  assert.match(footerLine, /\[Q\]Quit/)
  assert.doesNotMatch(footerLine, /\[D\]Anim|\[D\]动画/)
  assert.match(layoutEn.frame, /\x1b\[38;2;(135;255;135|92;226;156|245;204;102|245;108;118)m●/)

  // Scroll offset shifts visible log lines and displays [+N]
  const scrolled = renderTuiFrame(snap, { cols: 106, rows: 44, animate: false, animTick: 0, compactView: 'overview', lang: 'en', logScrollOffset: 2 })
  assert.ok(stripAnsi(scrolled).includes('[+2]'))
})

test('usage.record Kimi fields, defectCatch funnel, window slicing, 3 views, overlay, and diffFrameLines', () => {
  const engine = new WatchEngine({ sessionId: 's-v2', host: 'kimi-code', repoRoot: '/tmp/demo' })
  const t0 = 1_796_600_000_000
  // Old fork task (should be excluded by current_task and last_30m)
  engine.ingest({ type: 'user.prompt', ts: t0, turnId: '1', text: 'old task from 2 hours ago' })
  engine.ingest({ type: 'tool.call', ts: t0 + 1000, turnId: '1', step: 1, toolName: 'Skill', category: 'rsi_skill', summary: 'rsi-weigh old' })
  engine.ingest({ type: 'tool.call', ts: t0 + 2000, turnId: '1', step: 2, toolName: 'Edit', category: 'code', summary: 'old.py', isWrite: true })

  // Current task (2 hours later)
  const t1 = t0 + 7_200_000
  engine.ingest({ type: 'user.prompt', ts: t1, turnId: '20', text: 'refactor scheduler to structured LLM draft' })
  const usageEv = parseKimiWireLine(
    JSON.stringify({
      type: 'usage.record',
      agentId: 'main',
      time: t1 + 1000,
      usage: { inputOther: 10_000, inputCacheRead: 90_000, inputCacheCreation: 0, output: 1_500 },
    }),
  )
  for (const e of usageEv) engine.ingest(e)

  // Test failure in stdout with ok:true -> unitTest catch = 1
  engine.ingest({ type: 'tool.call', ts: t1 + 2000, turnId: '20', step: 1, toolName: 'Bash', category: 'test', summary: 'pytest -q' })
  const failRes = parseKimiWireLine(
    JSON.stringify({
      type: 'context.append_loop_event',
      time: t1 + 3000,
      event: { type: 'tool.result', toolCallId: 'c1', result: { output: '2 failed, 10 passed in 1.2s' } },
    }),
  )
  for (const e of failRes) engine.ingest(e)

  // L4 browser -> Edit fix cycle -> l4Browser catch = 1
  engine.ingest({ type: 'tool.call', ts: t1 + 4000, turnId: '20', step: 2, toolName: 'mcp__desktop_browser__run', category: 'l4_browser', summary: 'snapshot' })
  engine.ingest({ type: 'tool.call', ts: t1 + 5000, turnId: '20', step: 3, toolName: 'Edit', category: 'code', summary: 'fix.ts', isWrite: true })
  engine.ingest({
    type: 'repo.snapshot',
    ts: t1 + 6000,
    root: '/tmp/demo',
    branch: 'master',
    dirtyCount: 4,
    dirtySamples: ['apps/control-plane/a.py'],
    dirtyGroups: [{ area: 'apps/control-plane', count: 4, samples: ['a.py'] }],
    ledgerExists: false,
    ledgerRuns: 0,
    lockMatches: true,
  })

  const fullSnap = engine.getSnapshot(t1 + 7000, 'all')
  assert.equal(fullSnap.defectCatch.weighPreCheck, 1)
  assert.equal(fullSnap.defectCatch.unitTest, 1)
  assert.equal(fullSnap.defectCatch.l4Browser, 1)
  assert.equal(fullSnap.tokenBreakdown.totalTokens, 101_500)
  assert.equal(fullSnap.tokenBreakdown.cacheHitPct, 90)

  const taskSnap = engine.getSnapshot(t1 + 7000, 'current_task')
  assert.equal(taskSnap.windowScope, 'current_task')
  assert.equal(taskSnap.defectCatch.weighPreCheck, 0, 'old task weigh should be excluded in current_task slice')
  assert.equal(taskSnap.writeCalls, 1)
  assert.equal(taskSnap.dirtyGroups[0].area, 'apps/control-plane')

  const recentSnap = engine.getSnapshot(t1 + 7000, 'last_30m')
  assert.equal(recentSnap.windowScope, 'last_30m')
  assert.equal(recentSnap.writeCalls, 1)

  // CJK wrapWidth check
  const wrapped = wrapWidth('这是一个非常长的中文诊断字符串用来测试自动折行对齐', 14, 4)
  assert.ok(wrapped.length >= 2)
  for (const w of wrapped) assert.ok(displayWidth(w) <= 14)

  // All 3 views + overlay render cleanly without width overflow
  for (const view of ['ops', 'cost', 'retro'] as const) {
    for (const lang of ['zh', 'en'] as const) {
      const out = renderTuiLayout(fullSnap, { cols: 106, rows: 44, animate: false, animTick: 0, compactView: 'overview', view, lang, overlay: view === 'ops' ? 'ai' : null })
      const lines = out.frame.split('\n')
      assert.equal(lines.length, 44)
      for (const l of lines) assert.ok(displayWidth(l) <= 106)
    }
  }

  // diffFrameLines only emits changed lines
  const a = ['line1', 'line2', 'line3']
  const b = ['line1', 'line2-changed', 'line3']
  assert.equal(diffFrameLines(a, a, false), '')
  const patch = diffFrameLines(a, b, false)
  assert.ok(patch.includes('\x1b[2;1Hline2-changed'))
  assert.ok(!patch.includes('line1'))
})

test('watch-ai parses fenced JSON, degrades safely on failure, and enforces cooldown', async () => {
  const parsed = parseAiJudgeResponse(
    '```json\n{"intent_class":"design_rework","drift_risk":"high","diagnosis":"入口硬编码回退","kit_recommendations":["改用 diff 投喂"],"confidence":0.88}\n```',
    'test-backend',
    'fast-model',
    'manual',
    120,
  )
  assert.equal(parsed.intentClass, 'design_rework')
  assert.equal(parsed.driftRisk, 'high')
  assert.deepEqual(parsed.kitRecommendations, ['改用 diff 投喂'])

  const withThink = parseAiJudgeResponse(
    '<think>Consider {"ignored": true} inside reasoning</think>\n{"intent_class":"bugfix","drift_risk":"low","diagnosis":"本地 Qwen4 解析正常","kit_recommendations":["保持"],"confidence":0.88}',
    'openai-compat',
    'qwen4-local/local/Qwen4-35B-A3B-6bit',
    'user_prompt',
    95,
  )
  assert.equal(withThink.intentClass, 'bugfix')
  assert.equal(withThink.diagnosis, '本地 Qwen4 解析正常')

  const engine = new WatchEngine({ sessionId: 's3', host: 'dsh', repoRoot: '/tmp/r' })
  let calls = 0
  const port = createInjectedLlmJudge('mock', 'auto/hy4-flash', async () => {
    calls += 1
    if (calls === 2) throw Error('network down')
    return '{"intent_class":"bugfix","drift_risk":"low","diagnosis":"正常推进","kit_recommendations":["保持"],"confidence":0.9}'
  })
  const deepPort = createInjectedLlmJudge('mock-deep', 'codex/gpt-6.2-astra', async () => {
    return '{"intent_class":"design_rework","drift_risk":"medium","diagnosis":"深度复盘命中缺diff","kit_recommendations":["传frozen diff"],"confidence":0.94}'
  })
  const ctrl = new AiJudgeController(port, engine, 60_000, deepPort)
  const first = await ctrl.trigger('user_prompt', false)
  assert.ok(first && !first.error)
  assert.equal(first.model, 'auto/hy4-flash')
  // Auto trigger within cooldown is skipped
  const skipped = await ctrl.trigger('anti_pattern', false)
  assert.equal(skipped, null)
  assert.equal(calls, 1)

  // Forced manual trigger runs and degrades gracefully on error
  const failed = await ctrl.trigger('manual', true)
  assert.ok(failed && failed.error?.includes('network down'))
  assert.equal(engine.getSnapshot().ai?.error, 'network down')

  // Deep retro trigger routes to deepPort
  const deepRes = await ctrl.trigger('retro_deep', true)
  assert.equal(deepRes?.model, 'codex/gpt-6.2-astra')
  assert.equal(deepRes?.intentClass, 'design_rework')

  const unreachable = await probeOpenAiCompatGateway('http://127.0.0.1:1/v1', 100)
  assert.equal(unreachable.reachable, false)
  assert.deepEqual(unreachable.models, [])
})

test('dsh-plugin binds Cordis-like hooks, produces snapshots, and disposes cleanly', async () => {
  const handlers = new Map<string, Array<(...args: unknown[]) => void>>()
  let cleaned = false
  let provided: unknown = null
  const mockCtx = {
    on(event: string, fn: (...args: unknown[]) => void) {
      const arr = handlers.get(event) ?? []
      arr.push(fn)
      handlers.set(event, arr)
      return () => {
        const cur = handlers.get(event) ?? []
        handlers.set(
          event,
          cur.filter(item => item !== fn),
        )
      }
    },
    effect(fn: () => void) {
      cleaned = false
      mockCtx._cleanup = fn
    },
    provide(_name: string, val: unknown) {
      provided = val
    },
    _cleanup: () => {
      cleaned = true
    },
  }

  const svc = applyDshPlugin(mockCtx, {
    repoRoot: '/tmp/dsh-repo',
    sessionId: 'dsh-1',
    aiModel: 'auto/hy4-flash',
    aiDeepModel: 'codex/gpt-6.2-astra',
    llmInvoke: async () => '{"intent_class":"new_feature","drift_risk":"low","diagnosis":"Cordis 正常","kit_recommendations":[],"confidence":0.95}',
    deepLlmInvoke: async () => '{"intent_class":"design_rework","drift_risk":"medium","diagnosis":"Deep 诊断","kit_recommendations":["补weigh"],"confidence":0.92}',
  })
  assert.equal(provided, svc)

  for (const fn of handlers.get('session/event') ?? []) {
    fn({}, { type: 'turn/start', turnId: 1, timestamp: 1000, data: { prompt: '新增限流' } })
  }
  for (const fn of handlers.get('tools/result') ?? []) {
    fn({ toolName: 'Edit', turnId: 1, timestamp: 2000, args: { path: 'api/login.py' }, ok: true })
  }
  const aiRes = await svc.triggerAi('manual', true)
  assert.equal(aiRes?.intentClass, 'new_feature')

  const deepRes = await svc.triggerAi('retro_deep', true)
  assert.equal(deepRes?.model, 'codex/gpt-6.2-astra')
  assert.equal(deepRes?.diagnosis, 'Deep 诊断')

  const snap = svc.getSnapshot(3000)
  assert.equal(snap.writeCalls, 1)
  assert.equal(snap.ai?.diagnosis, 'Deep 诊断')
  assert.equal(svc.getDigest().writeCalls, 1)
  const ansi = svc.renderAnsi(96, 38)
  assert.ok(ansi.includes('RSI'))

  svc.dispose()
  assert.equal((handlers.get('session/event') ?? []).length, 0)
  void cleaned
})

test('watch-brands resolves Magpie harness/model icons and watch-tui renders spinner pill + completion fade cleanly', () => {
  const harnessCases: Array<[string, string]> = [
    ['kimi-code', 'kimi'],
    ['antigravity', 'antigravity-color'],
    ['dsh', 'deepseek-color'],
    ['claude-code', 'claudecode-color'],
    ['codex', 'codex-color'],
    ['cursor', 'cursor'],
    ['pi', 'pi'],
    ['opencode', 'opencode'],
    ['qwenpaw', 'qwenpaw'],
    ['custom-unknown', 'terminal'],
  ]
  for (const [host, expectedIcon] of harnessCases) {
    const b = resolveHarnessBrand(host)
    assert.equal(b.magpieIcon, expectedIcon, `harness ${host}`)
    assert.equal(displayWidth(b.glyph), b.glyph.length, `ASCII width-safe glyph for ${host}`)
  }

  const modelCases: Array<[string, string]> = [
    ['codex/gpt-6.2-sol', 'codex-color'],
    ['codex/gpt-6.2-astra', 'codex-color'],
    ['gpt-5.2', 'openai'],
    ['auto/hy4-flash', 'hunyuan-color'],
    ['deepseek-reasoner', 'deepseek-color'],
    ['claude-sonnet-4', 'claude-color'],
    ['gemini-2.5-pro', 'gemini-color'],
    ['qwen38-q8/qwen3.8-27b', 'qwen-color'],
    ['qwen4-local/local/Qwen4-35B-A3B-6bit', 'qwen-color'],
    ['spark/spark-x2.6', 'spark-color'],
    ['glm-4.5', 'zhipu-color'],
    ['minimax-m2', 'minimax-color'],
    ['grok-3', 'xai'],
    ['ollama/llama3', 'ollama'],
  ]
  for (const [model, expectedIcon] of modelCases) {
    const b = resolveModelBrand(model)
    assert.equal(b.magpieIcon, expectedIcon, `model ${model}`)
    assert.equal(displayWidth(b.glyph), b.glyph.length, `ASCII width-safe glyph for ${model}`)
  }

  const engine = new WatchEngine({ sessionId: 's-brand', host: 'antigravity', repoRoot: '/tmp/demo' })
  const base = 1_796_630_000_000
  engine.ingest({ type: 'turn.start', ts: base, turnId: '1', source: 'user', summary: 'test brand + fade' })
  engine.ingest({ type: 'user.prompt', ts: base, turnId: '1', text: 'add badge' })
  engine.ingest({ type: 'tool.call', ts: base + 500, turnId: '1', step: 1, toolName: 'Skill', category: 'rsi_skill', summary: 'rsi-weigh' })
  engine.ingest({ type: 'tool.call', ts: base + 1000, turnId: '1', step: 2, toolName: 'Edit', category: 'code', summary: 'ui.ts', isWrite: true })
  engine.ingest({ type: 'turn.end', ts: base + 1500, turnId: '1', model: 'codex/gpt-6.2-sol' })
  const snap = engine.getSnapshot(base + 2000)

  assert.equal(snap.brands.harness.magpieIcon, 'antigravity-color')
  assert.equal(snap.brands.model.magpieIcon, 'codex-color')

  const expectedSpinners = ['/', '-', '\\', '|']
  for (let tick = 0; tick < 4; tick++) {
    const out = renderTuiLayout(snap, {
      cols: 106,
      rows: 44,
      animate: true,
      animTick: tick,
      compactView: 'overview',
      phaseFadeTicks: { weigh: 6 },
    })
    assert.ok(out.frame.includes('\x1b[48;2;46;62;92m'), 'initial active pill / tab slate-blue bg missing')
    assert.ok(stripAnsi(out.frame).includes(` ${expectedSpinners[tick]} Code `), `missing spinner ${expectedSpinners[tick]}`)
    assert.ok((stripAnsi(out.frame).match(/[\u2801-\u28ff]/g) ?? []).length >= 10, 'missing Braille riff beat strip')
    assert.ok(stripAnsi(out.frame).includes('Google ^ AGY'))
    assert.ok(stripAnsi(out.frame).includes('Health ●'))
    assert.ok(stripAnsi(out.frame).includes('╌'))
    assert.equal(stripAnsi(out.frame).includes('+---'), false, 'borderless layout should not draw +--- box frames')
  }

  const h0 = buildRiffBeatBanner(96, 2, 0, true)
  const h4 = buildRiffBeatBanner(96, 2, 4, true)
  assert.equal(h0.length, 2)
  assert.equal(displayWidth(h0[0]), 96)
  assert.equal(displayWidth(h0[1]), 96)
  assert.notDeepEqual(h0, h4, 'animated riff strip should move to the swing beat across ticks')
  assert.deepEqual(buildRiffBeatBanner(96, 2, 0, true), buildRiffBeatBanner(96, 2, 24, true), 'riff strip loops every 24 steps')
  assert.ok(h0.join('').includes('\x1b[38;2;240;180;66m') || h4.join('').includes('\x1b[38;2;168;122;44m'), 'brass accent bar missing')
  assert.deepEqual(buildRiffBeatBanner(84, 1, 0, false), buildRiffBeatBanner(84, 1, 5, false), 'static riff strip stays frozen across ticks')

  const fading = renderTuiFrame(snap, { cols: 106, rows: 44, animate: true, animTick: 1, compactView: 'overview', phaseFadeTicks: { weigh: 6 } })
  const settled = renderTuiFrame(snap, { cols: 106, rows: 44, animate: true, animTick: 1, compactView: 'overview', phaseFadeTicks: { weigh: 0 } })
  assert.notEqual(fading, settled, 'phase fade should emit distinct transition colors before settling')

  const staticFrame = renderTuiFrame(snap, { cols: 84, rows: 26, animate: false, animTick: 0, compactView: 'overview', lang: 'en' })
  assert.ok(stripAnsi(staticFrame).includes(' * Code '))
  assert.ok((stripAnsi(staticFrame).match(/[\u2801-\u28ff]/g) ?? []).length >= 10, 'compact static header keeps 1-row Braille riff strip')
  assert.ok(computeHealthScore(snap) >= 0 && computeHealthScore(snap) <= 100)
  for (const view of ['ops', 'cost', 'retro'] as const) {
    for (const lang of ['zh', 'en'] as const) {
      for (const [cols, rows] of [
        [106, 44],
        [84, 26],
      ] as const) {
        const out = renderTuiLayout(snap, { cols, rows, animate: true, animTick: 2, compactView: 'overview', view, lang, phaseFadeTicks: { plan: 5, weigh: 2 } })
        assert.equal(out.frame.split('\n').length, rows)
        const clean = stripAnsi(out.frame)
        assert.ok(clean.includes('╌'), `expected Mole dashed section header at ${cols}x${rows} ${view}/${lang}`)
        assert.ok(clean.includes('█') || clean.includes('░'), `expected block bar at ${cols}x${rows} ${view}/${lang}`)
        assert.equal(clean.includes('+---'), false, `unexpected ASCII +--- box border at ${cols}x${rows} ${view}/${lang}`)
        for (const line of out.frame.split('\n')) {
          assert.ok(displayWidth(line) <= cols, `overflow at ${cols}x${rows} ${view}/${lang}: ${stripAnsi(line)}`)
        }
      }
    }
  }
})

test('watch-hosts discovers multi-host sessions and matches repo paths safely', () => {
  const root = mkdtempSync(join(tmpdir(), 'rsi-hosts-'))
  try {
    const repo = join(root, 'repo')
    const kimiCodeHome = join(root, 'kimi-code')
    const kimiHome = join(root, 'kimi')
    const claudeHome = join(root, 'claude')
    const agHome = join(root, 'antigravity')
    const codexHome = join(root, 'codex')
    mkdirSync(repo, { recursive: true })
    const realRepo = realpathSync(repo)
    const nowMs = Date.now()

    // 1. Kimi Code session
    const kSess = join(kimiCodeHome, 'sessions', 'wd1', 'ks-1')
    mkdirSync(join(kSess, 'agents', 'main'), { recursive: true })
    writeFileSync(join(kSess, 'state.json'), JSON.stringify({ id: 'ks-1', cwd: realRepo, title: 'Kimi Task' }), 'utf8')
    writeFileSync(join(kSess, 'agents', 'main', 'wire.jsonl'), '{}\n', 'utf8')

    // 2. Claude Code session
    const encoded = realRepo.replace(/[/.]/g, '-')
    const cProj = join(claudeHome, 'projects', encoded)
    mkdirSync(cProj, { recursive: true })
    writeFileSync(
      join(cProj, 'cs-1.jsonl'),
      `${JSON.stringify({ sessionId: 'cs-1', cwd: realRepo, type: 'user', message: { content: 'Claude Task' }, timestamp: nowMs })}\n`,
      'utf8',
    )

    // 3. Antigravity summary sqlite
    mkdirSync(agHome, { recursive: true })
    const agDb = new DatabaseSync(join(agHome, 'conversation_summaries.db'))
    try {
      agDb.exec(
        'CREATE TABLE conversation_summaries (conversation_id TEXT, title TEXT, preview TEXT, step_count INTEGER, last_modified_time INTEGER, workspace_uris TEXT, status TEXT, agent_name TEXT, not_fully_idle INTEGER, killed INTEGER)',
      )
      agDb
        .prepare('INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run('ag-1', 'AGY Active Task', 'preview', 5, nowMs, JSON.stringify([`file://${realRepo}`]), 'RUNNING', 'Antigravity', 1, 0)
    } finally {
      agDb.close()
    }

    // 4. Codex session jsonl
    const cxDir = join(codexHome, 'sessions', '2026', '12', '07')
    mkdirSync(cxDir, { recursive: true })
    writeFileSync(
      join(cxDir, 'rollout-1.jsonl'),
      `${JSON.stringify({ type: 'session_meta', timestamp: new Date(nowMs - 60_000).toISOString(), payload: { id: 'cx-1', cwd: realRepo, title: 'Codex Task' } })}\n`,
      'utf8',
    )

    const scan = scanHostsForRepo(realRepo, 'claude', {
      nowMs,
      homes: { kimiCodeHome, kimiHome, claudeHome, antigravityHome: agHome, codexHome },
    })
    assert.equal(scan.byHost.kimi.length, 1)
    assert.equal(scan.byHost.claude.length, 1)
    assert.equal(scan.byHost.antigravity.length, 1)
    assert.equal(scan.byHost.codex.length, 1)
    assert.equal(scan.selectedHost, 'claude')
    assert.equal(scan.selectedSession?.sessionId, 'cs-1')
    assert.equal(scan.selectedSession?.workspaceMatch, 'exact')

    // Missing homes never throw or block
    const emptyScan = scanHostsForRepo(realRepo, 'auto', {
      nowMs,
      homes: {
        kimiCodeHome: join(root, 'missing1'),
        kimiHome: join(root, 'missing2'),
        claudeHome: join(root, 'missing3'),
        antigravityHome: join(root, 'missing4'),
        codexHome: join(root, 'missing5'),
      },
    })
    assert.equal(emptyScan.sessions.length, 0)
    assert.equal(emptyScan.selectedHost, null)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('watch-daily persists 0600 JSONL, handles malformed lines, and computes 7d rolling + bundle_sha256 deltas', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rsi-daily-'))
  try {
    const todayMs = Date.now()
    const yesterdayMs = todayMs - 86_400_000
    const oldMs = todayMs - 10 * 86_400_000

    appendDailyMetricsSample(dir, {
      sessionId: 's-old',
      repoRoot: '/tmp/r1',
      updatedAt: oldMs,
      bundle_sha256: 'sha-old',
      tokens: 50_000,
      passCount: 1,
      failCount: 2,
    })
    appendDailyMetricsSample(dir, {
      sessionId: 's-base',
      repoRoot: '/tmp/r1',
      updatedAt: yesterdayMs,
      bundle_sha256: 'sha-base-1111',
      tokenBreakdown: { inputUncached: 20_000, inputCacheRead: 80_000, inputCacheCreation: 0, outputTokens: 2_000, totalTokens: 102_000 },
      calls: 12,
      turnsTotal: 4,
      passCount: 2,
      failCount: 1,
      unverifiableCount: 0,
      aiFastCalls: 1,
    })
    // Upsert same sessionId on same day/bundle should replace rather than double-count
    appendDailyMetricsSample(dir, {
      sessionId: 's-cand',
      repoRoot: '/tmp/r2',
      updatedAt: todayMs,
      bundle_sha256: 'sha-cand-2222',
      tokenBreakdown: { inputUncached: 10_000, inputCacheRead: 90_000, inputCacheCreation: 0, outputTokens: 1_000, totalTokens: 101_000 },
      calls: 8,
      turnsTotal: 3,
      passCount: 3,
      failCount: 0,
      unverifiableCount: 1,
      aiDeepCalls: 1,
    })
    appendDailyMetricsSample(dir, {
      sessionId: 's-cand',
      repoRoot: '/tmp/r2',
      updatedAt: todayMs,
      bundle_sha256: 'sha-cand-2222',
      tokenBreakdown: { inputUncached: 10_000, inputCacheRead: 90_000, inputCacheCreation: 0, outputTokens: 1_500, totalTokens: 101_500 },
      calls: 9,
      turnsTotal: 3,
      passCount: 3,
      failCount: 0,
      unverifiableCount: 1,
      aiDeepCalls: 1,
    })

    const filePath = resolveDailyMetricsPath(dir)
    const mode = statSync(filePath).mode & 0o777
    assert.equal(mode, 0o600)

    // Inject malformed JSONL and blank lines
    appendFileSync(filePath, '\n{not-valid-json\n{"day":"bad"}\n', 'utf8')

    const recent = loadDailyMetrics(dir, 7)
    assert.equal(recent.length, 2)
    const trend = summarizeDailyMetrics(recent)
    assert.equal(trend.rolling7d.tokens, 203_500)
    assert.equal(trend.rolling7d.passCount, 5)
    assert.equal(trend.rolling7d.failCount, 1)
    assert.equal(trend.rolling7d.unverifiableCount, 1)
    assert.equal(trend.rolling7d.repoCount, 2)
    assert.equal(trend.cohorts.length, 2)
    assert.equal(trend.comparisons.length, 1)
    assert.equal(trend.comparisons[0].baselineBundle, 'sha-base-1111')
    assert.equal(trend.comparisons[0].candidateBundle, 'sha-cand-2222')
    assert.equal(trend.comparisons[0].tokensDelta, -500)
    assert.ok(trend.comparisons[0].passRateDelta > 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('watch-model and watch-kimi enforce tri-state AgentEvidenceState, neutral unverifiable gates, and stale child detection', () => {
  const t0 = 1_796_630_000_000
  const engine = new WatchEngine({ sessionId: 's-tri', host: 'kimi-code', repoRoot: '/tmp/demo', childStaleMs: 10_000, delegationMissingMs: 5_000 })
  assert.equal(engine.getSnapshot(t0).agentState, 'idle')

  // Fresh turn -> verified_working
  for (const ev of parseKimiWireLine(JSON.stringify({ type: 'turn.prompt', turnId: '1', time: t0, origin: { kind: 'user' }, input: 'implement feature' }))) {
    engine.ingest(ev)
  }
  assert.equal(engine.getSnapshot(t0 + 100).agentState, 'verified_working')

  // ask_question -> waiting_user with waitEvidence
  for (const ev of parseKimiWireLine(
    JSON.stringify({ type: 'context.append_loop_event', time: t0 + 200, event: { type: 'tool.call', turnId: '1', toolName: 'ask_question', arguments: { question: 'Approve schema?' } } }),
  )) {
    engine.ingest(ev)
  }
  let snap = engine.getSnapshot(t0 + 600)
  assert.equal(snap.agentState, 'waiting_user')
  assert.equal(snap.waitEvidence?.source, 'ask_question')
  assert.equal(snap.waitEvidence?.target, 'user')

  // subagent_run -> monitoring_child, then missing_child_evidence -> unverifiable
  for (const ev of parseKimiWireLine(
    JSON.stringify({ type: 'context.append_loop_event', time: t0 + 1000, event: { type: 'tool.call', turnId: '1', toolName: 'subagent_run', arguments: { target: 'rev-seat-1' } } }),
  )) {
    engine.ingest(ev)
  }
  snap = engine.getSnapshot(t0 + 2000)
  assert.equal(snap.agentState, 'monitoring_child')
  assert.equal(snap.waitEvidence?.target, 'rev-seat-1')

  snap = engine.getSnapshot(t0 + 7000)
  assert.equal(snap.agentState, 'unverifiable')
  assert.equal(snap.waitEvidence?.source, 'missing_child_evidence')

  // Fresh child heartbeat restores monitoring_child; unchanged re-emit must not mask staleness
  engine.ingest({ type: 'subagent.update', ts: t0 + 8000, agentId: 'rev-seat-1', profileName: 'rsi-reviewer', status: 'running', bytes: 2048 })
  assert.equal(engine.getSnapshot(t0 + 9000).agentState, 'monitoring_child')
  engine.ingest({ type: 'subagent.update', ts: t0 + 8000, agentId: 'rev-seat-1', profileName: 'rsi-reviewer', status: 'running', bytes: 2048 })
  snap = engine.getSnapshot(t0 + 20_000)
  assert.equal(snap.agentState, 'unverifiable')
  assert.equal(snap.waitEvidence?.source, 'stale_child_heartbeat')
  assert.equal(engine.buildAiDigest('all', t0 + 20_000).agentState, 'unverifiable')

  // Neutral unverifiable gate handling
  engine.ingest({ type: 'tool.call', ts: t0 + 20_500, turnId: '1', step: 2, toolName: 'Edit', category: 'code', summary: 'a.ts', isWrite: true })
  engine.ingest({ type: 'tool.call', ts: t0 + 20_600, turnId: '1', step: 3, toolName: 'mcp__desktop_browser__run', category: 'l4_browser', summary: 'snapshot' })
  // No repo.snapshot -> pre_commit is unverifiable; stale reviewer -> pre_claim is unverifiable
  snap = engine.getSnapshot(t0 + 21_000)
  const preClaim = snap.auditorChecks.find(c => c.stage === 'pre_claim')
  const preCommit = snap.auditorChecks.find(c => c.stage === 'pre_commit')
  assert.equal(preClaim?.status, 'unverifiable')
  assert.equal(preCommit?.status, 'unverifiable')
  assert.equal(gateStatusLabel('unverifiable', 'en'), 'unverifiable')
  const sum = summarizeGateChecks(snap.auditorChecks)
  assert.equal(sum.unverifiable, 2)

  const derived = deriveKimiAgentEvidence(parseKimiWireLine(JSON.stringify({ type: 'turn.ended', turnId: '1', time: t0, reason: 'waiting_user' })), t0 + 100)
  assert.equal(derived.agentState, 'waiting_user')
})

test('dsh-plugin validates DispatchRecord SHA/seat authority and escalates sleep_poll >= 3 via wakeup', async () => {
  const handlers = new Map<string, Array<(...args: unknown[]) => void>>()
  const wakeCalls: Array<{ channel: 'steer' | 'followup'; msg: unknown }> = []
  const mockCtx = {
    on(event: string, fn: (...args: unknown[]) => void) {
      const arr = handlers.get(event) ?? []
      arr.push(fn)
      handlers.set(event, arr)
      return () => {
        handlers.set(event, (handlers.get(event) ?? []).filter(item => item !== fn))
      }
    },
    agents: {
      get(id: string) {
        if (id !== 'coordinator') return undefined
        return {
          steer(msg: unknown) {
            wakeCalls.push({ channel: 'steer', msg })
          },
          followup(msg: unknown) {
            wakeCalls.push({ channel: 'followup', msg })
          },
        }
      },
    },
  }

  const svc = applyDshPlugin(mockCtx, { repoRoot: '/tmp/dsh-auth', sessionId: 'task-1' })
  const issued = svc.issueDispatch({
    taskId: 'task-1',
    dispatchId: 'disp-1',
    candidateSha: 'sha-111',
    seatId: 'seat-a',
  })
  assert.equal(issued.record.status, 'active')
  assert.equal(issued.message.type, 'dispatch')

  // Reject stale SHA, mismatched seat, unknown dispatch
  const badSha = svc.validateReceipt({ dispatchId: 'disp-1', taskId: 'task-1', candidateSha: 'sha-old', seatId: 'seat-a' })
  assert.equal(badSha.accepted, false)
  if (!badSha.accepted) assert.equal(badSha.reason, 'stale_candidate_sha')

  const badSeat = svc.validateReceipt({ dispatchId: 'disp-1', taskId: 'task-1', candidateSha: 'sha-111', seatId: 'seat-wrong' })
  assert.equal(badSeat.accepted, false)
  if (!badSeat.accepted) assert.equal(badSeat.reason, 'mismatched_seat')

  const badId = svc.validateReceipt({ dispatchId: 'disp-unknown', taskId: 'task-1', candidateSha: 'sha-111', seatId: 'seat-a' })
  assert.equal(badId.accepted, false)
  if (!badId.accepted) assert.equal(badId.reason, 'unknown_dispatch')

  // Accept valid receipt and notify coordinator
  const okRes = svc.validateReceipt({ dispatchId: 'disp-1', taskId: 'task-1', candidateSha: 'sha-111', seatId: 'seat-a', verdict: 'pass' }, { notify: true })
  assert.equal(okRes.accepted, true)
  await Promise.resolve()
  assert.ok(wakeCalls.some(w => w.channel === 'followup'))

  // Sleep-poll >= 3 escalates with reason 'sleep_poll_escalation'
  assert.equal(svc.recordSleepPollTick({ taskId: 'task-1', dispatchId: 'disp-1' }).justEscalated, false)
  assert.equal(svc.recordSleepPollTick({ taskId: 'task-1', dispatchId: 'disp-1' }).justEscalated, false)
  const third = svc.recordSleepPollTick({ taskId: 'task-1', dispatchId: 'disp-1' })
  assert.equal(third.justEscalated, true)
  assert.equal(third.escalationMessage?.payload.reason, 'sleep_poll_escalation')
  await third.wakeup
  assert.ok(wakeCalls.some(w => w.channel === 'steer'))

  // Progress resets consecutive sleep_poll counter
  svc.recordVerifiableProgress({ taskId: 'task-1', dispatchId: 'disp-1' })
  assert.equal(svc.sleepPollTracker.getState('task-1', 'disp-1')?.consecutiveSleepPolls, 0)
  svc.dispose()
})

test('watch-tui renders tri-state/multi-host/7d cohort views in zh/en and watch CLI respects --no-persist and --scan-hosts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rsi-cli-e2e-'))
  try {
    const t0 = 1_796_630_000_000
    const engine = new WatchEngine({ sessionId: 's-tui-v3', host: 'kimi-code', repoRoot: dir, childStaleMs: 5_000 })
    engine.ingest({ type: 'turn.start', ts: t0, turnId: '1', source: 'user', summary: 'test views' })
    engine.ingest({ type: 'tool.call', ts: t0 + 500, turnId: '1', step: 1, toolName: 'Edit', category: 'code', summary: 'x.ts', isWrite: true })
    engine.ingest({ type: 'subagent.update', ts: t0 + 1000, agentId: 'rev-1', profileName: 'rsi-reviewer', status: 'running', bytes: 512 })
    const snap = engine.getSnapshot(t0 + 10_000)
    assert.equal(snap.agentState, 'unverifiable')

    const dailyDir = join(dir, 'daily')
    appendDailyMetricsSample(dailyDir, { sessionId: 'b1', updatedAt: t0 - 86_400_000, bundle_sha256: 'base1234', tokens: 20_000, passCount: 1, failCount: 1 })
    appendDailyMetricsSample(dailyDir, { sessionId: 'c1', updatedAt: t0, bundle_sha256: 'cand5678', tokens: 15_000, passCount: 2, failCount: 0 })
    const dailyTrend = summarizeDailyMetrics(loadDailyMetrics(dailyDir, 7))
    const hostScan = scanHostsForRepo(dir, 'auto', {
      homes: {
        kimiCodeHome: join(dir, 'no-k1'),
        kimiHome: join(dir, 'no-k2'),
        claudeHome: join(dir, 'no-c'),
        antigravityHome: join(dir, 'no-a'),
        codexHome: join(dir, 'no-x'),
      },
    })

    for (const view of ['ops', 'cost', 'retro'] as const) {
      for (const lang of ['zh', 'en'] as const) {
        const frame = renderTuiFrame(snap, { cols: 106, rows: 44, animate: false, animTick: 0, compactView: 'overview', view, lang, hostScan, dailyTrend })
        const clean = stripAnsi(frame)
        for (const line of frame.split('\n')) assert.ok(displayWidth(line) <= 106)
        if (view === 'ops') {
          assert.ok(clean.includes('[??]'), 'expected neutral [??] gate icon for unverifiable')
          assert.ok(clean.includes(lang === 'en' ? '[UNVERIF]' : '[不可验]'))
        } else if (view === 'cost') {
          assert.ok(clean.includes(lang === 'en' ? '7d Rolling' : '7日滚动'))
          assert.ok(clean.includes('base123->cand567'))
          assert.ok(clean.includes('kimi:0'))
        } else {
          assert.ok(clean.includes(lang === 'en' ? '7d Cohort' : '7日队列'))
        }
        if (lang === 'en') {
          assert.equal(/[\u4e00-\u9fff]/.test(clean), false, `unexpected Chinese in en mode for view=${view}`)
        }
      }
    }

    // CLI --no-persist must not create daily-metrics.jsonl or rsi-watch-latest.json
    const wire = join(dir, 'wire.jsonl')
    writeFileSync(
      wire,
      `${JSON.stringify({ type: 'turn.prompt', turnId: '1', time: Date.now(), origin: { kind: 'user' }, input: 'hello cli' })}\n`,
      'utf8',
    )
    const cliNoPersistDir = join(dir, 'cli-no-persist')
    const outNoPersist = execFileSync(
      'node',
      ['runtime/watch.mts', '--repo', dir, '--session', wire, '--json', '--scan-hosts', '--no-persist', '--daily-dir', cliNoPersistDir],
      { cwd: join(import.meta.dirname, '..'), encoding: 'utf8' },
    )
    const parsedNoPersist = JSON.parse(outNoPersist) as Record<string, unknown>
    assert.equal(parsedNoPersist.ok, true)
    assert.equal(parsedNoPersist.cachePath, null)
    assert.equal(parsedNoPersist.agentState, 'verified_working')
    assert.ok(parsedNoPersist.hostScan)
    assert.ok(parsedNoPersist.dailyTrend)
    assert.equal(existsSync(resolveDailyMetricsPath(cliNoPersistDir)), false)
    assert.equal(existsSync(join(dir, '.rsi-watch-latest.json')), false)

    // Without --no-persist, CLI persists daily-metrics.jsonl and snapshot cache
    const cliPersistDir = join(dir, 'cli-persist')
    const outPersist = execFileSync(
      'node',
      ['runtime/watch.mts', '--repo', dir, '--session', wire, '--json', '--scan-hosts', '--daily-dir', cliPersistDir],
      { cwd: join(import.meta.dirname, '..'), encoding: 'utf8' },
    )
    const parsedPersist = JSON.parse(outPersist) as Record<string, unknown>
    assert.equal(parsedPersist.ok, true)
    assert.ok(parsedPersist.cachePath)
    assert.equal(existsSync(resolveDailyMetricsPath(cliPersistDir)), true)
    assert.equal(existsSync(join(dir, '.rsi-watch-latest.json')), true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('watch-web serves Control Tower HTML, JSON state, interactive actions, and SSE stream', async () => {
  const engine = new WatchEngine({ sessionId: 'web-s1', sessionTitle: 'Web Console Demo', host: 'kimi-code', repoRoot: '/tmp/web-demo' })
  engine.ingest({ type: 'turn.start', ts: 1_796_630_000_000, turnId: '1', source: 'user', summary: 'web test' })
  engine.ingest({ type: 'tool.call', ts: 1_796_630_001_000, turnId: '1', step: 1, toolName: 'Edit', category: 'code', summary: 'watch-web.mts', isWrite: true })

  let lang: 'zh' | 'en' = 'zh'
  let windowScope: 'current_task' | 'last_30m' | 'all' = 'all'
  let paused = false

  const handle = await startWatchWebServer({
    host: '127.0.0.1',
    port: 0,
    getState: () => {
      const snapshot = engine.getSnapshot(1_796_630_005_000, windowScope)
      return {
        snapshot,
        hostScan: null,
        dailyTrend: null,
        healthScore: computeWebHealthScore(snapshot),
        ui: {
          lang,
          windowScope,
          aiEnabled: false,
          aiPending: false,
          paused,
          statusNotice: '',
          updatedAtIso: new Date(1_796_630_005_000).toISOString(),
        },
      }
    },
    onAction: (req) => {
      if (req.action === 'set_lang' && (req.value === 'zh' || req.value === 'en')) {
        lang = req.value
        return { ok: true }
      }
      if (req.action === 'cycle_window') {
        windowScope = windowScope === 'all' ? 'current_task' : 'all'
        return { ok: true }
      }
      if (req.action === 'toggle_pause') {
        paused = !paused
        return { ok: true }
      }
      return { ok: false, error: 'unsupported' }
    },
  })

  try {
    const htmlRes = await fetch(`${handle.url}/`)
    assert.equal(htmlRes.status, 200)
    const html = await htmlRes.text()
    assert.match(html, /<meta name="color-scheme" content="dark">/)
    assert.match(html, /<dialog id="inspector" closedby="any"/)
    assert.match(html, /id="dna-canvas"/)
    assert.match(html, /id="btn-replay"/)
    assert.match(html, /id="replay-bar"/)
    assert.match(html, /id="tab-dials"/)
    assert.match(html, /id="tab-intake"/)
    assert.match(html, /id="tab-attr"/)
    assert.match(html, /startViewTransition/)
    const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/)
    assert.ok(scriptMatch)
    new Function(scriptMatch[1])

    const stateRes = await fetch(`${handle.url}/api/state`)
    assert.equal(stateRes.status, 200)
    const stateJson = (await stateRes.json()) as { snapshot: { sessionId: string }; healthScore: number; ui: { lang: string } }
    assert.equal(stateJson.snapshot.sessionId, 'web-s1')
    assert.equal(typeof stateJson.healthScore, 'number')
    assert.equal(stateJson.ui.lang, 'zh')

    const actRes = await fetch(`${handle.url}/api/action`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'set_lang', value: 'en' }),
    })
    assert.equal(actRes.status, 200)
    const actJson = (await actRes.json()) as { ok: boolean; state: { ui: { lang: string } } }
    assert.equal(actJson.ok, true)
    assert.equal(actJson.state.ui.lang, 'en')

    // Verify SSE stream delivers an initial state event
    const ac = new AbortController()
    const sseRes = await fetch(`${handle.url}/api/events`, { signal: ac.signal })
    assert.equal(sseRes.status, 200)
    assert.match(sseRes.headers.get('content-type') ?? '', /text\/event-stream/)
    const reader = sseRes.body?.getReader()
    assert.ok(reader)
    const firstChunk = await reader.read()
    ac.abort()
    const text = new TextDecoder().decode(firstChunk.value)
    assert.match(text, /event: state/)
    assert.match(text, /"sessionId":"web-s1"/)
  } finally {
    await handle.close()
  }
})

test('GenericHostFollower tails Antigravity, Claude, and Codex transcripts incrementally without duplicates', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rsi-host-follow-'))
  try {
    // 1. Antigravity transcript.jsonl
    const agyLog = join(dir, 'agy-transcript.jsonl')
    writeFileSync(
      agyLog,
      [
        JSON.stringify({
          type: 'USER_INPUT',
          source: 'USER_EXPLICIT',
          created_at: '2026-12-09T04:50:00Z',
          content: '<USER_REQUEST>\nFix SSE live progress\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nignore\n</ADDITIONAL_METADATA>',
        }),
        JSON.stringify({
          type: 'PLANNER_RESPONSE',
          created_at: '2026-12-09T04:50:05Z',
          model: 'gemini-4-neon-high',
          input_tokens: 12000,
          cache_read_tokens: 8000,
          output_tokens: 350,
          tool_calls: [{ name: 'edit_file', args: { Path: join(dir, 'app.mts') } }],
        }),
      ].join('\n') + '\n',
      'utf8',
    )
    const agyEngine = new WatchEngine({ sessionId: 'agy-1', host: 'antigravity', repoRoot: dir })
    const agyFollower = new GenericHostFollower(
      {
        host: 'antigravity',
        sessionId: 'agy-1',
        updatedAtIso: '2026-12-09T04:50:05Z',
        updatedAtMs: Date.now(),
        status: 'active',
        title: 'Fix SSE',
        workspaceMatch: 'exact',
        workspacePath: dir,
        rawPath: agyLog,
        active: true,
      },
      agyEngine,
      dir,
    )
    const r1 = agyFollower.poll(true)
    assert.ok(r1.newEvents >= 5)
    let snap = agyEngine.getSnapshot()
    assert.equal(snap.model, 'gemini-4-neon-high')
    assert.equal(snap.turnsTotal, 1)
    assert.equal(snap.toolCallsTotal, 1)
    assert.equal(snap.tokenBreakdown.totalTokens, 20350)
    assert.ok(snap.logs.length >= 2)

    appendFileSync(
      agyLog,
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-09T04:50:12Z',
        model: 'gemini-4-neon-high',
        input_tokens: 1500,
        cache_read_tokens: 18500,
        output_tokens: 200,
        tool_calls: [{ name: 'run_command', args: { CommandLine: 'node --test runtime/test_watch.mts' } }],
      }) + '\n',
      'utf8',
    )
    const r2 = agyFollower.poll(false)
    assert.ok(r2.newEvents >= 3)
    snap = agyEngine.getSnapshot()
    assert.equal(snap.toolCallsTotal, 2)
    assert.equal(snap.testRuns, 1)
    assert.equal(snap.tokenBreakdown.totalTokens, 40550)

    // 2. Claude JSONL
    const claudeLog = join(dir, 'claude.jsonl')
    writeFileSync(
      claudeLog,
      [
        JSON.stringify({ type: 'user', timestamp: '2026-12-09T04:51:00Z', message: { role: 'user', content: 'Run tests' } }),
        JSON.stringify({
          type: 'assistant',
          timestamp: '2026-12-09T04:51:03Z',
          message: {
            model: 'claude-sonnet-5',
            usage: { input_tokens: 500, cache_read_input_tokens: 2500, cache_creation_input_tokens: 100, output_tokens: 120 },
            content: [{ type: 'tool_use', name: 'bash', input: { command: 'pytest -q' } }],
          },
        }),
      ].join('\n') + '\n',
      'utf8',
    )
    const claudeEngine = new WatchEngine({ sessionId: 'cl-1', host: 'claude', repoRoot: dir })
    const claudeFollower = new GenericHostFollower(
      {
        host: 'claude',
        sessionId: 'cl-1',
        updatedAtIso: '2026-12-09T04:51:03Z',
        updatedAtMs: Date.now(),
        status: 'active',
        title: 'Run tests',
        workspaceMatch: 'exact',
        workspacePath: dir,
        rawPath: claudeLog,
        active: true,
      },
      claudeEngine,
      dir,
    )
    claudeFollower.poll(true)
    const claudeSnap = claudeEngine.getSnapshot()
    assert.equal(claudeSnap.model, 'claude-sonnet-5')
    assert.equal(claudeSnap.toolCallsTotal, 1)
    assert.equal(claudeSnap.testRuns, 1)
    assert.equal(claudeSnap.tokenBreakdown.totalTokens, 3220)

    // 3. Codex rollout JSONL
    const codexLog = join(dir, 'rollout-1.jsonl')
    writeFileSync(
      codexLog,
      [
        JSON.stringify({ type: 'turn_context', timestamp: '2026-12-09T04:52:00Z', payload: { model: 'gpt-5-codex' } }),
        JSON.stringify({ type: 'event_msg', timestamp: '2026-12-09T04:52:01Z', payload: { type: 'task_started' } }),
        JSON.stringify({
          type: 'response_item',
          timestamp: '2026-12-09T04:52:02Z',
          payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Inspect patch' }] },
        }),
        JSON.stringify({
          type: 'response_item',
          timestamp: '2026-12-09T04:52:04Z',
          payload: { type: 'custom_tool_call', name: 'exec', input: 'vitest run' },
        }),
        JSON.stringify({
          type: 'token_usage_record',
          timestamp: '2026-12-09T04:52:05Z',
          payload: { usage: { input_tokens: 4000, cached_input_tokens: 2000, cache_write_input_tokens: 0, output_tokens: 250 } },
        }),
      ].join('\n') + '\n',
      'utf8',
    )
    const codexEngine = new WatchEngine({ sessionId: 'cx-1', host: 'codex', repoRoot: dir })
    const codexFollower = new GenericHostFollower(
      {
        host: 'codex',
        sessionId: 'cx-1',
        updatedAtIso: '2026-12-09T04:52:05Z',
        updatedAtMs: Date.now(),
        status: 'active',
        title: 'Inspect patch',
        workspaceMatch: 'exact',
        workspacePath: dir,
        rawPath: codexLog,
        active: true,
      },
      codexEngine,
      dir,
    )
    codexFollower.poll(true)
    const codexSnap = codexEngine.getSnapshot()
    assert.equal(codexSnap.model, 'gpt-5-codex')
    assert.equal(codexSnap.toolCallsTotal, 1)
    assert.equal(codexSnap.testRuns, 1)
    assert.equal(codexSnap.tokenBreakdown.totalTokens, 6250)

    const replayEvents = codexFollower.loadAllForReplay()
    assert.ok(replayEvents.length >= 4)
    assert.ok(replayEvents.some((ev) => ev.type === 'tool.call'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('watch-magpie parses sessions, quota, usage CSV safely and enriches MultiHostScanResult', () => {
  const sessions = parseMagpieSessionsJson(
    JSON.stringify([
      {
        agent: 'antigravity',
        id: 's-agy-1',
        cwd: '/tmp/repo',
        title: 'Audit sk-secret123456789 token',
        start: '2026-12-09T04:00:00Z',
        last: '2026-12-09T05:00:00Z',
        input: 10000,
        output: 500,
        cache_read: 90000,
        cache_write: 0,
        cost: 12.34,
        path: '~/.gemini/antigravity/conversations/s-agy-1.db',
        models: [{ model: 'gemini-4-neon', input: 10000, output: 500, cache_read: 90000, cache_write: 0, cost: 12.34, priced: true }],
      },
    ]),
  )
  assert.equal(sessions.length, 1)
  assert.equal(sessions[0].host, 'antigravity')
  assert.equal(sessions[0].costUsd, 12.34)
  assert.doesNotMatch(sessions[0].title, /secret123456789/)
  assert.match(sessions[0].title, /sk-secr\*\*\*\*/)

  const quotas = parseMagpieQuotaJson(
    JSON.stringify([
      {
        provider: 'codex',
        name: 'ChatGPT',
        plan: 'pro',
        user: 'private-email@example.com',
        windows: [{ name: '7 days', used: 88, remaining: 12, resetsAt: '2026-12-10T15:00:00Z', holds: { cost: 420.5, routed: { calls: 120, tokens: 500000, cacheRead: 900000, cost: 420.5 } } }],
      },
    ]),
  )
  assert.equal(quotas.length, 1)
  assert.equal(quotas[0].usedPct, 88)
  assert.equal(quotas[0].remainingPct, 12)
  assert.equal(JSON.stringify(quotas).includes('private-email@example.com'), false)

  const usageCsv = [
    'time,agent,model,served_model,swapped,input_tokens,output_tokens,cache_read_tokens,reasoning_tokens,cost_usd,duration_ms,ttft_ms,error,session,tries,handed_on',
    '2026-12-09T05:00:00Z,antigravity,gemini-4-neon,gemini-4-neon,false,2000,300,50000,120,0.45,4000,1200,false,s-agy-1,1,false',
    '2026-12-09T05:01:00Z,codex,gpt-5,gpt-5-mini,true,4000,500,10000,80,1.05,8000,3600,true,other-sess,2,true',
  ].join('\n')
  const usage = parseMagpieUsageCsv(usageCsv, 's-agy-1')
  assert.ok(usage)
  assert.equal(usage.requestCount, 2)
  assert.equal(Math.round(usage.totalCostUsd * 100), 150)
  assert.equal(usage.avgTtftMs, 2400)
  assert.equal(usage.p95TtftMs, 3600)
  assert.equal(usage.swappedCount, 1)
  assert.equal(usage.retryCount, 1)
  assert.equal(usage.errorCount, 1)
  assert.equal(usage.reasoningTokens, 200)
  assert.equal(usage.sessionRequests, 1)
  assert.equal(Math.round(usage.sessionCostUsd * 100), 45)

  const merged = mergeMagpieSessionsIntoHostScan(
    {
      repoRoot: '/tmp/repo',
      preferredHost: 'auto',
      selectedHost: null,
      selectedSession: null,
      sessions: [],
      byHost: { kimi: [], claude: [], antigravity: [], codex: [] },
      diagnostics: [],
      scannedAtIso: '2026-12-09T05:00:00Z',
    },
    sessions,
    Date.parse('2026-12-09T05:01:00Z'),
  )
  assert.equal(merged.sessions.length, 1)
  assert.equal(merged.sessions[0].costUsd, 12.34)
  assert.equal(merged.sessions[0].source, 'magpie')
  assert.equal(merged.byHost.antigravity.length, 1)

  const localSession = {
    host: 'antigravity' as const,
    sessionId: 's-agy-1',
    cwd: '/tmp/repo',
    logPath: '/tmp/repo/s-agy-1.jsonl',
    label: 'local title',
    model: 'gemini-4-neon-medium',
    active: true,
    updatedAtMs: Date.parse('2026-12-09T05:00:30Z'),
    updatedAtIso: '2026-12-09T05:00:30.000Z',
    status: 'active' as const,
    title: 'local title',
    workspaceMatch: 'exact' as const,
    rawPath: '/tmp/repo/s-agy-1.jsonl',
  }
  const enriched = mergeMagpieSessionsIntoHostScan(
    {
      repoRoot: '/tmp/repo',
      preferredHost: 'auto',
      selectedHost: 'antigravity',
      selectedSession: localSession,
      sessions: [localSession],
      byHost: { kimi: [], claude: [], antigravity: [localSession], codex: [] },
      diagnostics: [],
      scannedAtIso: '2026-12-09T05:00:30Z',
    },
    sessions,
    Date.parse('2026-12-09T05:01:00Z'),
  )
  assert.equal(enriched.sessions.length, 1)
  assert.equal(enriched.sessions[0].model, 'gemini-4-neon-medium')
  assert.equal(enriched.sessions[0].costUsd, 12.34)
  assert.equal(enriched.selectedSession?.model, 'gemini-4-neon-medium')
  assert.equal(enriched.selectedSession?.costUsd, 12.34)
})

test('WatchEngine tracks compaction amnesia risk, coord_poll governance tax, and filters benign SSH restart probes', () => {
  const engine = new WatchEngine({ sessionId: 's-comp', host: 'antigravity', repoRoot: '/tmp/demo' })
  const t0 = 1_796_800_000_000

  // Compaction cycle 1: 30k -> 540k -> 40k
  engine.ingest({ type: 'context.tokens', ts: t0, agentId: 'main', tokens: 30_000 })
  engine.ingest({ type: 'context.tokens', ts: t0 + 1000, agentId: 'main', tokens: 540_000 })
  engine.ingest({ type: 'context.tokens', ts: t0 + 2000, agentId: 'main', tokens: 40_000 })

  // Compaction cycle 2: 510k -> 42k
  engine.ingest({ type: 'context.tokens', ts: t0 + 3000, agentId: 'main', tokens: 510_000 })
  engine.ingest({ type: 'context.tokens', ts: t0 + 4000, agentId: 'main', tokens: 42_000 })

  // Benign SSH restart probe should NOT be classified as sleep_poll
  const ctx = { turnSeq: 1, stepSeq: 0 }
  const benignParsed = parseHostTranscriptLine(
    'antigravity',
    JSON.stringify({
      type: 'PLANNER_RESPONSE',
      created_at: new Date(t0 + 5000).toISOString(),
      tool_calls: [
        {
          name: 'run_command',
          args: {
            CommandLine: "ssh staging 'pkill -f uvicorn && sleep 2 && curl -fsS http://127.0.0.1:8000/healthz'",
          },
        },
      ],
    }),
    ctx,
  )
  for (const ev of benignParsed.events) engine.ingest(ev)

  // 15 swarm status polls -> coord_poll category -> coord_status_polling alert & governanceTaxPct impact
  for (let i = 0; i < 15; i++) {
    const pollParsed = parseHostTranscriptLine(
      'antigravity',
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        created_at: new Date(t0 + 6000 + i * 100).toISOString(),
        tool_calls: [{ name: 'swarm', args: { action: 'status' } }],
      }),
      ctx,
    )
    for (const ev of pollParsed.events) engine.ingest(ev)
  }

  const snap = engine.getSnapshot(t0 + 10_000)
  assert.equal(snap.sleepPollCalls, 0)
  assert.equal(snap.startContextTokens, 30_000)
  assert.equal(snap.peakContextTokens, 540_000)
  assert.equal(snap.compactionCount, 2)
  assert.equal(snap.coordPollCalls, 15)
  assert.ok(snap.gauges.governanceTaxPct >= 80)
  assert.ok(snap.alerts.some(a => a.code === 'compaction_amnesia_risk'))
  assert.ok(snap.alerts.some(a => a.code === 'coord_status_polling'))
})
