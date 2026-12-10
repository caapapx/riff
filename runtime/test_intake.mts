import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { DEFAULT_EXECUTION_DIALS } from './dials.mts'
import { DiscoveryScheduler } from './driver.mts'
import {
  BACKLOG_SCHEMA,
  INTENT_SCHEMA,
  compileIntent,
  inspectPrototypeFile,
  inspectReferenceRepo,
  resolveBacklogPath,
  resolveIntentPath,
  runCli,
  type IntakeCompilerPort,
} from './intake.mts'

function makeTmpDir(prefix = 'rsi-intake-test-'): string {
  return mkdtempSync(join(tmpdir(), prefix))
}

function makeMinimalPng(width: number, height: number): Buffer {
  const buf = Buffer.alloc(24)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0)
  buf.writeUInt32BE(13, 8)
  buf.write('IHDR', 12, 'ascii')
  buf.writeUInt32BE(width, 16)
  buf.writeUInt32BE(height, 20)
  return buf
}

function makeMinimalJpeg(width: number, height: number): Buffer {
  // SOI (FF D8) + SOF0 (FF C0, len=11, precision=8, height, width, 1 component) + EOI (FF D9)
  const buf = Buffer.alloc(17)
  buf[0] = 0xff
  buf[1] = 0xd8
  buf[2] = 0xff
  buf[3] = 0xc0
  buf.writeUInt16BE(11, 4)
  buf[6] = 8
  buf.writeUInt16BE(height, 7)
  buf.writeUInt16BE(width, 9)
  buf[11] = 1
  buf[15] = 0xff
  buf[16] = 0xd9
  return buf
}

function makeMinimalWebpVp8x(width: number, height: number): Buffer {
  const buf = Buffer.alloc(30)
  buf.write('RIFF', 0, 'ascii')
  buf.writeUInt32LE(22, 4)
  buf.write('WEBP', 8, 'ascii')
  buf.write('VP8X', 12, 'ascii')
  buf.writeUInt32LE(10, 16)
  const w = width - 1
  const h = height - 1
  buf[24] = w & 0xff
  buf[25] = (w >> 8) & 0xff
  buf[26] = (w >> 16) & 0xff
  buf[27] = h & 0xff
  buf[28] = (h >> 8) & 0xff
  buf[29] = (h >> 16) & 0xff
  return buf
}

