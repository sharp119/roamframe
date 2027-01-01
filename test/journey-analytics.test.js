import test from 'node:test'
import assert from 'node:assert/strict'

import { buildJourneyHierarchy, computeTravelAnalytics, filmStops } from '../public/engine-analytics.js'
import { generateAnalyticsPdfBlob, generateAnalyticsPngBlob } from '../public/engine-report.js'
import { decodeGazetteer, project } from '../public/engine-plan.js'
import { distance } from '../public/route.js'

const emptyPack = new ArrayBuffer(12)
new DataView(emptyPack).setUint32(0, 0x5246504c, true)
const gaz = decodeGazetteer(emptyPack)

function stop(stopId, date, lon, extras = {}) {
  const monthOnly = date.length === 7
  const day = monthOnly ? `${date}-01` : date
  return {
    stopId,
    t: Date.parse(`${day}T12:00:00Z`),
    day,
    lat: 5,
    lon,
    zone: 0,
    flight: false,
    estimated: true,
    monthOnly,
    source: 'manual',
    ...extras
  }
}

test('sparse visits stay individually selectable even when they share a name, date and coordinates', () => {
  const visits = [
    stop('a', '2024-06', -12, { name: 'North dock' }),
    stop('b', '2024-06', -12, { name: 'North dock' }),
    stop('a', '2024-06', -12, { source: 'photo' })
  ]
  const hierarchy = buildJourneyHierarchy(visits, gaz)
  const [first, second, photo] = hierarchy.leaves
  assert.equal(new Set(hierarchy.pointLeafIds).size, visits.length)
  assert.equal(first.sub, 'North dock')
  assert.equal(first.day, '2024-06')
  assert.equal(first.dayLabel, 'June 2024')
  assert.equal(first.startHM, '')
  assert.equal(hierarchy.placeTree[0].daysCount, 0)
  assert.equal(hierarchy.monthTree[0].daysCount, 0)

  const expanded = buildJourneyHierarchy([stop('prior', '2024-05', -13), ...visits], gaz)
  assert.deepEqual(expanded.pointLeafIds.slice(1), [first.id, second.id, photo.id])
  const curated = computeTravelAnalytics(visits, hierarchy, new Set([second.id]))
  assert.equal(curated.keptLeavesCount, 2)
  assert.deepEqual(curated.keptPoints.map(p => [p.source, p.stopId]), [['manual', 'a'], ['photo', 'a']])
})

test('estimated legs use incoming modes without guessing speed, hours or a day for month-only stops', () => {
  const visits = [
    stop('a', '2024-12', -12, { mode: 'flight' }),
    stop('b', '2025-01-05', -11, { mode: 'walk' }),
    stop('c', '2025-01-05', -10, { mode: 'bike' }),
    stop('d', '2025-01-06', -5, { mode: 'road' }),
    stop('e', '2025-01-07', -4, { mode: 'rail' }),
    stop('f', '2025-01-08', -3, { mode: 'boat' }),
    stop('g', '2025-01-09', 5, { mode: 'flight' }),
    stop('h', '2025-02', 18, { source: 'photo' })
  ]
  const [walk, bike, road, rail, boat, flight, unknown] = visits.slice(1).map((p, i) => distance(visits[i], p))
  const hierarchy = buildJourneyHierarchy(visits, gaz)
  const analytics = computeTravelAnalytics(visits, hierarchy)
  assert.equal(analytics.hasEstimates, true)
  assert.equal(analytics.hasMonthOnly, true)
  assert.equal(analytics.hasHourlyData, false)
  assert.deepEqual(analytics.modes, { localKm: walk + bike, roadRailKm: road + rail + boat, airKm: flight, unknownKm: unknown })
  assert.ok(Math.abs(analytics.totalKm - Object.values(analytics.modes).reduce((sum, km) => sum + km, 0)) < 1e-9)
  assert.ok(analytics.hourlyKm.every(km => km === 0))
  assert.equal(analytics.dateSpan, 'December 2024 – February 2025')
  assert.equal(analytics.longestStreak, 5)
  assert.equal(analytics.activeDays, 5)
  assert.equal(analytics.anchorYear, 2025)
  assert.deepEqual(analytics.monthly.map(m => m.ym), ['2024-12', '2025-01', '2025-02'])
  assert.equal(analytics.monthly.at(-1).daysCount, 0)
  assert.equal(analytics.monthly.at(-1).km, unknown)
  assert.equal(analytics.heatmapCells.find(c => c.ymd === '2025-01-05').km, bike)
  assert.equal(analytics.heatmapCells.find(c => c.ymd === '2025-02-01').active, false)
  assert.equal(analytics.chronologicalLog.at(-1).dateSpan, 'February 2025')

  const withoutRail = computeTravelAnalytics(visits, hierarchy, new Set([hierarchy.pointLeafIds[4]]))
  assert.equal(withoutRail.modes.roadRailKm, road)
  assert.equal(withoutRail.chronologicalLog.find(row => row.month === 'January 2025').km, walk + bike + road + flight)
})

