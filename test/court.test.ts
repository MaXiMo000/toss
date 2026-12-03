import assert from 'node:assert/strict'
import { test } from 'node:test'
import { advance, curl, segmentDistance, type Ball } from '../web/src/ui/court.ts'

const W = 400
const H = 800
const R = 20
const run = (b: Ball, solo: boolean, max = 600) => {
  for (let i = 0; i < max; i++) {
    const hit = advance(b, 1 / 60, W, H, R, solo)
    if (hit === 'exit' || hit === 'miss') return hit
  }
  return undefined
}

test('a ball hit up the table leaves through the top', () => {
  assert.equal(run({ x: 200, y: 600, vx: 0, vy: -900, spin: 0 }, false), 'exit')
})

test('a ball that is not returned falls off the bottom', () => {
  assert.equal(run({ x: 200, y: 100, vx: 50, vy: 900, spin: 0 }, false), 'miss')
})

test('practising alone, the top wall sends it back', () => {
  const b: Ball = { x: 200, y: 100, vx: 0, vy: -900, spin: 0 }
  assert.equal(run(b, true), 'miss')
})

test('side walls bounce and never trap the ball', () => {
  const b: Ball = { x: 30, y: 400, vx: -1200, vy: -50, spin: 0 }
  for (let i = 0; i < 10; i++) advance(b, 1 / 60, W, H, R, false)
  assert.ok(b.vx > 0, 'moving away from the left wall')
  assert.ok(b.x > R + 50, 'left the wall behind')
})

test('spin curves the path sideways without changing speed much', () => {
  const straight: Ball = { x: 200, y: 700, vx: 0, vy: -800, spin: 0 }
  const curved: Ball = { x: 200, y: 700, vx: 0, vy: -800, spin: 3 }
  for (let i = 0; i < 20; i++) { advance(straight, 1 / 60, W, H, R, false); advance(curved, 1 / 60, W, H, R, false) }
  assert.equal(Math.round(straight.x), 200)
  assert.ok(Math.abs(curved.x - 200) > 20, 'it bent')
  assert.ok(Math.abs(Math.hypot(curved.vx, curved.vy) - Math.hypot(straight.vx, straight.vy)) < 5)
})

test('swipe geometry: distance to a segment and curl of a turning swipe', () => {
  assert.equal(segmentDistance({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 5, y: 3 }), 3)
  assert.equal(segmentDistance({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 13, y: 4 }), 5)
  const straight = [{ t: 0, x: 0, y: 0 }, { t: 50, x: 0, y: -50 }, { t: 100, x: 0, y: -100 }]
  const turning = [{ t: 0, x: 0, y: 0 }, { t: 50, x: 0, y: -50 }, { t: 100, x: 40, y: -80 }]
  assert.equal(curl(straight), 0)
  assert.ok(curl(turning) > 5, 'turning right gives spin')
})
