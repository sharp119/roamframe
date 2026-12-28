import test from 'node:test'
import assert from 'node:assert/strict'
import { soundtrack } from '../public/record.js'
import { alpsXY } from '../public/hero.js'

test('music loops from the chosen point and fades to silence', () => {
  const events = []
  const gain = { setValueAtTime: (...a) => events.push(a), linearRampToValueAtTime: (...a) => events.push(a) }
  const source = { connect: () => ({ connect() {} }), start: (...a) => events.push(a) }
  const context = { currentTime: 1, createBufferSource: () => source, createGain: () => ({ gain }) }
  soundtrack(context, { duration: 3 }, { duration: 15, fade: true, offset: 2, volume: 0.7 }, 3, {})
  assert.equal(source.loop, true)
  assert.deepEqual(events.at(-2), [0, 13])
  assert.deepEqual(events.at(-1), [1, 2, 12])
  assert.equal(soundtrack(context, null, { duration: 15 }, 0, {}), undefined)
})

test('landing Alps projection places Milan and Innsbruck inside mosaic bounds', () => {
  const [mx, my] = alpsXY(45.46, 9.19)
  const [ix, iy] = alpsXY(47.27, 11.40)
  assert.ok(mx > 0 && mx < 12 && my > 0 && my < 9)
  assert.ok(ix > mx && iy < my)
})