test('empty and single-stop selections produce usable analytics', () => {
  const empty = computeTravelAnalytics([], buildJourneyHierarchy([], gaz))
  assert.equal(empty.totalKm, 0)
  assert.equal(empty.activeDays, 0)
  assert.equal(empty.dateSpan, 'No dates selected')
  assert.equal(empty.hasEstimates, false)
  assert.equal(empty.hasMonthOnly, false)

  const visit = stop('single', '2025-03', 20, { name: 'First light' })
  const hierarchy = buildJourneyHierarchy([visit], gaz)
  const single = computeTravelAnalytics([visit], hierarchy)
  assert.equal(single.dateSpan, 'March 2025')
  assert.equal(single.keptLeavesCount, 1)
  assert.equal(single.totalKm, 0)
  assert.equal(single.activeDays, 0)
  assert.equal(single.longestStreak, 0)
  assert.equal(single.peakDay, null)
  assert.equal(single.farthest, null)
  assert.equal(single.monthly.length, 12)
  assert.ok(single.heatmapCells.every(c => !c.active))
  assert.equal(computeTravelAnalytics([visit], hierarchy, new Set(hierarchy.pointLeafIds)).keptLeavesCount, 0)
})

test('mixed journeys retain Google Timeline timing for legs between Google samples', () => {
  const day = '2025-01-05'
  const first = { t: Date.parse(`${day}T09:00:00Z`), day, lat: 5, lon: -12, zone: 0 }
  const second = { ...first, t: first.t + 3_600_000, lon: -11.95, estimated: true }
  const manual = stop('arrival', day, -5, { mode: 'road' })
  const points = [first, second, manual]
  const analytics = computeTravelAnalytics(points, buildJourneyHierarchy(points, gaz))
  assert.equal(analytics.hasHourlyData, true)
  assert.equal(analytics.hourlyKm[10], distance(first, second))
  assert.equal(analytics.hourlyKm[12], 0)
  assert.equal(analytics.modes.localKm, distance(first, second))
  assert.equal(analytics.modes.roadRailKm, distance(second, manual))
  assert.equal(analytics.modes.airKm, 0)
})

test('movie stop labels use custom names outside the gazetteer and respect hidden names', () => {
  const [x, y] = project(5, 20)
  const route = { stopIndices: [0], stopNames: new Map([[0, 'First light']]), ptx: [x], pty: [y], tn: [0] }
  const frames = { fulltick: [0] }
  assert.deepEqual(filmStops(route, frames, gaz, new Set(), 30), [
    { frame: 0, x, y, name: 'First light', label: 'First light' }
  ])
  assert.deepEqual(filmStops(route, frames, gaz, new Set(['First light']), 30), [])
})

test('sparse reports mark estimated distances, retain month precision and omit hourly charts', async t => {
  const drawnText = []
  const context = new Proxy({
    fillText: content => drawnText.push(content),
    createLinearGradient: () => ({ addColorStop() {} }),
    measureText: text => ({ width: text.length * 8 })
  }, { get: (target, key) => target[key] ?? (() => {}) })
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document')
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: { createElement: () => ({
      getContext: () => context,
      toBlob: (callback, type) => callback(new Blob(['test image'], { type }))
    }) }
  })
  t.after(() => {
    if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument)
    else delete globalThis.document
  })

  const points = [stop('only', '2025-03', 20, { name: 'First light' })]
  const analytics = computeTravelAnalytics(points, buildJourneyHierarchy(points, gaz))
  assert.equal((await generateAnalyticsPngBlob(analytics, 'Spring journey')).type, 'image/png')
  assert.equal((await generateAnalyticsPdfBlob(analytics, 'Spring journey')).type, 'application/pdf')
  assert.ok(drawnText.includes('First light'))
  assert.ok(drawnText.includes('≈ 0 km'))
  assert.ok(drawnText.includes('March 2025'))
  assert.ok(drawnText.includes('Unspecified mode'))
  assert.ok(drawnText.includes('Time of day is unavailable for these stops.'))
  assert.ok(!drawnText.some(text => /GPS observations|24-Hour Activity Rhythm|01 Mar/.test(text)))
})

test('trip source follows the selected stops, including mixed journeys', () => {
  const visits = [
    stop('a', '2025-01-01', 10),
    stop('b', '2025-01-02', 12, {source:'photo'}),
    stop('c', '2025-01-03', 14, {source:undefined, stopId:undefined, estimated:false})
  ]
  const tree = buildJourneyHierarchy(visits, gaz)
  const classify = (...hidden) => computeTravelAnalytics(visits, tree,
    new Set(hidden.map(i => tree.pointLeafIds[i]))).source
  assert.equal(classify(), 'mixed')
  assert.equal(classify(2), 'mixed')
  assert.equal(classify(0, 2), 'photos')
  assert.equal(classify(1, 2), 'manual')
  assert.equal(classify(0, 1), 'import')
})
