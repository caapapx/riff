import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { buildRiffArchitectureSvg } from './riff-arch.mts'
import {
  RIFF_BARS,
  RIFF_BEAT,
  RIFF_CAP_GAP,
  RIFF_PHRASES,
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

test('jazz contour is staggered and phrases mix chords, syncopation, and inertia', () => {
  const bottoms = RIFF_BARS.map(b => b.bottom)
  const isMonotonic = bottoms.every((v, i) => i === 0 || v <= bottoms[i - 1])
  assert.equal(isMonotonic, false, 'bar heights should be staggered, not a monotonic staircase')
  assert.ok(RIFF_PHRASES.length >= 3, 'multiple jazz phrases available for improvisation')
  let chordSteps = 0
  for (let s = 0; s < RIFF_STEPS; s++) {
    const active = RIFF_BEAT.filter(track => track[s] > 0).length
    if (active >= 2) chordSteps++
  }
  assert.ok(chordSteps >= 2, 'phrases include multi-bar comping chords')
  assert.equal(Math.max(...RIFF_BEAT[3]), 3, 'brass accent jumps highest')
  for (let b = 0; b < RIFF_BARS.length; b++) {
    assert.ok(RIFF_CAP_GAP[b].some(g => g > 0), `bar ${b} top row separates on inertia`)
  }
  assert.equal(riffLift(0, RIFF_STEPS), riffLift(0, 0), 'beat loops every 24 steps')
  assert.equal(riffLift(0, -RIFF_STEPS), riffLift(0, 0), 'negative ticks wrap')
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
