import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { runBestOfKCycle } from './autopilot.mts'
import { DeliveryProfileStore, resolveDeliveryProfilePath } from './delivery-profile.mts'
import { resolveDialsPath } from './dials.mts'
import { resolveBacklogPath, resolveIntentPath } from './intake.mts'
import { CompoundMemoryStore } from './memory.mts'
import { WatchEngine } from './watch-model.mts'
import { WATCH_WEB_CLIENT_JS } from './watch-web-client.mts'
import { WATCH_WEB_CSS } from './watch-web-styles.mts'
import { computeWebHealthScore, renderWatchWebHtml, startWatchWebServer } from './watch-web.mts'

function makeTempDir(prefix: string): string {
  return realpathSync(mkdtempSync(join(tmpdir(), prefix)))
}

function initGitRepo(dir: string): string {
  execFileSync('git', ['init'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: dir, stdio: 'ignore' })
  mkdirSync(join(dir, 'src'), { recursive: true })
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'demo-web-test', scripts: { test: 'node -e "process.exit(0)"' } }), 'utf8')
  writeFileSync(join(dir, 'src', 'app.mjs'), 'export const version = 1\n', 'utf8')
  execFileSync('git', ['add', '-A'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, stdio: 'ignore' })
  return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim()
}

async function readSseUntil(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  predicate: (accumulated: string) => boolean,
  timeoutMs = 3000,
): Promise<string> {
  const decoder = new TextDecoder()
  let buffer = ''
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const remaining = Math.max(10, deadline - Date.now())
    const result = await Promise.race([
      reader.read(),
      new Promise<{ done: true; value: undefined }>(resolve =>
        setTimeout(() => resolve({ done: true, value: undefined }), remaining),
      ),
    ])
    if (result.done || !result.value) break
    buffer += decoder.decode(result.value, { stream: true })
    if (predicate(buffer)) return buffer
  }
  return buffer
}

function createServerStateBuilder(repoRoot: string) {
  const engine = new WatchEngine({
    sessionId: 'watch-web-test-s1',
    sessionTitle: 'Control Tower Phase 4 Test',
    host: 'codex',
    repoRoot,
  })
  engine.ingest({ type: 'turn.start', ts: 1_796_700_000_000, turnId: '1', source: 'user', summary: 'test control tower' })
  return () => {
    const snapshot = engine.getSnapshot(1_796_700_002_000, 'all')
    return {
      snapshot,
      hostScan: null,
      dailyTrend: null,
      healthScore: computeWebHealthScore(snapshot),
      ui: {
        lang: 'en' as const,
        windowScope: 'all' as const,
        aiEnabled: false,
        aiPending: false,
        paused: false,
        statusNotice: '',
        updatedAtIso: new Date(1_796_700_002_000).toISOString(),
      },
    }
  }
}

test('renderWatchWebHtml preserves Orbital markers, adds 4 Control Tower panels, and passes JS syntax check', () => {
  assert.ok(WATCH_WEB_CSS.includes('.dials-grid'))
  assert.ok(WATCH_WEB_CSS.includes('.bok-grid'))
  assert.ok(WATCH_WEB_CLIENT_JS.includes('/api/dials'))

  const html = renderWatchWebHtml()
  const requiredMarkers = [
    '<meta name="color-scheme" content="dark">',
    '<dialog id="inspector" closedby="any"',
    'id="dna-canvas"',
    'id="btn-replay"',
    'id="replay-bar"',
    'startViewTransition',
    'id="tab-inbox"',
    'id="inbox-tab-badge"',
    'data-view="inbox"',
    '/api/inbox/decide',
    'id="tab-dials"',
    'data-view="dials"',
    'id="tab-intake"',
    'data-view="intake"',
    'id="tab-attr"',
    'data-view="attr"',
    '/api/dials',
    '/api/intake/preview',
    '/api/intake/apply',
    '/api/inbox/select-candidate',
    '/api/attribution',
    '/api/memory/patches',
    '/api/memory/patches/action',
  ]
  for (const marker of requiredMarkers) {
    assert.ok(html.includes(marker), `missing HTML marker: ${marker}`)
  }

  const scriptMatches = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
  assert.equal(scriptMatches.length, 1, 'HTML must contain a single <script> block')
  new Function(scriptMatches[0][1])
})

