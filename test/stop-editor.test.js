import test from 'node:test'
import assert from 'node:assert/strict'
import { project } from '../public/engine-plan.js'
import { searchStopCities, validStopDay } from '../public/stop-editor.js'

function gazetteer(rows) {
  const coords = rows.map(([name, lat, lon]) => project(lat, lon))
  return {
    total: rows.length,
    nameAt: index => rows[index][0],
    xs: Float32Array.from(coords, point => point[0]),
    ys: Float32Array.from(coords, point => point[1]),
    ranks: Uint8Array.from(rows, row => row[3])
  }
}

test('stop date precision validates real calendar dates and partial months separately', () => {
  assert.equal(validStopDay('2024-02-29'), true)
  assert.equal(validStopDay('2000-02-29'), true)
  assert.equal(validStopDay('1900-02-29'), false)
  assert.equal(validStopDay('2025-02-29'), false)
  assert.equal(validStopDay('2025-04-31'), false)
  assert.equal(validStopDay('2025-04-00'), false)
  assert.equal(validStopDay('2025-4-02'), false)
  assert.equal(validStopDay('1899-12-31'), false)
  assert.equal(validStopDay('1900-01-01'), true)
  assert.equal(validStopDay('9999-12-31'), true)
  assert.equal(validStopDay('10000-01-01'), false)
  assert.equal(validStopDay('2025-04'), false)
  assert.equal(validStopDay('2025-04', true), true)
  assert.equal(validStopDay('2025-04-02', true), false)
  assert.equal(validStopDay('2025-13', true), false)
})

test('offline city search ignores accents, ranks exact matches and keeps distinct same-name places', () => {
  const places = gazetteer([
    ['São Paulinho', 23, 3, 1],
    ['São Paulo', -23.55, -46.63, 1],
    ['Sao Paulo', -23.56, -46.62, 2],
    ['São Paulo', -20.97, -48.45, 4],
    ['Grande São Paulo', -23.55, -46.63, 0]
  ])
  const matches = searchStopCities(places, '  sao paulo  ')
  assert.deepEqual(matches.map(city => city.name), ['São Paulo', 'São Paulo', 'Grande São Paulo'])
  assert.ok(Math.abs(matches[0].lat - -23.55) < 0.0001)
  assert.ok(Math.abs(matches[0].lon - -46.63) < 0.0001)
  assert.ok(Math.abs(matches[1].lat - -20.97) < 0.0001)
  assert.deepEqual(searchStopCities(places, 'S'), [])
  assert.deepEqual(searchStopCities(places, 'unknown city'), [])
})
