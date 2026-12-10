import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { buildRiffArchitectureSvg } from './riff-arch.mts'
import {
  RIFF_BARS,
  RIFF_BEAT,
  RIFF_CAP_GAP,
  RIFF_STEPS,
  buildRiffMarkSvg,
  riffLift,
  riffMarkClientData,
  riffPixels,
} from './riff-mark.mts'
import { renderWatchWebHtml } from './watch-web-ui.mts'

test('riff mark keeps the four notched bars on the 28-cell grid', () => {
  const pixels = riffPixels()
  assert.equal(RIFF_BARS.length, 4)
  assert.equal(RIFF_BARS.filter(b => b.accent).length, 1, 'exactly one brass accent bar')
  assert.equal(pixels.length, 4 * 32)
  for (const p of pixels) {
    assert.ok(p.x >= 0 && p.x < 28 && p.y >= 0 && p.y < 28, `pixel off grid: ${p.x},${p.y}`)
  }
  const keys = new Set(pixels.map(p => `${p.x},${p.y}`))
  assert.equal(keys.size, pixels.length, 'bars must not overlap')
})

test('swing beat hits land long-short on the triplet grid', () => {
  const hits = RIFF_BEAT.map(beat => beat.findIndex((lift, s) => lift > 0 && (beat[(s + RIFF_STEPS - 1) % RIFF_STEPS] ?? 0) <= 0))
  assert.deepEqual(hits, [0, 4, 6, 10])
  const gaps = hits.map((h, i) => ((hits[(i + 1) % hits.length] - h) + RIFF_STEPS) % RIFF_STEPS)
  assert.deepEqual(gaps, [4, 2, 4, 2], 'swung eighths alternate long and short')
  assert.equal(Math.max(...RIFF_BEAT[3]), 3, 'brass accent jumps highest')
  for (let b = 0; b < RIFF_BARS.length; b++) {
    assert.ok(RIFF_CAP_GAP[b].some(g => g > 0), `bar ${b} top row separates on inertia`)
  }
  assert.equal(riffLift(0, 12), riffLift(0, 0), 'beat loops every 12 steps')
  assert.equal(riffLift(0, -12), riffLift(0, 0), 'negative ticks wrap')
})

test('README logo asset is the generated animated pixel mark', () => {
  const asset = readFileSync(new URL('../assets/logo.svg', import.meta.url), 'utf8')
  assert.equal(asset, buildRiffMarkSvg({ animated: true }), 'run: node runtime/riff-mark.mts svg > assets/logo.svg')
  assert.match(asset, /@keyframes b3/)
  assert.match(asset, /@keyframes t3/)
  assert.doesNotMatch(asset, /@keyframes sp/, 'no stray floating spark dot')
  assert.match(asset, /prefers-reduced-motion/)
  const still = buildRiffMarkSvg({ animated: false })
  assert.doesNotMatch(still, /@keyframes|<style>/)
  assert.equal((still.match(/<rect /g) ?? []).length, 1 + riffPixels().length)
})

test('Watch Web ships the riff mark data and canvas instead of the helix', () => {
  const html = renderWatchWebHtml()
  assert.match(html, /id="brand-mark"/)
  assert.doesNotMatch(html, /brand-helix|drawBrandHelix/)
  assert.match(html, /<title>riff · Control Tower<\/title>/)
  const json = html.match(/window\.__RIFF_MARK__ = (\{.*?\});\n/)
  assert.ok(json, 'riff mark data script missing')
  assert.deepEqual(JSON.parse(json[1]), JSON.parse(JSON.stringify(riffMarkClientData())))
  assert.match(html, /function drawRiffMark\(\)/)
  assert.match(html, /pointerenter/)
})

test('README architecture asset matches generated animated pixel SVG', () => {
  const asset = readFileSync(new URL('../assets/architecture.svg', import.meta.url), 'utf8')
  assert.equal(asset, buildRiffArchitectureSvg(), 'run: node runtime/riff-arch.mts > assets/architecture.svg')
  assert.match(asset, /@keyframes pApDr/)
  assert.match(asset, /prefers-reduced-motion/)
  assert.match(asset, /RIFF \/\/ OUTER-LOOP ARCHITECTURE/)
})
