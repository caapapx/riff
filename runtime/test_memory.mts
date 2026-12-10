import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { CompoundMemoryStore, cjkBigramize, resolveMemoryDbPath } from './memory.mts'

const MEMORY_SCRIPT_PATH = fileURLToPath(new URL('./memory.mts', import.meta.url))

function withTempDir(fn: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'rsi-memory-test-'))
  try {
    fn(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test('resolveMemoryDbPath honors explicit --db, RSI_MEMORY_DB, and default path', () => {
  const defaultPath = resolveMemoryDbPath(undefined, {})
  assert.match(defaultPath, /\.local\/share\/rsi\/memory\/compound-memory\.sqlite3$/)

  const envPath = resolveMemoryDbPath(undefined, { RSI_MEMORY_DB: '/tmp/custom-rsi-mem.sqlite3' })
  assert.equal(envPath, '/tmp/custom-rsi-mem.sqlite3')

  const explicitPath = resolveMemoryDbPath('/tmp/override-mem.sqlite3', { RSI_MEMORY_DB: '/tmp/ignored.sqlite3' })
  assert.equal(explicitPath, '/tmp/override-mem.sqlite3')
})

test('retain deduplicates by fingerprint, increments hitCount, merges filePatterns, and enables WAL', () => {
  withTempDir(dir => {
    const dbPath = join(dir, 'mem.sqlite3')
    const store = new CompoundMemoryStore(dbPath)
    try {
      const checkDb = new DatabaseSync(dbPath, { readOnly: true })
      try {
        const modeRow = checkDb.prepare('PRAGMA journal_mode').get() as { journal_mode: string }
        assert.equal(modeRow.journal_mode.toLowerCase(), 'wal')
      } finally {
        checkDb.close()
      }

      const first = store.retain({
        repo: '/tmp/repo-a',
        fingerprint: 'fp-wal-busy',
        filePatterns: ['runtime/memory.mts'],
        errorSignature: 'SQLITE_BUSY',
        ruleText: 'Always configure busy_timeout=5000 alongside WAL mode.',
        sourceSha: 'sha111',
      })
      assert.equal(first.deduplicated, false)
      assert.equal(first.hitCount, 1)
      assert.equal(first.recallCount, 0)
      assert.equal(first.status, 'candidate')

      const second = store.retain({
        repo: '/tmp/repo-a',
        fingerprint: 'fp-wal-busy',
        filePatterns: ['runtime/blackboard.mts', 'runtime/memory.mts'],
        errorSignature: 'SQLITE_BUSY',
        ruleText: 'Always configure busy_timeout=5000 alongside WAL mode.',
        sourceSha: 'sha222',
      })
      assert.equal(second.deduplicated, true)
      assert.equal(second.id, first.id)
      assert.equal(second.hitCount, 2)
      assert.equal(second.sourceSha, 'sha222')
      assert.deepEqual(second.filePatterns, ['runtime/memory.mts', 'runtime/blackboard.mts'])

      // Auto-fingerprint deduplication when fingerprint is omitted
      const auto1 = store.retain({
        repo: '/tmp/repo-a',
        errorSignature: 'ERR_PATH',
        ruleText: 'Use path.resolve before joining.',
        filePatterns: ['runtime/*.mts'],
      })
      const auto2 = store.retain({
        repo: '/tmp/repo-a',
        errorSignature: 'ERR_PATH',
        ruleText: 'Use path.resolve before joining.',
        filePatterns: ['runtime/*.mts'],
      })
      assert.equal(auto1.deduplicated, false)
      assert.equal(auto2.deduplicated, true)
      assert.equal(auto2.id, auto1.id)
      assert.equal(auto2.hitCount, 2)
    } finally {
      store.close()
    }
  })
})

test('recall supports both FTS5 and fallback BM25 scoring, path/error matching, maxChars cap, and recallCount tracking', () => {
  withTempDir(dir => {
    const dbPath = join(dir, 'recall.sqlite3')
    const store = new CompoundMemoryStore(dbPath)
    try {
      const l1 = store.retain({
        repo: 'repo-x',
        filePatterns: ['runtime/mem*.mts'],
        errorSignature: 'ERR_SQLITE_LOCK',
        ruleText: 'Enable WAL journal mode and busy_timeout to eliminate sqlite database locked errors.',
        status: 'promoted',
      })
      const l2 = store.retain({
        repo: 'repo-x',
        filePatterns: ['runtime/driver.mts'],
        errorSignature: 'ERR_SHELL_INJECTION',
        ruleText: 'Never pass untrusted prompt strings into shell interpolation; use execFile argv arrays.',
      })
      const l3 = store.retain({
        repo: 'repo-x',
        filePatterns: ['runtime/other.mts'],
        errorSignature: 'ERR_SQLITE_SYNTAX',
        ruleText: 'Sanitize FTS5 MATCH queries so punctuation never triggers sqlite syntax errors.',
      })
      store.retain({
        repo: 'repo-x',
        filePatterns: ['runtime/stale.mts'],
        errorSignature: 'ERR_SQLITE_OLD',
        ruleText: 'Deprecated sqlite advice that should not surface by default.',
        status: 'deprecated',
      })

      // 1. FTS5 recall with path + errorSignature + strict maxChars cap
      const ftsRes = store.recall('sqlite errors', {
        repo: 'repo-x',
        paths: ['runtime/memory.mts'],
        errorSignature: 'ERR_SQLITE_LOCK',
        maxChars: 130,
        maxItems: 5,
      })
      assert.equal(ftsRes.mode, 'fts5')
      assert.ok(ftsRes.items.length >= 1)
      assert.equal(ftsRes.items[0].id, l1.id)
      assert.ok(ftsRes.totalChars <= 130, `expected totalChars <= 130, got ${ftsRes.totalChars}`)
      assert.equal(ftsRes.text.length, ftsRes.totalChars)
      assert.equal(ftsRes.items.some(i => i.status === 'deprecated'), false)

      // recallCount incremented only for actually returned items
      assert.equal(store.getById(l1.id)?.recallCount, 1)
      assert.equal(store.getById(l2.id)?.recallCount, 0)

      // 2. Pure path + errorSignature recall without text query
      const pathRes = store.recall('', {
        paths: ['runtime/driver.mts'],
        errorSignature: 'ERR_SHELL_INJECTION',
        maxItems: 2,
      })
      assert.equal(pathRes.items.length, 1)
      assert.equal(pathRes.items[0].id, l2.id)

      // 3. maxItems cap enforcement
      const cappedItems = store.recall('sqlite', {
        repo: 'repo-x',
        maxItems: 1,
        maxChars: 2000,
      })
      assert.equal(cappedItems.items.length, 1)
      assert.equal(cappedItems.truncated, true)

      // 4. Unrelated query returns empty
      const emptyRes = store.recall('quantum_flux_nonexistent_token_xyz')
      assert.equal(emptyRes.items.length, 0)
      assert.equal(emptyRes.totalChars, 0)

      // Check l3 exists and didn't crash
      assert.ok(l3.id)
    } finally {
      store.close()
    }

    // 5. Fallback tokenized LIKE + JS BM25 scorer when FTS5 is unavailable
    const fallbackStore = new CompoundMemoryStore(dbPath, { forceDisableFts5: true })
    try {
      assert.equal(fallbackStore.ftsAvailable, false)
      const fbRes = fallbackStore.recall('sqlite FTS5 punctuation', {
        repo: 'repo-x',
        maxChars: 220,
        maxItems: 5,
      })
      assert.equal(fbRes.mode, 'fallback_bm25')
      assert.ok(fbRes.items.length >= 1)
      assert.ok(fbRes.totalChars <= 220)
      assert.ok(fbRes.items.some(i => i.errorSignature === 'ERR_SQLITE_SYNTAX' || i.errorSignature === 'ERR_SQLITE_LOCK'))

      // Deprecated included only when explicitly requested
      const depRes = fallbackStore.recall('Deprecated sqlite advice', {
        repo: 'repo-x',
        includeDeprecated: true,
      })
      assert.ok(depRes.items.some(i => i.status === 'deprecated'))
    } finally {
      fallbackStore.close()
    }
  })
})

test('ingestBlackboard reads harness_issues and invariant/decision/finding entries idempotently', () => {
  withTempDir(dir => {
    const repoDir = join(dir, 'sample-repo')
    const gitDir = join(repoDir, '.git')
    mkdirSync(gitDir, { recursive: true })
    const bbPath = join(gitDir, 'rsi-blackboard.sqlite3')

    const bb = new DatabaseSync(bbPath)
    try {
      bb.exec(`
        CREATE TABLE entries (
          id TEXT PRIMARY KEY,
          topic TEXT NOT NULL,
          kind TEXT NOT NULL,
          author TEXT NOT NULL,
          candidate_sha TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          created_at_iso TEXT NOT NULL
        );
        CREATE TABLE harness_issues (
          id TEXT PRIMARY KEY,
          category TEXT NOT NULL,
          reporter TEXT NOT NULL,
          summary TEXT NOT NULL,
          detail TEXT NOT NULL,
          evidence_ref TEXT NOT NULL,
          status TEXT NOT NULL,
          created_at_iso TEXT NOT NULL,
          resolved_at_iso TEXT
        );
      `)
      bb.prepare(
        `INSERT INTO harness_issues (id, category, reporter, summary, detail, evidence_ref, status, created_at_iso, resolved_at_iso)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        'hi-1',
        'tool_failure',
        'worker-1',
        'TypeScript erasableSyntaxOnly violation',
        'Avoid parameter properties in runtime/driver.mts',
        'runtime/driver.mts',
        'open',
        '2026-12-01T00:00:00.000Z',
        null,
      )
      // Second distinct issue with identical summary/detail to verify deduplication increments hitCount
      bb.prepare(
        `INSERT INTO harness_issues (id, category, reporter, summary, detail, evidence_ref, status, created_at_iso, resolved_at_iso)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        'hi-2',
        'tool_failure',
        'worker-2',
        'TypeScript erasableSyntaxOnly violation',
        'Avoid parameter properties in runtime/driver.mts',
        'runtime/driver.mts',
        'open',
        '2026-12-02T00:00:00.000Z',
        null,
      )

      const insertEntry = bb.prepare(
        `INSERT INTO entries (id, topic, kind, author, candidate_sha, payload_json, created_at_iso)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      insertEntry.run(
        'e-inv',
        'safety',
        'invariant',
        'coord',
        'abc1234',
        JSON.stringify({ invariant: 'Never weaken test assertions to pass CI', files: ['runtime/test_watch.mts'] }),
        '2026-12-03T00:00:00.000Z',
      )
      insertEntry.run(
        'e-dec',
        'architecture',
        'decision',
        'coord',
        'abc1234',
        JSON.stringify({ decision: 'Use node:sqlite WAL with FTS5 and JS BM25 fallback', path: 'runtime/memory.mts' }),
        '2026-12-03T01:00:00.000Z',
      )
      insertEntry.run(
        'e-find',
        'perf',
        'finding',
        'verifier',
        'def5678',
        JSON.stringify({ finding: 'Quote FTS5 tokens to prevent hyphen syntax errors', errorSignature: 'ERR_FTS5_SYNTAX' }),
        '2026-12-03T02:00:00.000Z',
      )
      // Non-ingested kind ('note') should be ignored
      insertEntry.run(
        'e-note',
        'chat',
        'note',
        'worker-1',
        '',
        JSON.stringify({ note: 'Just a transient status note' }),
        '2026-12-03T03:00:00.000Z',
      )
    } finally {
      bb.close()
    }

    const store = new CompoundMemoryStore(join(dir, 'mem.sqlite3'))
    try {
      const firstRun = store.ingestBlackboard(repoDir)
      assert.equal(firstRun.found, true)
      assert.equal(firstRun.issuesRead, 2)
      assert.equal(firstRun.entriesRead, 3)
      assert.equal(firstRun.ingested, 4)
      assert.equal(firstRun.deduplicated, 1)
      assert.equal(firstRun.skipped, 0)

      // Second run must be completely idempotent (no hitCount inflation)
      const secondRun = store.ingestBlackboard(repoDir)
      assert.equal(secondRun.found, true)
      assert.equal(secondRun.ingested, 0)
      assert.equal(secondRun.deduplicated, 0)
      assert.equal(secondRun.skipped, 5)

      const stats = store.stats()
      assert.equal(stats.totalLessons, 4)
      assert.equal(stats.totalHits, 5)

      // Resolving hi-1 updates metadata without inflating hitCount
      const bbMut = new DatabaseSync(bbPath)
      try {
        bbMut
          .prepare("UPDATE harness_issues SET status = 'resolved', resolved_at_iso = ? WHERE id = 'hi-1'")
          .run('2026-12-04T00:00:00.000Z')
      } finally {
        bbMut.close()
      }
      store.ingestBlackboard(repoDir)
      assert.equal(store.stats().totalHits, 5)

      // Missing blackboard returns found: false gracefully
      const missingRun = store.ingestBlackboard(join(dir, 'no-such-repo'))
      assert.equal(missingRun.found, false)
      assert.equal(missingRun.ingested, 0)
    } finally {
      store.close()
    }
  })
})

test('compile groups recurring friction into <= 1600 char candidate skill patches', () => {
  withTempDir(dir => {
    const store = new CompoundMemoryStore(join(dir, 'compile.sqlite3'))
    try {
      // Single-hit lesson should not be compiled with default minHits=2
      store.retain({
        repo: '/tmp/repo-c',
        errorSignature: 'ERR_ONE_OFF',
        ruleText: 'One-off friction should stay out of compiled patch.',
        hitCount: 1,
      })

      // Multiple recurring lessons under the same error category, including long rules
      for (let i = 0; i < 8; i += 1) {
        const longDetail = 'verify_boundary_guard '.repeat(14).trim()
        store.retain({
          repo: '/tmp/repo-c',
          fingerprint: `fp-rec-${i}`,
          filePatterns: [`runtime/mod-${i}.mts`],
          errorSignature: `ERR_BOUNDARY: case_${i}`,
          ruleText: `Rule ${i}: ${longDetail}`,
          hitCount: 2 + (i % 3),
        })
      }

      // Single giant recurring lesson (>1600 chars) must still fit <= 1600
      store.retain({
        repo: '/tmp/repo-c',
        fingerprint: 'fp-giant',
        filePatterns: ['runtime/giant.mts'],
        errorSignature: 'ERR_GIANT: overflow',
        ruleText: 'giant_token '.repeat(220).trim(),
        hitCount: 5,
      })

      const compiled = store.compile({ repo: '/tmp/repo-c' })
      assert.equal(compiled.minHits, 2)
      assert.equal(compiled.maxChars, 1600)
      assert.ok(compiled.patchCount >= 2)
      for (const patch of compiled.patches) {
        assert.ok(patch.charCount <= 1600, `patch ${patch.id} exceeded 1600 chars: ${patch.charCount}`)
        assert.ok(patch.patchText.length <= 1600)
        assert.equal(patch.patchText.length, patch.charCount)
        assert.equal(patch.ratchetCandidate.kind, 'skill_patch')
        assert.equal(patch.ratchetCandidate.content, patch.patchText)
        assert.ok(!patch.lessonIds.some(id => patch.patchText.includes('One-off friction')))
      }
      assert.equal(
        compiled.patches.some(p => p.patchText.includes('One-off friction')),
        false,
      )
    } finally {
      store.close()
    }
  })
})

test('prune deprecates TTL-expired lessons and lessons referencing deleted repo paths on disk', () => {
  withTempDir(dir => {
    const repoDir = join(dir, 'active-repo')
    mkdirSync(join(repoDir, 'src'), { recursive: true })
    const liveFile = join(repoDir, 'src', 'live.mts')
    const deletedFile = join(repoDir, 'src', 'obsolete.mts')
    writeFileSync(liveFile, 'export const ok = true\n', 'utf8')
    writeFileSync(deletedFile, 'export const old = true\n', 'utf8')

    const store = new CompoundMemoryStore(join(dir, 'prune.sqlite3'))
    try {
      const fresh = store.retain({
        repo: repoDir,
        filePatterns: ['src/live.mts'],
        errorSignature: 'ERR_LIVE',
        ruleText: 'Fresh lesson on existing file.',
        lastVerifiedAt: '2026-12-08T00:00:00.000Z',
      })
      const expired = store.retain({
        repo: repoDir,
        filePatterns: ['src/live.mts'],
        errorSignature: 'ERR_OLD',
        ruleText: 'Stale lesson past TTL.',
        lastVerifiedAt: '2026-10-01T00:00:00.000Z',
      })
      const deletedPathLesson = store.retain({
        repo: repoDir,
        filePatterns: ['src/obsolete.mts'],
        errorSignature: 'ERR_DELETED_FILE',
        ruleText: 'Lesson pointing to a file that gets deleted.',
        lastVerifiedAt: '2026-12-08T00:00:00.000Z',
      })
      const deletedRepoLesson = store.retain({
        repo: join(dir, 'removed-repo'),
        filePatterns: ['src/any.mts'],
        errorSignature: 'ERR_DELETED_REPO',
        ruleText: 'Lesson for a repo directory that no longer exists.',
        lastVerifiedAt: '2026-12-08T00:00:00.000Z',
      })

      // Delete the obsolete file from disk
      unlinkSync(deletedFile)

      const dry = store.prune({ ttlDays: 30, nowIso: '2026-12-09T00:00:00.000Z', dryRun: true })
      assert.equal(dry.dryRun, true)
      assert.equal(dry.prunedCount, 3)
      assert.equal(store.getById(expired.id)?.status, 'candidate')

      const res = store.prune({ ttlDays: 30, nowIso: '2026-12-09T00:00:00.000Z' })
      assert.equal(res.dryRun, false)
      assert.equal(res.prunedCount, 3)
      assert.equal(res.ttlPrunedCount, 1)
      assert.equal(res.deletedPathPrunedCount, 2)

      assert.equal(store.getById(fresh.id)?.status, 'candidate')
      assert.equal(store.getById(expired.id)?.status, 'deprecated')
      assert.equal(store.getById(deletedPathLesson.id)?.status, 'deprecated')
      assert.equal(store.getById(deletedRepoLesson.id)?.status, 'deprecated')

      const stats = store.stats()
      assert.equal(stats.byStatus.candidate, 1)
      assert.equal(stats.byStatus.deprecated, 3)
      assert.equal(stats.byRepo[repoDir], 3)
    } finally {
      store.close()
    }
  })
})

test('CLI supports retain, ingest-blackboard, recall, compile, prune, and stats with JSON stdout', () => {
  withTempDir(dir => {
    const dbPath = join(dir, 'cli-mem.sqlite3')
    const repoDir = join(dir, 'cli-repo')
    mkdirSync(join(repoDir, '.git'), { recursive: true })
    writeFileSync(join(repoDir, 'alive.mts'), 'export {}\n', 'utf8')

    const bb = new DatabaseSync(join(repoDir, '.git', 'rsi-blackboard.sqlite3'))
    try {
      bb.exec(`
        CREATE TABLE entries (id TEXT PRIMARY KEY, topic TEXT NOT NULL, kind TEXT NOT NULL, author TEXT NOT NULL, candidate_sha TEXT NOT NULL, payload_json TEXT NOT NULL, created_at_iso TEXT NOT NULL);
        CREATE TABLE harness_issues (id TEXT PRIMARY KEY, category TEXT NOT NULL, reporter TEXT NOT NULL, summary TEXT NOT NULL, detail TEXT NOT NULL, evidence_ref TEXT NOT NULL, status TEXT NOT NULL, created_at_iso TEXT NOT NULL, resolved_at_iso TEXT);
      `)
      bb.prepare(
        `INSERT INTO entries VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        'cli-inv-1',
        'cli',
        'invariant',
        'coord',
        'sha-cli',
        JSON.stringify({ invariant: 'Always emit valid JSON on stdout from CLI', files: ['alive.mts'] }),
        '2026-12-08T00:00:00.000Z',
      )
    } finally {
      bb.close()
    }

    const runCli = (args: string[], extraEnv: Record<string, string> = {}) => {
      const stdout = execFileSync(process.execPath, [MEMORY_SCRIPT_PATH, ...args], {
        encoding: 'utf8',
        env: { ...process.env, ...extraEnv },
      })
      return JSON.parse(stdout) as Record<string, unknown>
    }

    // Use RSI_MEMORY_DB for retain (twice to build recurrence)
    const r1 = runCli(
      ['retain', '--repo', repoDir, '--error', 'ERR_JSON', '--rule', 'Always emit valid JSON on stdout', '--files', 'alive.mts'],
      { RSI_MEMORY_DB: dbPath },
    )
    assert.equal(r1.ok, true)
    assert.equal(r1.hitCount, 1)

    const r2 = runCli(
      ['retain', '--repo', repoDir, '--error', 'ERR_JSON', '--rule', 'Always emit valid JSON on stdout', '--files', 'alive.mts'],
      { RSI_MEMORY_DB: dbPath },
    )
    assert.equal(r2.ok, true)
    assert.equal(r2.hitCount, 2)
    assert.equal(r2.deduplicated, true)

    const ing = runCli(['ingest-blackboard', '--db', dbPath, '--repo', repoDir])
    assert.equal(ing.ok, true)
    assert.equal(ing.ingested, 1)

    const rec = runCli(['recall', '--db', dbPath, '--query', 'JSON stdout', '--max-chars', '200'])
    assert.equal(rec.ok, true)
    assert.ok(Array.isArray(rec.items) && rec.items.length >= 1)
    assert.ok(Number(rec.totalChars) <= 200)

    const comp = runCli(['compile', '--db', dbPath, '--repo', repoDir, '--min-hits', '2'])
    assert.equal(comp.ok, true)
    assert.equal(comp.patchCount, 1)

    const prn = runCli(['prune', '--db', dbPath, '--ttl-days', '30', '--now', '2026-12-09T00:00:00.000Z'])
    assert.equal(prn.ok, true)
    assert.equal(prn.prunedCount, 0)

    const st = runCli(['stats', '--db', dbPath])
    assert.equal(st.ok, true)
    assert.equal(st.totalLessons, 2)
    assert.equal(st.totalHits, 3)
  })
})

test('cjkBigramize preserves ASCII/paths and expands Han runs into 2-grams for FTS5 and BM25 fallback recall', () => {
  assert.equal(cjkBigramize('runtime/memory.mts ERR_WAL'), 'runtime/memory.mts ERR_WAL')
  assert.equal(cjkBigramize('的'), '的')
  assert.equal(
    cjkBigramize('导出任务重复触发后生成两张同名报表'),
    '导出 出任 任务 务重 重复 复触 触发 发后 后生 生成 成两 两张 张同 同名 名报 报表',
  )

  withTempDir(dir => {
    const dbPath = join(dir, 'cjk-mem.sqlite3')
    const store = new CompoundMemoryStore(dbPath)
    let cardLessonId = ''
    let tzLessonId = ''
    try {
      const lCard = store.retain({
        repo: 'demo-service',
        filePatterns: ['apps/control-plane/approval.py'],
        errorSignature: 'ERR_DUP_CARD',
        ruleText: '导出任务重复触发后生成两张同名报表',
        lastVerifiedAt: '2026-12-09T00:00:01.000Z',
      })
      const lTz = store.retain({
        repo: 'demo-service',
        filePatterns: ['apps/control-plane/schedule.py'],
        errorSignature: 'ERR_TZ_UTC',
        ruleText: '定时任务确认时丢弃本地时区落成UTC',
        lastVerifiedAt: '2026-12-09T00:00:02.000Z',
      })
      cardLessonId = lCard.id
      tzLessonId = lTz.id

      const q1 = store.recall('报表重复', { repo: 'demo-service', maxChars: 120 })
      assert.equal(q1.mode, 'fts5')
      assert.equal(q1.items[0]?.id, cardLessonId)
      assert.ok(q1.totalChars <= 120)

      const q2 = store.recall('导出重复', { repo: 'demo-service' })
      assert.equal(q2.mode, 'fts5')
      assert.equal(q2.items[0]?.id, cardLessonId)

      const q3 = store.recall('时区确认', { repo: 'demo-service' })
      assert.equal(q3.mode, 'fts5')
      assert.equal(q3.items[0]?.id, tzLessonId)
    } finally {
      store.close()
    }

    const fbStore = new CompoundMemoryStore(dbPath, { forceDisableFts5: true })
    try {
      assert.equal(fbStore.ftsAvailable, false)
      const fb1 = fbStore.recall('报表重复', { repo: 'demo-service', maxChars: 120 })
      assert.equal(fb1.mode, 'fallback_bm25')
      assert.equal(fb1.items[0]?.id, cardLessonId)
      assert.ok(fb1.totalChars <= 120)

      const fb2 = fbStore.recall('导出重复', { repo: 'demo-service' })
      assert.equal(fb2.items[0]?.id, cardLessonId)

      const fb3 = fbStore.recall('时区确认', { repo: 'demo-service' })
      assert.equal(fb3.items[0]?.id, tzLessonId)
    } finally {
      fbStore.close()
    }
  })
})

test('CompoundMemoryStore automatically migrates v1 DB to fts_version=2 without losing lessons', () => {
  withTempDir(dir => {
    const dbPath = join(dir, 'v1-legacy.sqlite3')
    const legacy = new DatabaseSync(dbPath)
    try {
      legacy.exec(`
        CREATE TABLE lessons (
          id TEXT PRIMARY KEY,
          repo TEXT NOT NULL,
          fingerprint TEXT NOT NULL UNIQUE,
          file_patterns_json TEXT NOT NULL,
          error_signature TEXT NOT NULL,
          rule_text TEXT NOT NULL,
          source_sha TEXT NOT NULL,
          hit_count INTEGER NOT NULL DEFAULT 1,
          recall_count INTEGER NOT NULL DEFAULT 0,
          last_verified_at TEXT NOT NULL,
          status TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE VIRTUAL TABLE lessons_fts USING fts5(
          id UNINDEXED, repo, fingerprint, file_patterns, error_signature, rule_text, tokenize='unicode61'
        );
      `)
      // Simulate a v1 un-bigramized Chinese row in both lessons and lessons_fts (no meta table yet)
      legacy
        .prepare(
          `INSERT INTO lessons (id, repo, fingerprint, file_patterns_json, error_signature, rule_text, source_sha, hit_count, recall_count, last_verified_at, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          'mem-v1-cjk',
          'demo-service',
          'fp-v1-cjk',
          '["apps/control-plane/approval.py"]',
          'ERR_DUP_CARD',
          '导出任务重复触发后生成两张同名报表',
          'sha-v1',
          2,
          0,
          '2026-12-09T00:00:00.000Z',
          'candidate',
          '2026-12-09T00:00:00.000Z',
          '2026-12-09T00:00:00.000Z',
        )
      legacy
        .prepare(
          `INSERT INTO lessons_fts (id, repo, fingerprint, file_patterns, error_signature, rule_text)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(
          'mem-v1-cjk',
          'demo-service',
          'fp-v1-cjk',
          'apps/control-plane/approval.py',
          'ERR_DUP_CARD',
          '导出任务重复触发后生成两张同名报表',
        )
    } finally {
      legacy.close()
    }

    const upgraded = new CompoundMemoryStore(dbPath)
    try {
      assert.equal(upgraded.stats().totalLessons, 1)
      assert.equal(upgraded.getById('mem-v1-cjk')?.hitCount, 2)
      const rec = upgraded.recall('报表重复', { repo: 'demo-service' })
      assert.equal(rec.mode, 'fts5')
      assert.equal(rec.items.length, 1)
      assert.equal(rec.items[0].id, 'mem-v1-cjk')
    } finally {
      upgraded.close()
    }

    const checkMeta = new DatabaseSync(dbPath, { readOnly: true })
    try {
      const row = checkMeta.prepare("SELECT value FROM meta WHERE key = 'fts_version'").get() as { value: string } | undefined
      assert.equal(row?.value, '2')
    } finally {
      checkMeta.close()
    }
  })
})

test('procedural layer enforces contrastive extraction, paired A/B gating, indexed mount recall, and rollback', () => {
  withTempDir(dir => {
    const dbPath = join(dir, 'procedural.sqlite3')
    const store = new CompoundMemoryStore(dbPath)
    let patchId = ''
    try {
      // 1. Insufficient samples in low group -> rejected
      const tooFew = store.extractProceduralCandidates([
        { score: 0.9, summary: 'Clean pass A' },
        { score: 0.85, summary: 'Clean pass B' },
        { score: 0.3, summary: 'Single failure' },
      ])
      assert.equal(tooFew.eligible, false)
      assert.equal(tooFew.reason, 'insufficient_samples')

      // 2. Insufficient mean score gap -> rejected
      const smallGap = store.extractProceduralCandidates(
        [
          { score: 0.68, summary: 'Pass 1' },
          { score: 0.66, summary: 'Pass 2' },
          { score: 0.56, summary: 'Fail 1' },
          { score: 0.54, summary: 'Fail 2' },
        ],
        { highThreshold: 0.65, lowThreshold: 0.6, minMeanScoreGap: 0.25 },
      )
      assert.equal(smallGap.eligible, false)
      assert.equal(smallGap.reason, 'insufficient_score_gap')

      // 3. Eligible contrastive batch -> retains lessons & stores candidate patch
      const extracted = store.extractProceduralCandidates(
        [
          { score: 0.92, ruleText: 'Use atomic temp write + rename for lockfiles', filePatterns: ['runtime/dials.mts'] },
          { score: 0.88, ruleText: 'Keep deterministic offline fallback for judge', filePatterns: ['runtime/judge.mts'] },
          {
            score: 0.3,
            errorSignature: 'ERR_REGEX_UNESCAPED',
            ruleText: 'Never build unescaped new RegExp from user anti-examples',
            filePatterns: ['runtime/judge.mts'],
          },
          {
            score: 0.2,
            errorSignature: 'ERR_REGEX_UNESCAPED',
            ruleText: 'Use case-insensitive literal includes instead of raw RegExp',
            filePatterns: ['runtime/judge.mts'],
          },
        ],
        { repo: '/tmp/riff-repo' },
      )
      assert.equal(extracted.eligible, true)
      assert.equal(extracted.reason, 'extracted')
      assert.equal(extracted.patches.length, 1)
      const patch = extracted.patches[0]
      patchId = patch.id
      assert.equal(patch.status, 'candidate')
      assert.equal(patch.abVerified, false)
      assert.ok(patch.scoreGap >= 0.6)

      // 4. Unverified patch refuses mount unless force: true
      assert.throws(() => store.mountPatch(patchId), /paired A\/B verification required/)

      // 5. Paired A/B rejects any individual regression
      const failedReg = store.verifyPatchPairedAB(patchId, [
        { caseId: 'c1', baselineScore: 0.7, treatmentScore: 0.95 },
        { caseId: 'c2', baselineScore: 0.8, treatmentScore: 0.78 },
      ])
      assert.equal(failedReg.passed, false)
      assert.equal(failedReg.reason, 'individual_regression_detected')
      assert.equal(failedReg.regressions, 1)
      assert.equal(failedReg.patch.abVerified, false)

      // 6. Paired A/B rejects insufficient mean delta
      const failedDelta = store.verifyPatchPairedAB(
        patchId,
        [
          { caseId: 'c1', baselineScore: 0.7, treatmentScore: 0.72 },
          { caseId: 'c2', baselineScore: 0.8, treatmentScore: 0.81 },
        ],
        { minMeanDelta: 0.05 },
      )
      assert.equal(failedDelta.passed, false)
      assert.equal(failedDelta.reason, 'insufficient_mean_delta')

      // 7. Clean paired A/B passes and unlocks mountPatch
      const passedAb = store.verifyPatchPairedAB(patchId, [
        { caseId: 'c1', baselineScore: 0.7, treatmentScore: 0.85 },
        { caseId: 'c2', baselineScore: 0.75, treatmentScore: 0.85 },
      ])
      assert.equal(passedAb.passed, true)
      assert.equal(passedAb.patch.abVerified, true)

      const mounted = store.mountPatch(patchId)
      assert.equal(mounted.status, 'mounted')
      assert.ok(mounted.mountedAt)

      // 8. Indexed mounted patch recall via FTS5
      const recalledFts = store.recallMountedPatches({
        repo: '/tmp/riff-repo',
        paths: ['runtime/judge.mts'],
        query: 'RegExp anti-examples',
      })
      assert.equal(recalledFts.mode, 'fts5')
      assert.equal(recalledFts.items.length, 1)
      assert.equal(recalledFts.items[0].id, patchId)
    } finally {
      store.close()
    }

    // 9. Fallback indexed recall (forceDisableFts5) + unmount & rollback
    const fbStore = new CompoundMemoryStore(dbPath, { forceDisableFts5: true })
    try {
      const recalledFb = fbStore.recallMountedPatches({
        repo: '/tmp/riff-repo',
        query: 'RegExp',
      })
      assert.equal(recalledFb.mode, 'fallback_index')
      assert.equal(recalledFb.items.length, 1)
      assert.equal(recalledFb.items[0].id, patchId)

      const disabled = fbStore.unmountPatch(patchId)
      assert.equal(disabled.status, 'disabled')
      assert.equal(fbStore.recallMountedPatches({ repo: '/tmp/riff-repo' }).items.length, 0)

      // Force mount works without re-verifying, then one-click rollback
      const remounted = fbStore.mountPatch(patchId, { force: true })
      assert.equal(remounted.status, 'mounted')
      const rolledBack = fbStore.rollbackPatch(patchId, 'false_positive_in_canary')
      assert.equal(rolledBack.status, 'rolled_back')
      assert.equal(rolledBack.rollbackReason, 'false_positive_in_canary')
      assert.ok(rolledBack.rolledBackAt)
      assert.equal(fbStore.listPatches({ status: 'rolled_back' }).length, 1)
    } finally {
      fbStore.close()
    }
  })
})

test('semantic_taste layer ingests inbox selections, deduplicates confidence, recalls, and retires', () => {
  withTempDir(dir => {
    const dbPath = join(dir, 'taste.sqlite3')
    const store = new CompoundMemoryStore(dbPath)
    try {
      const first = store.recordTasteSelection({
        repo: '/tmp/riff-repo',
        domain: 'ui',
        chosenLabel: 'Orbital Halftone Monochrome',
        chosenSummary: 'Crisp dark slate with hairline borders',
        rejectedLabels: ['Neon Rainbow Cards', 'Rounded Pastel Pills'],
        rejectedSummaries: ['High-saturation gradients', 'Playful bubbles'],
        annotation: 'Matches technical control-tower aesthetic',
        cardId: 'card-bok-1',
      })
      assert.equal(first.records.length, 2)
      assert.equal(first.records[0].confidence, 0.6)
      assert.equal(first.records[0].evidenceCount, 1)
      assert.deepEqual(first.anchors, ['Orbital Halftone Monochrome: Crisp dark slate with hairline borders'])
      assert.equal(first.antiExamples.length, 2)

      // Repeat selection of same preference boosts evidenceCount and confidence
      const repeated = store.recordTasteSelection({
        repo: '/tmp/riff-repo',
        domain: 'ui',
        chosenLabel: 'Orbital Halftone Monochrome',
        chosenSummary: 'Crisp dark slate with hairline borders',
        rejectedLabels: ['Neon Rainbow Cards'],
        rejectedSummaries: ['High-saturation gradients'],
        cardId: 'card-bok-2',
      })
      assert.equal(repeated.records[0].evidenceCount, 2)
      assert.equal(repeated.records[0].confidence, 0.7)

      const recalled = store.recallTaste({
        repo: '/tmp/riff-repo',
        domain: 'ui',
        query: 'monochrome',
      })
      assert.equal(recalled.items.length, 2)
      assert.equal(recalled.items[0].confidence, 0.7)
      assert.ok(recalled.antiExamples.some(a => a.includes('Neon Rainbow Cards')))

      // Retire one preference and verify recallTaste excludes retired items
      const retired = store.retireTaste(recalled.items[1].id)
      assert.equal(retired.status, 'retired')
      assert.equal(store.recallTaste({ repo: '/tmp/riff-repo', domain: 'ui' }).items.length, 1)
      assert.equal(store.listTaste({ status: 'retired' }).length, 1)
    } finally {
      store.close()
    }
  })
})

test('CLI supports procedural patch lifecycle and semantic_taste commands', () => {
  withTempDir(dir => {
    const dbPath = join(dir, 'cli-dual.sqlite3')
    const store = new CompoundMemoryStore(dbPath)
    const extracted = store.extractProceduralCandidates([
      { score: 0.9, ruleText: 'Good pattern A', filePatterns: ['runtime/a.mts'] },
      { score: 0.85, ruleText: 'Good pattern B', filePatterns: ['runtime/a.mts'] },
      { score: 0.25, ruleText: 'Bad pattern 1', filePatterns: ['runtime/a.mts'] },
      { score: 0.2, ruleText: 'Bad pattern 2', filePatterns: ['runtime/a.mts'] },
    ])
    const patchId = extracted.patches[0].id
    store.close()

    const runCli = (args: string[]) => {
      const stdout = execFileSync(process.execPath, [MEMORY_SCRIPT_PATH, ...args], { encoding: 'utf8' })
      return JSON.parse(stdout) as Record<string, unknown>
    }

    const listRes = runCli(['patches', '--db', dbPath])
    assert.equal(listRes.ok, true)
    assert.equal((listRes.patches as unknown[]).length, 1)

    const abRes = runCli([
      'ab-verify',
      '--db',
      dbPath,
      '--id',
      patchId,
      '--cases',
      JSON.stringify([{ baselineScore: 0.6, treatmentScore: 0.85 }]),
    ])
    assert.equal(abRes.ok, true)
    assert.equal(abRes.passed, true)

    const mountRes = runCli(['mount-patch', '--db', dbPath, '--id', patchId])
    assert.equal((mountRes.patch as { status: string }).status, 'mounted')

    const unmountRes = runCli(['unmount-patch', '--db', dbPath, '--id', patchId])
    assert.equal((unmountRes.patch as { status: string }).status, 'disabled')

    const rollbackRes = runCli(['rollback-patch', '--db', dbPath, '--id', patchId, '--reason', 'cli_test'])
    assert.equal((rollbackRes.patch as { status: string }).status, 'rolled_back')

    const tasteRec = runCli([
      'taste-record',
      '--db',
      dbPath,
      '--domain',
      'architecture',
      '--chosen',
      'Thin adapters',
      '--rejected',
      'Monolithic god object',
      '--annotation',
      'Keep modules small',
    ])
    assert.equal(tasteRec.ok, true)

    const tasteRecall = runCli(['taste-recall', '--db', dbPath, '--domain', 'architecture'])
    assert.equal(tasteRecall.ok, true)
    assert.equal((tasteRecall.items as unknown[]).length, 1)

    const tasteList = runCli(['taste-list', '--db', dbPath])
    assert.equal(tasteList.ok, true)
    assert.equal((tasteList.items as unknown[]).length, 1)
  })
})
