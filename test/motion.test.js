import test from 'node:test'
import assert from 'node:assert/strict'
import { planFrames } from '../public/engine-plan.js'

// Synthetic projected kilometres, with evenly spaced points in film time.
function trip(count, sample) {
  const tn = Array.from({ length: count }, (_, i) => i)
  const points = tn.map(sample)
  const km = [0]
  for (let i = 1; i < count; i++) {
    const [x, y] = points[i], [a, b] = points[i - 1]
    km.push(km.at(-1) + Math.hypot(x - a, y - b))
  }
  return {
    tn, km, weights: new Float64Array(count - 1).fill(1),
    ptx: points.map(p => p[0]), pty: points.map(p => p[1])
  }
}

const town = trip(601, i => [5 * Math.cos(i * 0.08), 3 * Math.sin(i * 0.08) + (i % 2 ? 0.2 : -0.2)])
const road = trip(401, i => {
  const progress = Math.max(0, Math.min(1, (i - 180) / 40))
  return [500 * progress + 5 * Math.cos(i * 0.18), 3 * Math.sin(i * 0.18)]
})

for (const [shape, portrait, fps] of [['wide', false, 30], ['vertical', true, 60]]) {
  test(shape + ' rapid local loops keep the same center and scale', () => {
    const loops = trip(1201, i => [12 * Math.sin(i * 0.21), 8 * Math.cos(i * 0.21)])
    const f = planFrames(loops, portrait, 30, fps)
    for (const axis of [f.camX, f.camY, f.width]) {
      const shot = axis.subarray(5 * fps, 22 * fps)
      assert.ok(Math.max(...shot) - Math.min(...shot) < 1e-6)
    }
    assert.deepEqual([...f.trailX], loops.ptx)
    assert.deepEqual([...f.trailY], loops.pty)
  })

  test(shape + ' rounds a long crossing while preserving local turns and recorded stops', () => {
    const route = trip(1001, i => [2 * Math.max(0, Math.min(i - 200, 600)), i % 2 ? 1 : -1])
    route.stopIndices = [0, 500, 1000]
    const f = planFrames(route, portrait, 30, fps)
    assert.ok(Math.abs(f.trailY[499]) < 0.5)
    assert.equal(f.trailY[500], route.pty[500])
    assert.deepEqual([...f.trailY.slice(0, 180)], route.pty.slice(0, 180))
    assert.deepEqual([...f.trailY.slice(820)], route.pty.slice(820))
  })

  test(shape + ' local loops hold the camera, zoom in gently and keep the trip clock', () => {
    const f = planFrames(town, portrait, 30, fps)
    const stop = 23 * fps
    for (const axis of [f.camX, f.camY]) {
      // After the opening move the center stays fixed through local loops.
      assert.ok(axis.subarray(4 * fps, stop).every(v => Math.abs(v - axis[4 * fps]) < 1e-8))
    }
    assert.ok(f.width[6 * fps] < f.width[0])
    assert.ok(f.width.subarray(7 * fps, stop).every(w => Math.abs(w - f.width[7 * fps]) < 1e-6))
    assert.ok(Math.max(...f.pathY) > 2.8 && Math.min(...f.pathY) < -2.8)
    assert.equal(f.pathX[0], town.ptx[0])
    assert.equal(f.pathY.at(-1), town.pty.at(-1))
    assert.equal(f.k.at(-1), town.km.at(-1))
    assert.equal(f.tx.at(-1), town.tn.at(-1))
  })

  test(shape + ' holds on both towns and eases across the intervening road', () => {
    const f = planFrames(road, portrait, 40, fps)
    for (const [start, center] of [[5, 0], [25, 500]]) {
      const hold = f.camX.subarray(start * fps, (start + 5) * fps)
      assert.ok(hold.every(x => Math.abs(x - center) < 1))
      assert.ok(Math.max(...hold) - Math.min(...hold) < 1e-6)
    }
    assert.ok(Math.max(...f.width.subarray(14 * fps, 20 * fps)) > 2 * f.width[7 * fps])
    for (let i = 1; i < f.t.length; i++) {
      assert.ok(Math.abs(f.pathX[i] - f.camX[i]) < 0.44 * f.width[i])
      assert.ok(Math.abs(f.pathY[i] - f.camY[i]) < (portrait ? 0.6 : 0.241) * f.width[i])
      if (!f.z[i] && f.t[i] > 1.5) {
        assert.ok(Math.abs(Math.log(f.width[i] / f.width[i - 1])) < 0.56 / fps)
        assert.ok(Math.abs(f.camX[i] - f.camX[i - 1]) < f.width[i] / fps)
      }
    }
  })

  test(shape + ' follows a northwest crossing and gives time to local trips after arrival', () => {
    const journey = trip(601, i => {
      const travel = Math.min(1, Math.max(0, (i - 100) / 100))
      const side = i < 200 ? 0 : Math.sin((i - 200) * Math.PI / 50)
      return [-1200 * travel - 14 * side, -480 * travel - 16 * side]
    })
    journey.weights.fill(40, 100, 200)
    journey.tn = journey.tn.map(i => i * 864)
    const f = planFrames(journey, portrait, 60, fps)
    const aspect = portrait ? 16 / 9 : 9 / 16
    for (let i = 0; i < f.t.length && !f.z[i]; i++) {
      assert.ok(Math.abs(f.pathX[i] - f.camX[i]) <= 0.291 * f.width[i])
      assert.ok(Math.abs(f.pathY[i] - f.camY[i]) <= 0.261 * f.width[i] * aspect)
    }
    const settled = Math.ceil((f.fulltick[200] + 5) * fps)
    assert.ok(f.width[settled] < 80 && f.camX[settled] < -1180 && f.camY[settled] < -460)
    for (let i = 200; i < 600; i += 50) {
      assert.ok(f.fulltick[i + 50] - f.fulltick[i] > 1)
    }
  })

  test(shape + ' starts the pullback when the trip leaves town', () => {
    const f = planFrames(road, portrait, 40, fps)
    const departure = f.t.findIndex(t => t >= f.fulltick[180])
    const settled = 10 * fps
    for (let i = settled; i < departure; i++) {
      assert.ok(Math.abs(f.width[i] - f.width[settled]) < 0.001, 'zoom started early')
      assert.ok(Math.abs(f.camX[i] - f.camX[settled]) < 0.001, 'pan started early')
    }
    assert.ok(f.width[departure + 2] > f.width[settled] * 1.0001, 'zoom missed departure')
  })

  test(shape + ' retains a short detour while rounding the sharp tip', () => {
    const detour = trip(601, i => [i / 50, Math.max(0, 1 - Math.abs(i - 300) / 3)])
    const f = planFrames(detour, portrait, 30, fps)
    const peak = Math.max(...f.pathY)
    assert.ok(peak > 0.6 && peak < 0.95)
  })

  test(shape + ' zooms to the first fix before moving, then holds the closing shot', () => {
    const f = planFrames(road, portrait, 40, fps)
    const start = 1.5 * fps
    assert.equal(f.fulltick[0], 1.5)
    for (let i = 0; i <= start; i++) {
      assert.equal(f.pathX[i], road.ptx[0])
      assert.equal(f.camX[i], road.ptx[0])
      assert.equal(f.camY[i], road.pty[0])
      assert.equal(f.k[i], 0)
      if (i) assert.ok(f.width[i] < f.width[i - 1])
    }
    assert.ok(f.width[3 * fps] > f.width[start])
    assert.ok(f.width[6 * fps] < 40, 'a long drive must not dictate local zoom')
    assert.equal(f.pauseFrame, f.t.length - 2 * fps)
    for (const axis of [f.width, f.camX, f.camY, f.pathX, f.pathY, f.k, f.tx, f.z]) {
      assert.equal(new Set(axis.subarray(f.pauseFrame)).size, 1)
    }
  })

  test(shape + ' five-second film holds an overview throughout', () => {
    const f = planFrames(road, portrait, 5, fps)
    for (const axis of [f.camX, f.camY, f.width]) assert.equal(new Set(axis).size, 1)
    assert.ok(Math.max(...f.pathX) - Math.min(...f.pathX) > 490)
    assert.equal(f.z.at(-1), 1)
  })
}

test('rapid alternating noise is rounded while a larger turn remains visible', () => {
  const noisy = trip(601, i => [i / 100, 2 * Math.sin(i / 30) + (i % 2 ? 0.25 : -0.25)])
  const f = planFrames(noisy, false, 30, 30)
  for (let i = 2 * 30; i < 23 * 30; i++) {
    assert.ok(Math.abs(f.pathY[i] - 2 * Math.sin(f.tx[i] / 30)) < 0.04)
  }
})