test('inspectPrototypeFile extracts HTML/SVG DOM and PNG/JPEG/WEBP image dimensions offline', () => {
  const dir = makeTmpDir()
  try {
    writeFileSync(
      join(dir, 'mockup.html'),
      `<!doctype html><html><head><title>Control Tower</title><style>:root { --bg-panel: #111; --accent-cyan: #0ff; }</style></head><body><header><h1 id="hero-title">Execution Dials</h1></header><main><form id="dials-form" data-testid="dials-panel"><button id="save-btn">Save</button><rsi-slider></rsi-slider></form></main></body></html>`,
      'utf8',
    )
    writeFileSync(
      join(dir, 'wireframe.svg'),
      `<svg viewBox="0 0 800 600"><title>Grid</title><rect id="panel-a" width="100" height="50"/></svg>`,
      'utf8',
    )
    writeFileSync(join(dir, 'shot.png'), makeMinimalPng(1440, 900))
    writeFileSync(join(dir, 'shot.jpg'), makeMinimalJpeg(1024, 768))
    writeFileSync(join(dir, 'shot.webp'), makeMinimalWebpVp8x(640, 480))

    const html = inspectPrototypeFile('mockup.html', dir)
    assert.equal(html.kind, 'html')
    assert.equal(html.title, 'Control Tower')
    assert.deepEqual(html.headings, ['Execution Dials'])
    assert.ok(html.domIds.includes('dials-form'))
    assert.ok(html.testIds.includes('dials-panel'))
    assert.ok(html.components.includes('button'))
    assert.ok(html.components.includes('rsi-slider'))
    assert.ok(html.cssTokens.includes('--bg-panel'))

    const svg = inspectPrototypeFile('wireframe.svg', dir)
    assert.equal(svg.kind, 'svg')
    assert.equal(svg.viewBox, '0 0 800 600')
    assert.ok(svg.domIds.includes('panel-a'))

    const png = inspectPrototypeFile('shot.png', dir)
    assert.equal(png.kind, 'image')
    assert.equal(png.width, 1440)
    assert.equal(png.height, 900)

    const jpg = inspectPrototypeFile('shot.jpg', dir)
    assert.equal(jpg.width, 1024)
    assert.equal(jpg.height, 768)

    const webp = inspectPrototypeFile('shot.webp', dir)
    assert.equal(webp.width, 640)
    assert.equal(webp.height, 480)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('inspectReferenceRepo inspects local repo tree and external repo URL/id metadata', () => {
  const dir = makeTmpDir()
  try {
    const refDir = join(dir, 'ref-repo')
    mkdirSync(join(refDir, 'src'), { recursive: true })
    writeFileSync(
      join(refDir, 'package.json'),
      JSON.stringify({ name: 'ref-kit', description: 'Minimal UI kit', scripts: { test: 'node --test' } }),
      'utf8',
    )
    writeFileSync(join(refDir, 'README.md'), '# Ref Kit\nClean monochrome design tokens.', 'utf8')
    writeFileSync(join(refDir, 'src', 'index.ts'), 'export const x = 1\n', 'utf8')

    const localInfo = inspectReferenceRepo('ref-repo', dir)
    assert.equal(localInfo.kind, 'local_repo')
    assert.equal(localInfo.name, 'ref-kit')
    assert.ok(localInfo.scripts.includes('test'))
    assert.ok(localInfo.files.includes('src/index.ts'))

    const ghSlug = inspectReferenceRepo('octocat/hello-world', dir)
    assert.equal(ghSlug.kind, 'repo_id')
    assert.ok(ghSlug.digest.length === 64)

    const ghUrl = inspectReferenceRepo('https://github.com/octocat/hello-world', dir)
    assert.equal(ghUrl.kind, 'remote_url')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('compileIntent computes high ambiguity for vague brief prompt and low ambiguity for detailed multimodal input', async () => {
  const dir = makeTmpDir()
  try {
    const vague = await compileIntent({
      repoRoot: dir,
      prompt: 'polish the app',
      dryRun: true,
      nowIso: '2026-12-10T00:00:00.000Z',
    })
    assert.equal(vague.written, false)
    assert.equal(existsSync(resolveIntentPath(dir)), false)
    assert.equal(existsSync(resolveBacklogPath(dir)), false)
    assert.ok(vague.intent.ambiguity_score >= 0.7, `expected >= 0.7, got ${vague.intent.ambiguity_score}`)
    assert.ok(vague.intent.ambiguity_reasons.includes('prompt_too_brief'))

    // Now create rich multimodal fixtures
    mkdirSync(join(dir, 'src'), { recursive: true })
    mkdirSync(join(dir, 'ref-ui', 'src'), { recursive: true })
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({ name: 'demo', scripts: { typecheck: 'tsc --noEmit', test: 'node --test' } }),
      'utf8',
    )
    writeFileSync(
      join(dir, 'SPEC.md'),
      [
        '# Dials Panel Feature',
        '- [ ] Implement slider endpoints in src/dials-api.ts and return JSON schema',
        '- [ ] Render Dials panel in src/dials-view.ts matching #dials-panel DOM landmarks',
        'Avoid adding redundant secondary helper descriptions.',
      ].join('\n'),
      'utf8',
    )
    writeFileSync(
      join(dir, 'proto.html'),
      `<title>Dials Studio</title><div id="dials-panel"><button id="apply-dials">Apply</button></div>`,
      'utf8',
    )
    writeFileSync(join(dir, 'ref-ui', 'package.json'), JSON.stringify({ name: 'ref-ui' }), 'utf8')
    writeFileSync(join(dir, 'ref-ui', 'src', 'tokens.css'), ':root { --bg: #000; }\n', 'utf8')

    const rich = await compileIntent({
      repoRoot: dir,
      prompt: 'Build src/dials-api.ts and src/dials-view.ts with unit tests verifying JSON schema and DOM landmarks',
      specPath: 'SPEC.md',
      prototypePaths: ['proto.html'],
      referenceRepo: 'ref-ui',
      dials: { ...DEFAULT_EXECUTION_DIALS, taste_anchor: 'pixel_locked', rigor: 'production' },
      tasteAnchors: ['Keep monochrome halftone aesthetic'],
      tasteAntiExamples: ['No hardcoded inline hex colors outside tokens'],
      dryRun: false,
      nowIso: '2026-12-10T01:00:00.000Z',
    })

    assert.equal(rich.written, true)
    assert.equal(rich.intent.schema, INTENT_SCHEMA)
    assert.equal(rich.backlog.schema, BACKLOG_SCHEMA)
    assert.ok(existsSync(resolveIntentPath(dir)))
    assert.ok(existsSync(resolveBacklogPath(dir)))
    assert.ok(rich.intent.ambiguity_score < 0.4, `expected < 0.4, got ${rich.intent.ambiguity_score}`)
    assert.equal(rich.intent.taste_anchor_mode, 'pixel_locked')
    assert.ok(rich.intent.taste_anchors.includes('Keep monochrome halftone aesthetic'))
    assert.ok(rich.intent.taste_anti_examples.includes('No hardcoded inline hex colors outside tokens'))
    assert.ok(rich.intent.suggested_owns.includes('src/dials-api.ts'))
    assert.ok(rich.intent.suggested_owns.includes('src/dials-view.ts'))

    const kinds = new Set(rich.intent.machine_assertions.map(a => a.kind))
    assert.ok(kinds.has('typecheck'))
    assert.ok(kinds.has('test_pass'))
    assert.ok(kinds.has('dom_check'))
    assert.ok(kinds.has('schema'))
    assert.ok(kinds.has('non_regression'))

    const domAssert = rich.intent.machine_assertions.find(a => a.kind === 'dom_check')
    assert.equal(domAssert?.required, true)
    assert.ok(rich.intent.tasks.length >= 2)
    assert.equal(rich.intent.tasks[0]?.effort, 'high')

    // DiscoveryScheduler compatibility check
    const discovered = DiscoveryScheduler.discoverCandidates(dir)
    assert.equal(discovered.length, rich.backlog.tasks.length)
    assert.equal(discovered[0]?.taskId, rich.backlog.tasks[0]?.taskId)
    assert.equal(discovered[0]?.goal, rich.backlog.tasks[0]?.goal)
    assert.deepEqual(discovered[0]?.owns, rich.backlog.tasks[0]?.owns)
    assert.deepEqual(discovered[0]?.mustNotTouch, rich.backlog.tasks[0]?.mustNotTouch)
    assert.deepEqual(discovered[0]?.doneMeans, rich.backlog.tasks[0]?.doneMeans)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('compileIntent supports optional IntakeCompilerPort stub while preserving taste anchors and task contract', async () => {
  const dir = makeTmpDir()
  try {
    let called = false
    const stubPort: IntakeCompilerPort = {
      compile(ctx) {
        called = true
        assert.match(ctx.prompt, /Build widget/)
        return {
          title: 'Stubbed Widget Intent',
          ambiguity_score: 0.15,
          ambiguity_reasons: [],
          taste_anchors: ['Port anchor'],
          taste_anti_examples: ['Port anti-example'],
          tasks: [
            {
              id: 'stub-1',
              taskId: 'stub-task-1',
              goal: 'Implement src/widget.ts',
              why: 'Provided by compilerPort stub',
              owns: ['src/widget.ts'],
              mustNotTouch: ['.rsi/**'],
              doneMeans: ['npm test passes'],
              status: 'open',
              effort: 'medium',
              topology: 'direct',
            },
          ],
        }
      },
    }

    const res = await compileIntent({
      repoRoot: dir,
      prompt: 'Build widget in src/widget.ts',
      tasteAnchors: ['Caller anchor'],
      tasteAntiExamples: ['Caller anti-example'],
      compilerPort: stubPort,
    })

    assert.equal(called, true)
    assert.equal(res.intent.title, 'Stubbed Widget Intent')
    assert.equal(res.intent.ambiguity_score, 0.15)
    assert.ok(res.intent.taste_anchors.includes('Caller anchor'))
    assert.ok(res.intent.taste_anchors.includes('Port anchor'))
    assert.ok(res.intent.taste_anti_examples.includes('Caller anti-example'))
    assert.ok(res.intent.taste_anti_examples.includes('Port anti-example'))
    assert.equal(res.backlog.tasks.length, 1)
    assert.equal(res.backlog.tasks[0]?.taskId, 'stub-task-1')

    const discovered = DiscoveryScheduler.discoverCandidates(dir)
    assert.equal(discovered.length, 1)
    assert.equal(discovered[0]?.taskId, 'stub-task-1')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('compileIntent validates missing inputs and CLI compile works for --dry-run and disk persistence', async () => {
  const dir = makeTmpDir()
  try {
    await assert.rejects(() => compileIntent({ repoRoot: dir }), /requires at least one/)
    await assert.rejects(() => compileIntent({ repoRoot: dir, specPath: 'missing.md' }), /Spec file not found/)
    await assert.rejects(
      () => compileIntent({ repoRoot: dir, prototypePaths: ['missing.png'] }),
      /Prototype file not found/,
    )

    writeFileSync(join(dir, 'ui.html'), '<h1>Panel</h1><div id="app"></div>', 'utf8')

    const dryJson = JSON.parse(
      execFileSync(
        process.execPath,
        [
          'runtime/intake.mts',
          'compile',
          '--root',
          dir,
          '--prompt',
          'Create src/panel.ts with unit tests',
          '--prototype',
          'ui.html',
          '--ref-repo',
          'example/design-system',
          '--dry-run',
          '--json',
        ],
        { encoding: 'utf8' },
      ),
    ) as { ok: boolean; written: boolean; intent: { schema: string }; backlog: { schema: string } }
    assert.equal(dryJson.ok, true)
    assert.equal(dryJson.written, false)
    assert.equal(dryJson.intent.schema, INTENT_SCHEMA)
    assert.equal(dryJson.backlog.schema, BACKLOG_SCHEMA)
    assert.equal(existsSync(resolveIntentPath(dir)), false)

    const applyJson = JSON.parse(
      execFileSync(
        process.execPath,
        [
          'runtime/intake.mts',
          'compile',
          '--root',
          dir,
          '--prompt',
          'Create src/panel.ts with unit tests',
          '--prototype',
          'ui.html',
          '--json',
        ],
        { encoding: 'utf8' },
      ),
    ) as { ok: boolean; written: boolean; intentPath: string; backlogPath: string }
    assert.equal(applyJson.ok, true)
    assert.equal(applyJson.written, true)
    assert.equal(JSON.parse(readFileSync(applyJson.intentPath, 'utf8')).schema, INTENT_SCHEMA)
    assert.equal(JSON.parse(readFileSync(applyJson.backlogPath, 'utf8')).schema, BACKLOG_SCHEMA)

    assert.equal(await runCli(['badcmd', '--root', dir, '--json']), 2)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
