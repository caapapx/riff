import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { ApprovalInbox, resolveInboxPath } from './inbox.mts'
import type { TypedInboxMessage } from './orchestrator.mts'
import { WatchEngine } from './watch-model.mts'
import { computeWebHealthScore, startWatchWebServer } from './watch-web.mts'

function makeTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix))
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
      new Promise<{ done: true; value: undefined }>((resolve) =>
        setTimeout(() => resolve({ done: true, value: undefined }), remaining),
      ),
    ])
    if (result.done || !result.value) break
    buffer += decoder.decode(result.value, { stream: true })
    if (predicate(buffer)) return buffer
  }
  return buffer
}

test('resolveInboxPath uses <git-common-dir>/rsi-inbox.sqlite3 and supports explicit --db override', () => {
  const dir = makeTempDir('rsi-inbox-git-')
  try {
    execFileSync('git', ['init'], { cwd: dir, stdio: 'ignore' })
    const defaultPath = resolveInboxPath(dir)
    assert.equal(realpathSync(join(defaultPath, '..')), realpathSync(join(dir, '.git')))
    assert.equal(defaultPath.endsWith('rsi-inbox.sqlite3'), true)

    const overrideAbs = join(dir, 'custom', 'my-inbox.sqlite3')
    assert.equal(resolveInboxPath(dir, overrideAbs), overrideAbs)
    assert.equal(resolveInboxPath(dir, 'rel/inbox.sqlite3'), join(dir, 'rel/inbox.sqlite3'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('ApprovalInbox persists cards in SQLite WAL and emits TypedInboxMessage wakeup payloads', () => {
  const dir = makeTempDir('rsi-inbox-db-')
  const dbPath = join(dir, 'rsi-inbox.sqlite3')
  try {
    const inbox1 = new ApprovalInbox(dbPath)
    const c1 = inbox1.add({
      id: 'card-plan-1',
      kind: 'plan',
      title: 'Approve async inbox architecture',
      summary: 'Introduce SQLite WAL approval inbox + Watch Web UI tab',
      repo: '/tmp/demo-repo',
      candidateSha: 'abc1234',
      diffExcerpt: '+ export class ApprovalInbox {}',
      metricsJson: { heldOutScore: 0.94, candidateBytes: 1840 },
      evidencePaths: ['runtime/inbox.mts', 'runtime/test_inbox.mts'],
      taskId: 'task-42',
      dispatchId: 'disp-42',
    })
    const c2 = inbox1.add({
      id: 'card-ratchet-2',
      kind: 'ratchet_candidate',
      title: 'Weak proposer self-edit requires approval',
      summary: 'Model <=35B proposed skill patch',
      repo: '/tmp/demo-repo',
      candidateSha: 'def5678',
      diffExcerpt: '- old rule\n+ concise rule',
      metricsJson: '{"devScore":0.91,"heldOutScore":0.92}',
      evidencePaths: ['runtime/ratchet.mts'],
    })

    assert.equal(c1.status, 'pending')
    assert.equal(c1.decidedAt, null)
    assert.equal(c1.wakeupMessage, null)
    assert.deepEqual(c1.evidencePaths, ['runtime/inbox.mts', 'runtime/test_inbox.mts'])
    assert.equal(c2.kind, 'ratchet_candidate')
    assert.equal(inbox1.counts().pending, 2)
    inbox1.close()

    // Verify SQLite WAL mode on disk
    const rawDb = new DatabaseSync(dbPath)
    const modeRow = rawDb.prepare('PRAGMA journal_mode;').get() as { journal_mode: string }
    assert.equal(modeRow.journal_mode.toLowerCase(), 'wal')
    rawDb.close()

    // Reopen and verify persistence + decide wakeup payload shape
    const inbox2 = new ApprovalInbox(dbPath)
    const fetched = inbox2.get('card-plan-1')
    assert.ok(fetched)
    assert.equal(fetched.title, 'Approve async inbox architecture')
    assert.equal(JSON.parse(fetched.metricsJson).heldOutScore, 0.94)

    const decided = inbox2.decide('card-plan-1', {
      decision: 'rework',
      annotation: 'Also cover SSE reconnect edge case',
    })
    assert.equal(decided.status, 'rework')
    assert.equal(decided.annotation, 'Also cover SSE reconnect edge case')
    assert.ok(decided.decidedAt)
    assert.ok(decided.wakeupMessage)

    const wakeup: TypedInboxMessage = decided.wakeupMessage
    assert.equal(wakeup.type, 'wakeup')
    assert.equal(wakeup.dispatchId, 'disp-42')
    assert.equal(wakeup.taskId, 'task-42')
    assert.equal(wakeup.candidateSha, 'abc1234')
    assert.equal(wakeup.seatId, 'human-inbox')
    assert.equal(wakeup.sentAtIso, decided.decidedAt)
    assert.equal(wakeup.payload.inboxId, 'card-plan-1')
    assert.equal(wakeup.payload.decision, 'rework')
    assert.equal(wakeup.payload.annotation, 'Also cover SSE reconnect edge case')

    const approved = inbox2.decide('card-ratchet-2', {
      decision: 'approved',
      annotation: 'LGTM',
    })
    assert.equal(approved.status, 'approved')
    assert.equal(approved.wakeupMessage?.payload.decision, 'approved')
    inbox2.close()

    // Reopen third time to verify decision & wakeupMessage persisted
    const inbox3 = new ApprovalInbox(dbPath)
    const persisted = inbox3.get('card-plan-1')
    assert.ok(persisted)
    assert.equal(persisted.status, 'rework')
    assert.equal(persisted.wakeupMessage?.type, 'wakeup')
    assert.equal(persisted.wakeupMessage?.payload.decision, 'rework')
    assert.equal(inbox3.list({ status: 'approved' }).length, 1)
    assert.equal(inbox3.list({ kind: 'plan' }).length, 1)
    assert.deepEqual(inbox3.counts(), { total: 2, pending: 0, approved: 1, rejected: 0, rework: 1 })
    inbox3.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('CLI node runtime/inbox.mts supports add, list, get, decide with JSON stdout', () => {
  const dir = makeTempDir('rsi-inbox-cli-')
  const dbPath = join(dir, 'cli-inbox.sqlite3')
  try {
    const addOut = execFileSync(
      'node',
      [
        'runtime/inbox.mts',
        'add',
        '--db',
        dbPath,
        '--id',
        'cli-1',
        '--kind',
        'l4_evidence',
        '--title',
        'Verify Watch Inbox tab L4',
        '--summary',
        'Checked live DOM and SSE',
        '--sha',
        '1122334',
        '--diff',
        '+ tab-inbox',
        '--metrics',
        '{"pass":true}',
        '--evidence',
        'a.png,b.log',
      ],
      { encoding: 'utf8' },
    )
    const addJson = JSON.parse(addOut) as { ok: boolean; card: { id: string; status: string; evidencePaths: string[] } }
    assert.equal(addJson.ok, true)
    assert.equal(addJson.card.id, 'cli-1')
    assert.equal(addJson.card.status, 'pending')
    assert.deepEqual(addJson.card.evidencePaths, ['a.png', 'b.log'])

    const listOut = execFileSync('node', ['runtime/inbox.mts', 'list', '--db', dbPath, '--status', 'pending'], {
      encoding: 'utf8',
    })
    const listJson = JSON.parse(listOut) as { ok: boolean; count: number; counts: { pending: number } }
    assert.equal(listJson.ok, true)
    assert.equal(listJson.count, 1)
    assert.equal(listJson.counts.pending, 1)

    const getOut = execFileSync('node', ['runtime/inbox.mts', 'get', '--db', dbPath, '--id', 'cli-1'], {
      encoding: 'utf8',
    })
    const getJson = JSON.parse(getOut) as { ok: boolean; card: { title: string } }
    assert.equal(getJson.ok, true)
    assert.equal(getJson.card.title, 'Verify Watch Inbox tab L4')

    const decideOut = execFileSync(
      'node',
      ['runtime/inbox.mts', 'decide', '--db', dbPath, '--id', 'cli-1', '--decision', 'rejected', '--annotation', 'Need fresh screenshot'],
      { encoding: 'utf8' },
    )
    const decideJson = JSON.parse(decideOut) as {
      ok: boolean
      card: { status: string; annotation: string }
      wakeupMessage: TypedInboxMessage
    }
    assert.equal(decideJson.ok, true)
    assert.equal(decideJson.card.status, 'rejected')
    assert.equal(decideJson.card.annotation, 'Need fresh screenshot')
    assert.equal(decideJson.wakeupMessage.type, 'wakeup')
    assert.equal(decideJson.wakeupMessage.payload.decision, 'rejected')
    assert.equal(decideJson.wakeupMessage.payload.inboxId, 'cli-1')
    assert.equal(existsSync(dbPath), true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('watch-web HTTP API round-trip (/api/inbox, /api/inbox/decide), SSE inbox events, and UI HTML', async () => {
  const dir = makeTempDir('rsi-inbox-web-')
  const dbPath = join(dir, 'web-inbox.sqlite3')
  const engine = new WatchEngine({ sessionId: 'inbox-web-s1', sessionTitle: 'Inbox Demo', host: 'antigravity', repoRoot: dir })
  engine.ingest({ type: 'turn.start', ts: 1_796_630_000_000, turnId: '1', source: 'user', summary: 'test inbox' })

  const handle = await startWatchWebServer({
    host: '127.0.0.1',
    port: 0,
    inboxDbPath: dbPath,
    getState: () => {
      const snapshot = engine.getSnapshot(1_796_630_001_000, 'all')
      return {
        snapshot,
        hostScan: null,
        dailyTrend: null,
        healthScore: computeWebHealthScore(snapshot),
        ui: {
          lang: 'en',
          windowScope: 'all',
          aiEnabled: false,
          aiPending: false,
          paused: false,
          statusNotice: '',
          updatedAtIso: new Date(1_796_630_001_000).toISOString(),
        },
      }
    },
    onAction: () => ({ ok: true }),
  })

  const sseAc = new AbortController()
  try {
    // 1. Verify HTML includes INBOX tab, badge, decision endpoints, and valid JS
    const htmlRes = await fetch(`${handle.url}/`)
    assert.equal(htmlRes.status, 200)
    const html = await htmlRes.text()
    assert.match(html, /id="tab-inbox"/)
    assert.match(html, /id="inbox-tab-badge"/)
    assert.match(html, /data-view="inbox"/)
    assert.match(html, /\/api\/inbox\/decide/)
    const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/)
    assert.ok(scriptMatch)
    new Function(scriptMatch[1])

    // 2. Connect SSE /api/events and confirm initial state + inbox events
    const sseRes = await fetch(`${handle.url}/api/events`, { signal: sseAc.signal })
    assert.equal(sseRes.status, 200)
    const reader = sseRes.body?.getReader()
    assert.ok(reader)
    const initialSse = await readSseUntil(reader, (s) => s.includes('event: state') && s.includes('event: inbox'))
    assert.match(initialSse, /event: state/)
    assert.match(initialSse, /event: inbox/)

    // 3. Initial GET /api/inbox
    const list0Res = await fetch(`${handle.url}/api/inbox`)
    assert.equal(list0Res.status, 200)
    const list0 = (await list0Res.json()) as { ok: boolean; counts: { total: number; pending: number }; cards: unknown[] }
    assert.equal(list0.ok, true)
    assert.equal(list0.counts.total, 0)
    assert.equal(list0.cards.length, 0)

    // 4. POST /api/inbox creates a card and triggers SSE inbox update
    const postRes = await fetch(`${handle.url}/api/inbox`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        id: 'web-card-1',
        kind: 'diff',
        title: 'Approve Watch Web Inbox UI',
        summary: 'Adds 04 INBOX tab with pending badge and decision controls',
        repo: dir,
        candidateSha: 'feedbeef01',
        diffExcerpt: '+ <button id="tab-inbox">04 INBOX</button>',
        metricsJson: { unitTests: 4, typecheck: 'pass' },
        evidencePaths: ['runtime/watch-web.mts', 'runtime/inbox.mts'],
      }),
    })
    assert.equal(postRes.status, 200)
    const postJson = (await postRes.json()) as { ok: boolean; card: { id: string; status: string }; counts: { pending: number } }
    assert.equal(postJson.ok, true)
    assert.equal(postJson.card.id, 'web-card-1')
    assert.equal(postJson.card.status, 'pending')
    assert.equal(postJson.counts.pending, 1)

    const afterPostSse = await readSseUntil(reader, (s) => s.includes('web-card-1') && s.includes('"pending":1'))
    assert.match(afterPostSse, /event: inbox/)
    assert.match(afterPostSse, /web-card-1/)

    // 5. GET /api/inbox?status=pending
    const list1Res = await fetch(`${handle.url}/api/inbox?status=pending`)
    assert.equal(list1Res.status, 200)
    const list1 = (await list1Res.json()) as { ok: boolean; cards: Array<{ id: string; metricsJson: string }> }
    assert.equal(list1.cards.length, 1)
    assert.equal(JSON.parse(list1.cards[0].metricsJson).unitTests, 4)

    // 6. POST /api/inbox/decide updates status, generates wakeupMessage, and emits SSE inbox event
    const decideRes = await fetch(`${handle.url}/api/inbox/decide`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        id: 'web-card-1',
        decision: 'approved',
        annotation: 'Verified SSE and badge count',
      }),
    })
    assert.equal(decideRes.status, 200)
    const decideJson = (await decideRes.json()) as {
      ok: boolean
      card: { id: string; status: string; annotation: string }
      wakeupMessage: TypedInboxMessage
      counts: { pending: number; approved: number }
    }
    assert.equal(decideJson.ok, true)
    assert.equal(decideJson.card.status, 'approved')
    assert.equal(decideJson.card.annotation, 'Verified SSE and badge count')
    assert.equal(decideJson.wakeupMessage.type, 'wakeup')
    assert.equal(decideJson.wakeupMessage.payload.inboxId, 'web-card-1')
    assert.equal(decideJson.wakeupMessage.payload.decision, 'approved')
    assert.equal(decideJson.counts.pending, 0)
    assert.equal(decideJson.counts.approved, 1)

    const afterDecideSse = await readSseUntil(reader, (s) => s.includes('"approved":1') && s.includes('"pending":0'))
    assert.match(afterDecideSse, /event: inbox/)
    assert.match(afterDecideSse, /"approved":1/)

    // 7. Validation & 404 checks
    const badAdd = await fetch(`${handle.url}/api/inbox`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'diff' }),
    })
    assert.equal(badAdd.status, 400)

    const missingDecide = await fetch(`${handle.url}/api/inbox/decide`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'nonexistent', decision: 'approved' }),
    })
    assert.equal(missingDecide.status, 404)
  } finally {
    sseAc.abort()
    await handle.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('ApprovalInbox migrates legacy DBs and handles listUnconsumedDecisions + idempotent markConsumed', () => {
  const dir = makeTempDir('rsi-inbox-migrate-')
  const dbPath = join(dir, 'legacy-inbox.sqlite3')
  try {
    // Create a Phase A legacy table without the 8 Phase B2 metadata/consumption columns
    const legacy = new DatabaseSync(dbPath)
    legacy.exec(`
      CREATE TABLE inbox_cards (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        title TEXT NOT NULL,
        summary TEXT NOT NULL DEFAULT '',
        repo TEXT NOT NULL DEFAULT '',
        candidate_sha TEXT NOT NULL DEFAULT '',
        diff_excerpt TEXT NOT NULL DEFAULT '',
        metrics_json TEXT NOT NULL DEFAULT '',
        evidence_paths_json TEXT NOT NULL DEFAULT '[]',
        task_id TEXT NOT NULL DEFAULT '',
        dispatch_id TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'pending',
        annotation TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        decided_at TEXT,
        wakeup_message_json TEXT
      );
    `)
    legacy
      .prepare(
        `INSERT INTO inbox_cards (id, kind, title, status, created_at, decided_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run('legacy-1', 'diff', 'Legacy decided card', 'approved', '2026-12-09T10:00:00Z', '2026-12-09T10:05:00Z')
    legacy.close()

    const inbox = new ApprovalInbox(dbPath)
    const c2 = inbox.add({
      id: 'meta-2',
      kind: 'ratchet_candidate',
      title: 'Card with execution metadata',
      worktreePath: '/tmp/wt-meta-2',
      branchName: 'rsi/task-meta-2',
      adapter: 'claude',
      model: 'spark/spark-x2.6',
      sessionId: 'sess-xyz',
      parentCardId: 'legacy-1',
    })
    assert.equal(c2.worktreePath, '/tmp/wt-meta-2')
    assert.equal(c2.branchName, 'rsi/task-meta-2')
    assert.equal(c2.adapter, 'claude')
    assert.equal(c2.model, 'spark/spark-x2.6')
    assert.equal(c2.sessionId, 'sess-xyz')
    assert.equal(c2.parentCardId, 'legacy-1')
    assert.equal(c2.consumedAt, null)

    // Only legacy-1 is decided and unconsumed (meta-2 is still pending)
    const unconsumed1 = inbox.listUnconsumedDecisions()
    assert.equal(unconsumed1.length, 1)
    assert.equal(unconsumed1[0].id, 'legacy-1')

    inbox.decide('meta-2', { decision: 'rework', annotation: 'Fix edge case', decidedAt: '2026-12-10T01:00:00Z' })
    const unconsumed2 = inbox.listUnconsumedDecisions()
    assert.deepEqual(
      unconsumed2.map(c => c.id),
      ['legacy-1', 'meta-2'],
    )

    const consumed1 = inbox.markConsumed('legacy-1', { action: 'committed', branch: 'rsi/legacy-1' }, '2026-12-10T02:00:00Z')
    assert.equal(consumed1.consumedAt, '2026-12-10T02:00:00Z')
    assert.equal(JSON.parse(consumed1.consumedReceiptJson).action, 'committed')

    // Idempotent second call must preserve the original consumedAt and receipt
    const consumedAgain = inbox.markConsumed('legacy-1', { action: 'should-not-overwrite' }, '2026-12-10T09:99:99Z')
    assert.equal(consumedAgain.consumedAt, '2026-12-10T02:00:00Z')
    assert.equal(JSON.parse(consumedAgain.consumedReceiptJson).action, 'committed')

    const unconsumed3 = inbox.listUnconsumedDecisions()
    assert.deepEqual(
      unconsumed3.map(c => c.id),
      ['meta-2'],
    )
    inbox.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('ApprovalInbox.updateCardCandidateMetadata updates candidate fields selectively and persists', () => {
  const dir = makeTempDir('rsi-inbox-meta-')
  const dbPath = join(dir, 'inbox-meta.sqlite3')
  try {
    const inbox = new ApprovalInbox(dbPath)
    inbox.add({
      id: 'bok-card-1',
      kind: 'ratchet_candidate',
      title: 'Best-of-3 comparison card',
      summary: 'Pick winning candidate',
      repo: '/tmp/demo-repo',
      candidateSha: 'sha-old',
      diffExcerpt: '+ old diff',
      evidencePaths: ['src/a.mjs'],
      worktreePath: '/tmp/wt-1',
      branchName: 'rsi/task-k1',
      adapter: 'claude',
      model: 'model-1',
      metricsJson: { bestOfK: { k: 3, survivingCount: 2 } },
    })

    const updated = inbox.updateCardCandidateMetadata('bok-card-1', {
      candidateSha: 'sha-winner',
      worktreePath: '/tmp/wt-2',
      branchName: 'rsi/task-k2',
      model: 'model-2',
      diffExcerpt: '+ winner diff',
      evidencePaths: ['src/a.mjs', 'src/b.mjs'],
      metricsJson: { bestOfK: { k: 3, survivingCount: 2, selectedCandidateId: 'cand-2' } },
    })

    assert.equal(updated.candidateSha, 'sha-winner')
    assert.equal(updated.worktreePath, '/tmp/wt-2')
    assert.equal(updated.branchName, 'rsi/task-k2')
    assert.equal(updated.adapter, 'claude')
    assert.equal(updated.model, 'model-2')
    assert.equal(updated.diffExcerpt, '+ winner diff')
    assert.deepEqual(updated.evidencePaths, ['src/a.mjs', 'src/b.mjs'])
    assert.equal(JSON.parse(updated.metricsJson).bestOfK.selectedCandidateId, 'cand-2')
    inbox.close()

    const reopened = new ApprovalInbox(dbPath)
    const persisted = reopened.get('bok-card-1')!
    assert.equal(persisted.branchName, 'rsi/task-k2')
    assert.equal(persisted.candidateSha, 'sha-winner')
    assert.equal(JSON.parse(persisted.metricsJson).bestOfK.selectedCandidateId, 'cand-2')
    assert.throws(() => reopened.updateCardCandidateMetadata('missing-id', { candidateSha: 'x' }), /not found/)
    reopened.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