test('Watch Web Control Tower read-only GET endpoints never create files on disk and Dials/Intake APIs round-trip', async () => {
  const dir = makeTempDir('rsi-web-p4-')
  const memoryDbPath = join(dir, 'tmp-memory.sqlite3')
  const inboxDbPath = join(dir, 'tmp-inbox.sqlite3')
  try {
    initGitRepo(dir)
    writeFileSync(
      join(dir, 'proto.html'),
      '<!doctype html><html><head><title>Tower Proto</title></head><body><main id="tower-main"><button id="save-btn">Save</button></main></body></html>',
      'utf8',
    )

    const handle = await startWatchWebServer({
      host: '127.0.0.1',
      port: 0,
      repoRoot: dir,
      inboxDbPath,
      memoryDbPath,
      getState: createServerStateBuilder(dir),
      onAction: () => ({ ok: true }),
    })

    const sseAc = new AbortController()
    try {
      // 1. Read-only GETs must NOT create .rsi/dials.json, .rsi/delivery-profile.json, or memory sqlite
      const dialsGet0 = await fetch(`${handle.url}/api/dials`)
      assert.equal(dialsGet0.status, 200)
      const dials0 = (await dialsGet0.json()) as {
        ok: boolean
        persisted: boolean
        dials: { autonomy: number; branching_k: number }
        effectiveGatePreview: { effective_autonomy: number }
      }
      assert.equal(dials0.ok, true)
      assert.equal(dials0.persisted, false)
      assert.equal(dials0.dials.autonomy, 1)
      assert.equal(existsSync(resolveDialsPath(dir)), false)

      const attrGet0 = await fetch(`${handle.url}/api/attribution`)
      assert.equal(attrGet0.status, 200)
      const attr0 = (await attrGet0.json()) as {
        ok: boolean
        exists: boolean
        overallExperience: { totalRuns: number }
        buckets: unknown[]
        series: unknown[]
      }
      assert.equal(attr0.ok, true)
      assert.equal(attr0.exists, false)
      assert.equal(attr0.overallExperience.totalRuns, 0)
      assert.deepEqual(attr0.buckets, [])
      assert.deepEqual(attr0.series, [])
      assert.equal(existsSync(resolveDeliveryProfilePath(dir)), false)

      const memGet0 = await fetch(`${handle.url}/api/memory/patches`)
      assert.equal(memGet0.status, 200)
      const mem0 = (await memGet0.json()) as {
        ok: boolean
        exists: boolean
        patches: unknown[]
        tastePreferences: unknown[]
        stats: null
      }
      assert.equal(mem0.ok, true)
      assert.equal(mem0.exists, false)
      assert.deepEqual(mem0.patches, [])
      assert.deepEqual(mem0.tastePreferences, [])
      assert.equal(mem0.stats, null)
      assert.equal(existsSync(memoryDbPath), false)

      // 2. Connect SSE and verify dials + state events
      const sseRes = await fetch(`${handle.url}/api/events`, { signal: sseAc.signal })
      assert.equal(sseRes.status, 200)
      const reader = sseRes.body?.getReader()
      assert.ok(reader)
      const initSse = await readSseUntil(reader, s => s.includes('event: state') && s.includes('event: dials'))
      assert.match(initSse, /event: dials/)

      // 3. POST /api/dials validates and writes .rsi/dials.json + broadcasts SSE
      const badDialsRes = await fetch(`${handle.url}/api/dials`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ autonomy: 9, branching_k: 6 }),
      })
      assert.equal(badDialsRes.status, 400)

      const saveDialsRes = await fetch(`${handle.url}/api/dials`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          autonomy: 3,
          exploration: 0.65,
          branching_k: 3,
          rigor: 'production',
          taste_anchor: 'pixel_locked',
          budget: {
            max_tasks: 7,
            max_wall_min: 45,
            max_tokens: 150000,
            max_consecutive_failures: 3,
          },
          gateContext: {
            changeKind: 'schema_api',
            blastRadius: 'public_api',
            reversibility: 'git_revert_only',
          },
        }),
      })
      assert.equal(saveDialsRes.status, 200)
      const savedDials = (await saveDialsRes.json()) as {
        ok: boolean
        persisted: boolean
        dials: { autonomy: number; exploration: number; branching_k: number; rigor: string; taste_anchor: string }
        effectiveGatePreview: { effective_autonomy: number; clamped: boolean; hard_redline_cap: number }
      }
      assert.equal(savedDials.ok, true)
      assert.equal(savedDials.persisted, true)
      assert.equal(savedDials.dials.autonomy, 3)
      assert.equal(savedDials.dials.exploration, 0.65)
      assert.equal(savedDials.dials.branching_k, 3)
      assert.equal(savedDials.dials.rigor, 'production')
      assert.equal(savedDials.dials.taste_anchor, 'pixel_locked')
      assert.equal(savedDials.effectiveGatePreview.effective_autonomy, 1)
      assert.equal(savedDials.effectiveGatePreview.clamped, true)
      assert.equal(existsSync(resolveDialsPath(dir)), true)

      const dialsSse = await readSseUntil(reader, s => s.includes('"branching_k":3'))
      assert.match(dialsSse, /event: dials/)

      // 4. Intake preview (dryRun) must NOT write .rsi/intent.json or .rsi/backlog.json
      const previewRes = await fetch(`${handle.url}/api/intake/preview`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          prompt: 'Update src/app.mjs to support health endpoint and verify test suite passes',
          prototypePaths: ['proto.html'],
        }),
      })
      assert.equal(previewRes.status, 200)
      const previewJson = (await previewRes.json()) as {
        ok: boolean
        written: boolean
        intent: { machine_assertions: Array<{ kind: string }>; taste_anchor_mode: string }
        backlog: { tasks: Array<{ taskId: string }> }
      }
      assert.equal(previewJson.ok, true)
      assert.equal(previewJson.written, false)
      assert.equal(previewJson.intent.taste_anchor_mode, 'pixel_locked')
      assert.ok(previewJson.intent.machine_assertions.some(a => a.kind === 'dom_check'))
      assert.ok(previewJson.backlog.tasks.length >= 1)
      assert.equal(existsSync(resolveIntentPath(dir)), false)
      assert.equal(existsSync(resolveBacklogPath(dir)), false)

      // 5. Intake apply writes .rsi/intent.json and .rsi/backlog.json
      const applyRes = await fetch(`${handle.url}/api/intake/apply`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          prompt: 'Update src/app.mjs to support health endpoint and verify test suite passes',
          prototypePaths: ['proto.html'],
        }),
      })
      assert.equal(applyRes.status, 200)
      const applyJson = (await applyRes.json()) as { ok: boolean; written: boolean; intentPath: string; backlogPath: string }
      assert.equal(applyJson.ok, true)
      assert.equal(applyJson.written, true)
      assert.equal(existsSync(applyJson.intentPath), true)
      assert.equal(existsSync(applyJson.backlogPath), true)
      const diskIntent = JSON.parse(readFileSync(applyJson.intentPath, 'utf8')) as { schema: string }
      assert.equal(diskIntent.schema, 'rsi-intent/v1')
    } finally {
      sseAc.abort()
      await handle.close()
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Watch Web Best-of-K selection, Attribution split, and Procedural Patch mount/unmount/rollback work end-to-end', async () => {
  const dir = makeTempDir('rsi-web-bok-attr-')
  const helperDir = makeTempDir('rsi-web-helpers-')
  const inboxDbPath = join(dir, 'inbox.sqlite3')
  const memoryDbPath = join(dir, 'memory.sqlite3')
  const profilePath = join(dir, '.rsi', 'delivery-profile.json')
  const ratchetStatePath = join(dir, '.rsi', 'ratchet-state.json')
  const wtParent = join(dir, 'wt')
  try {
    const mainSha = initGitRepo(dir)
    const driverScript = join(helperDir, 'bok-driver.mjs')
    const verifyScript = join(helperDir, 'bok-verify.mjs')
    writeFileSync(
      driverScript,
      `
import { writeFileSync } from 'node:fs'
const idx = Number(process.env.RSI_BEST_OF_K_INDEX || '1')
writeFileSync('src/app.mjs', 'export const version = ' + (idx + 1) + '\\nexport const variant = "cand-' + idx + '"\\n', 'utf8')
console.log(JSON.stringify({ session_id: 'sess-k' + idx, result: 'candidate ' + idx, usage: { input_tokens: 800, output_tokens: 200 } }))
`,
      'utf8',
    )
    writeFileSync(
      verifyScript,
      `
import { readFileSync } from 'node:fs'
const app = readFileSync('src/app.mjs', 'utf8')
const score = app.includes('cand-2') ? 0.95 : 0.85
console.log(JSON.stringify({ devScore: score, heldOutScore: score }))
`,
      'utf8',
    )

    mkdirSync(join(dir, '.rsi'), { recursive: true })
    writeFileSync(
      ratchetStatePath,
      JSON.stringify({
        schema: 'rsi-ratchet-state/v1',
        round: 0,
        baselineHeldOut: 0.70,
        baselineDev: 0.70,
        baselineBytes: 1000,
        bareBaselineScore: 0.40,
        budget: {
          initialMaxChangedFiles: 8,
          initialMaxChangedLines: 400,
          minChangedFiles: 1,
          minChangedLines: 20,
          annealFactor: 0.75,
        },
        rejectedFingerprints: [],
        history: [],
        updatedAtIso: new Date().toISOString(),
      }),
      'utf8',
    )

    const bokRes = await runBestOfKCycle({
      repoRoot: dir,
      inboxDbPath,
      ratchetStatePath,
      worktreeParentDir: wtParent,
      task: {
        taskId: 'web-bok-1',
        goal: 'Compare 2 candidate exports',
        why: 'Test Watch Web Best-of-K selection',
        owns: ['src/app.mjs'],
        mustNotTouch: ['tests/**'],
        doneMeans: ['verify passes'],
      },
      branchingK: 2,
      adapter: 'custom',
      binary: process.execPath,
      args: [driverScript],
      sandbox: false,
      verifyCommand: { command: process.execPath, args: [verifyScript] },
    })
    assert.equal(bokRes.ok, true)
    assert.equal(bokRes.survivingCount, 2)
    assert.ok(bokRes.card)
    const cand1 = bokRes.candidates.find(c => c.candidateId === 'cand-1')!
    assert.equal(existsSync(cand1.worktreePath), true)

    // Seed DeliveryProfileStore with clean passes + harness_pipeline_fault
    const profileStore = new DeliveryProfileStore(profilePath)
    profileStore.recordOutcome({
      id: 'out-clean-1',
      mode: 'live',
      soak_status: 'confirmed_clean',
      change_kind: 'fix',
      reversibility: 'git_revert_only',
      repo_profile: { repo_scale: 'small', delivery_topology: 'direct_canary', ci_cost_tier: 'fast' },
      metrics: {
        friction_events: 0,
        review_true_positives: 1,
        review_false_positives: 0,
        first_pass: true,
        scope_clean: true,
        hard_redline_violations: 0,
        token_cost: 1200,
        wall_ms: 3000,
        human_interrupts: 0,
      },
    })
    profileStore.recordOutcome({
      id: 'out-fault-1',
      mode: 'live',
      soak_status: 'provisional',
      change_kind: 'fix',
      reversibility: 'git_revert_only',
      repo_profile: { repo_scale: 'small', delivery_topology: 'direct_canary', ci_cost_tier: 'fast' },
      ci_failure_class: 'harness_pipeline_fault',
      metrics: {
        friction_events: 2,
        review_true_positives: 0,
        review_false_positives: 0,
        first_pass: false,
        scope_clean: true,
        hard_redline_violations: 0,
        token_cost: 900,
        wall_ms: 2500,
        human_interrupts: 1,
      },
    })

    // Seed CompoundMemoryStore with procedural skill patch (unverified first, then A/B verified)
    const memStore = new CompoundMemoryStore(memoryDbPath)
    const extracted = memStore.extractProceduralCandidates(
      [
        { score: 0.92, ruleText: 'Run scoped verify command before commit', filePatterns: ['src/app.mjs'] },
        { score: 0.88, ruleText: 'Keep exports concise and typed', filePatterns: ['src/app.mjs'] },
        { score: 0.20, errorSignature: 'E_VERIFY', ruleText: 'Skipped verify script before commit', filePatterns: ['src/app.mjs'] },
        { score: 0.25, errorSignature: 'E_VERIFY', ruleText: 'Unchecked edit in src/app.mjs', filePatterns: ['src/app.mjs'] },
      ],
      { repo: dir },
    )
    assert.equal(extracted.eligible, true)
    assert.ok(extracted.patches.length >= 1)
    const patchId = extracted.patches[0].id
    memStore.verifyPatchPairedAB(patchId, [
      { caseId: 'c1', baselineScore: 0.70, treatmentScore: 0.90 },
      { caseId: 'c2', baselineScore: 0.75, treatmentScore: 0.92 },
    ])
    memStore.close()

    const handle = await startWatchWebServer({
      host: '127.0.0.1',
      port: 0,
      repoRoot: dir,
      inboxDbPath,
      memoryDbPath,
      deliveryProfilePath: profilePath,
      getState: createServerStateBuilder(dir),
      onAction: () => ({ ok: true }),
    })

    const sseAc = new AbortController()
    try {
      const sseRes = await fetch(`${handle.url}/api/events`, { signal: sseAc.signal })
      const reader = sseRes.body?.getReader()
      assert.ok(reader)
      await readSseUntil(reader, s => s.includes('event: inbox'))

      // 1. Select Best-of-K winner via HTTP API -> commits cand-2, rolls back cand-1, records taste memory, emits SSE
      const selectRes = await fetch(`${handle.url}/api/inbox/select-candidate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          cardId: bokRes.card.id,
          candidateId: 'cand-2',
          annotation: 'Prefer cand-2 cleanly typed export',
        }),
      })
      assert.equal(selectRes.status, 200)
      const selectJson = (await selectRes.json()) as {
        ok: boolean
        selectedCandidate: { candidateId: string }
        rolledBackCandidateIds: string[]
        commitResult?: { action: string }
        tasteRecorded: boolean
        card: { status: string; metricsJson: string }
      }
      assert.equal(selectJson.ok, true)
      assert.equal(selectJson.selectedCandidate.candidateId, 'cand-2')
      assert.ok(selectJson.rolledBackCandidateIds.includes('cand-1'))
      assert.equal(existsSync(cand1.worktreePath), false)
      assert.equal(selectJson.commitResult?.action, 'committed')
      assert.equal(selectJson.tasteRecorded, true)
      assert.equal(selectJson.card.status, 'approved')
      assert.equal(JSON.parse(selectJson.card.metricsJson).bestOfK.selectedCandidateId, 'cand-2')

      const sseAfterSelect = await readSseUntil(
        reader,
        s => s.includes('event: inbox') && s.includes('event: memory') && s.includes('cand-2'),
      )
      assert.match(sseAfterSelect, /event: memory/)

      // 2. Attribution GET returns decoupled harness_pipeline_fault vs capability trust
      const attrRes = await fetch(`${handle.url}/api/attribution`)
      assert.equal(attrRes.status, 200)
      const attrJson = (await attrRes.json()) as {
        ok: boolean
        exists: boolean
        overallExperience: { totalRuns: number; harnessPipelineFaults: number; cleanPasses: number }
        capability: { averageTrust: number; introducedFailures: number }
        series: Array<{ classification: string }>
      }
      assert.equal(attrJson.ok, true)
      assert.equal(attrJson.exists, true)
      assert.equal(attrJson.overallExperience.totalRuns, 2)
      assert.equal(attrJson.overallExperience.harnessPipelineFaults, 1)
      assert.equal(attrJson.overallExperience.cleanPasses, 1)
      assert.equal(attrJson.capability.averageTrust, 1)
      assert.equal(attrJson.capability.introducedFailures, 0)
      assert.equal(attrJson.series.length, 2)

      // 3. Memory patches GET + mount -> unmount -> rollback lifecycle
      const memRes1 = await fetch(`${handle.url}/api/memory/patches`)
      assert.equal(memRes1.status, 200)
      const memJson1 = (await memRes1.json()) as {
        ok: boolean
        exists: boolean
        patches: Array<{ id: string; status: string }>
        tastePreferences: Array<{ preferredPattern: string; antiPattern: string }>
      }
      assert.equal(memJson1.ok, true)
      assert.equal(memJson1.exists, true)
      assert.equal(memJson1.patches[0].id, patchId)
      assert.equal(memJson1.patches[0].status, 'candidate')
      assert.ok(memJson1.tastePreferences.some(tp => tp.preferredPattern.includes('cand-2')))

      const mountRes = await fetch(`${handle.url}/api/memory/patches/action`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: patchId, action: 'mount' }),
      })
      assert.equal(mountRes.status, 200)
      assert.equal(((await mountRes.json()) as { patch: { status: string } }).patch.status, 'mounted')

      const unmountRes = await fetch(`${handle.url}/api/memory/patches/action`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: patchId, action: 'unmount' }),
      })
      assert.equal(unmountRes.status, 200)
      assert.equal(((await unmountRes.json()) as { patch: { status: string } }).patch.status, 'disabled')

      const rollbackRes = await fetch(`${handle.url}/api/memory/patches/action`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: patchId, action: 'rollback', reason: 'regression_in_canary' }),
      })
      assert.equal(rollbackRes.status, 200)
      const rollbackJson = (await rollbackRes.json()) as { patch: { status: string; rollbackReason: string } }
      assert.equal(rollbackJson.patch.status, 'rolled_back')
      assert.equal(rollbackJson.patch.rollbackReason, 'regression_in_canary')

      const missingPatchRes = await fetch(`${handle.url}/api/memory/patches/action`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: 'nonexistent-patch', action: 'mount' }),
      })
      assert.equal(missingPatchRes.status, 404)

      // Master branch remains untouched
      assert.equal(execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), mainSha)
    } finally {
      sseAc.abort()
      await handle.close()
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
    rmSync(helperDir, { recursive: true, force: true })
  }
})

test('Watch Web security & SSE regressions: ignore body memoryDbPath, contain intake paths, preserve intake focus, respect dials.persisted', async () => {
  // 1. Client JS invariants: renderIntakeView viewKey excludes state.intakeDraft & dials SSE uses Boolean(payload.persisted)
  const intakeFnMatch = WATCH_WEB_CLIENT_JS.match(/function renderIntakeView[\s\S]*?body\.dataset\.viewKey = 'intake\|' \+ viewKey/)
  assert.ok(intakeFnMatch)
  assert.equal(intakeFnMatch[0].includes('state.intakeDraft'), false)
  assert.match(WATCH_WEB_CLIENT_JS, /state\.dialsPersisted = Boolean\(payload\.persisted\)/)
  const html = renderWatchWebHtml()
  const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/)
  assert.ok(scriptMatch)
  new Function(scriptMatch[1])

  // 2. HTTP boundary & containment checks
  const dir = makeTempDir('rsi-web-sec-')
  const outsideDir = makeTempDir('rsi-web-outside-')
  const inboxDbPath = join(dir, 'inbox.sqlite3')
  const serverMemoryDbPath = join(dir, 'server-memory.sqlite3')
  const attackerMemoryDbPath = join(outsideDir, 'attacker-memory.sqlite3')
  const outsideSpecPath = join(outsideDir, 'outside-spec.md')
  const outsideProtoPath = join(outsideDir, 'outside-proto.html')
  try {
    initGitRepo(dir)
    writeFileSync(outsideSpecPath, '# Outside Spec\n- secret\n', 'utf8')
    writeFileSync(outsideProtoPath, '<html><body>outside</body></html>', 'utf8')
    mkdirSync(join(dir, 'docs'), { recursive: true })
    writeFileSync(join(dir, 'docs', 'inside-spec.md'), '# Inside Spec\n- Build feature in src/app.mjs\n', 'utf8')

    // Create a synthetic Best-of-K card for commit: false selection test
    const handle = await startWatchWebServer({
      host: '127.0.0.1',
      port: 0,
      repoRoot: dir,
      inboxDbPath,
      memoryDbPath: serverMemoryDbPath,
      getState: createServerStateBuilder(dir),
      onAction: () => ({ ok: true }),
    })

    try {
      const addRes = await fetch(`${handle.url}/api/inbox`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          id: 'bok-sec-1',
          kind: 'ratchet_candidate',
          title: 'Test Best-of-2 security',
          repo: dir,
          metricsJson: {
            bestOfK: {
              groupId: 'bok-sec',
              k: 2,
              survivingCount: 2,
              candidates: [
                {
                  candidateId: 'cand-1',
                  rank: 1,
                  branchName: '',
                  worktreePath: '',
                  candidateSha: 'sha1',
                  adapter: 'custom',
                  model: 'm1',
                  verifyPassed: true,
                  verifyDurationMs: 10,
                  changedFiles: 1,
                  changedLines: 2,
                  candidateBytes: 50,
                  ratchetVerdict: 'keep',
                  diffExcerpt: '+ a',
                  evidencePaths: ['src/app.mjs'],
                },
                {
                  candidateId: 'cand-2',
                  rank: 2,
                  branchName: '',
                  worktreePath: '',
                  candidateSha: 'sha2',
                  adapter: 'custom',
                  model: 'm2',
                  verifyPassed: true,
                  verifyDurationMs: 12,
                  changedFiles: 1,
                  changedLines: 3,
                  candidateBytes: 60,
                  ratchetVerdict: 'keep',
                  diffExcerpt: '+ b',
                  evidencePaths: ['src/app.mjs'],
                },
              ],
            },
          },
        }),
      })
      assert.equal(addRes.status, 200)

      // Attempt to pass attacker memoryDbPath in body -> must be ignored in favor of serverMemoryDbPath
      const selRes = await fetch(`${handle.url}/api/inbox/select-candidate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          cardId: 'bok-sec-1',
          candidateId: 'cand-1',
          annotation: 'Security check',
          memoryDbPath: attackerMemoryDbPath,
          commit: false,
        }),
      })
      assert.equal(selRes.status, 200)
      assert.equal(existsSync(attackerMemoryDbPath), false, 'HTTP body memoryDbPath must be ignored')
      assert.equal(existsSync(serverMemoryDbPath), true, 'server-configured memoryDbPath must be used')

      // Intake specPath / prototypePaths traversal outside repoRoot must return 400
      for (const endpoint of ['/api/intake/preview', '/api/intake/apply']) {
        const badRelSpec = await fetch(`${handle.url}${endpoint}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ specPath: '../' + outsideDir.split('/').pop() + '/outside-spec.md' }),
        })
        assert.equal(badRelSpec.status, 400, `${endpoint} should reject ../ specPath`)

        const badAbsSpec = await fetch(`${handle.url}${endpoint}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ specPath: '/etc/hosts' }),
        })
        assert.equal(badAbsSpec.status, 400, `${endpoint} should reject /etc/hosts specPath`)

        const badProto = await fetch(`${handle.url}${endpoint}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ prompt: 'test', prototypePaths: [outsideProtoPath] }),
        })
        assert.equal(badProto.status, 400, `${endpoint} should reject outside prototypePaths`)
      }

      // Inside repoRoot specPath still succeeds, and distinct referenceRepo outside repoRoot still succeeds
      const okRefRes = await fetch(`${handle.url}/api/intake/preview`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          specPath: 'docs/inside-spec.md',
          referenceRepo: outsideDir,
        }),
      })
      assert.equal(okRefRes.status, 200)
    } finally {
      await handle.close()
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
    rmSync(outsideDir, { recursive: true, force: true })
  }
})
