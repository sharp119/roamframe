import {test} from 'node:test'
import assert from 'node:assert/strict'
import {parseTimeline, buildRoute, trimEnds, selectedTimeline} from '../public/route.js'

const startTime = '2025-12-31T23:55:00+05:45'
const endTime = '2026-01-01T00:10:00+05:45'
const android = (...pairs) => ({semanticSegments: [{timelinePath: pairs.map(([point, time]) => ({point, time}))}]})

test('Android sorts, rejects bad fixes, deduplicates and preserves source days', () => {
  const {points, skipped} = parseTimeline(android(
    ['27.71°, 85.31°', endTime], ['27.7°, 85.3°', startTime],
    ['27.7°, 85.3°', startTime], ['-91°, 85°', endTime], ['?, 45', endTime], ['45,45', 'oops'],
    ['42,12', '2026-02-29T01:00:00Z']
  ))
  assert.equal(skipped, 5)
  assert.deepEqual(points.map(p => p.day), ['2025-12-31', '2026-01-01'])
  const result = buildRoute(points)
  assert.equal(result.days, 2)
  assert.equal(result.points[1].gap, false)
  assert.equal(result.points[1].km, result.km)
  assert.ok(result.km > 1.4 && result.km < 1.6)
  assert.ok(!('km' in points[0]))
  assert.throws(() => buildRoute(points.slice(1)), /Too few/)
})

test('iOS relative timing crosses midnight, visits and endpoint-only journeys stay estimated', () => {
  const {points} = parseTimeline([{startTime, timelinePath: [
    {point: 'geo:28.2,85.39', durationMinutesOffsetFromStartTime: '0'},
    {point: 'geo:28.3,85.4', durationMinutesOffsetFromStartTime: '10'},
  ]}, {startTime: endTime, visit: {topCandidate: {placeLocation: 'geo:28.3,85.4'}}},
  {startTime: '2026-02-01T01:00:00Z', endTime: '2026-02-01T02:00:00Z',
    activity: {start: 'geo:28.4,85', end: 'geo:29,85'}}])
  assert.equal(points.length, 5)
  assert.equal(points[1].day, '2026-01-01')
  assert.equal(points[1].t - points[0].t, 600_000)
  assert.ok(buildRoute(points).points.slice(2).every(p => p.gap))
})

test('DST fall-back and segment zone hints for UTC samples', () => {
  const source = android(['51,0', '2026-10-25T01:50:00+01:00'], ['51,1', '2026-10-25T01:10:00Z'])
  source.semanticSegments.push({startTimeTimezoneUtcOffsetMinutes: -240, timelinePath: [
    {point: '51,2', time: '2026-10-26T00:30:00Z'}
  ]})
  const {points} = parseTimeline(source)
  assert.equal(points[1].t - points[0].t, 20 * 60_000)
  assert.equal(buildRoute(points).days, 1)
})

test('raw positions work alone and do not double up valid paths', () => {
  const rawSignals = [{wifiScan: {}}, {position: {timestamp: startTime, LatLng: '0°, 0°'}},
    {position: {timestamp: endTime, LatLng: '0°, 0.02°'}},
    {position: {timestamp: endTime, LatLng: '10°, 100°', accuracyMeters: 3000}}]
  const {points, skipped} = parseTimeline({rawSignals})
  assert.equal(points.length, 2)
  assert.equal(skipped, 1)
  const detailed = android(['20,10', startTime], ['21,11', endTime])
  assert.equal(parseTimeline({...detailed, rawSignals}).points[0].lat, 20)
})

test('Takeout Records across the date line use the shorter distance', () => {
  const {points} = parseTimeline({locations: [
    {timestampMs: String(Date.parse(startTime)), latitudeE7: 0, longitudeE7: 1790000000},
    {timestamp: endTime, latitudeE7: 0, longitudeE7: -1790000000}
  ]})
  const result = buildRoute(points)
  assert.ok(Math.abs(result.km - 222.39) < 0.01)
  assert.equal(result.points[1].gap, true)
})

test('legacy monthly Takeout uses sampled paths, visits and endpoints', () => {
  const duration = {startTimestamp: startTime, endTimestamp: endTime}
  const {points} = parseTimeline({timelineObjects: [
    {activitySegment: {duration, startLocation: {latitudeE7: -300000000, longitudeE7: 200000000},
      simplifiedRawPath: {points: [{latE7: -300110000, lngE7: 200330000, timestamp: '2025-12-31T18:17:00Z'}]},
      endLocation: {latitudeE7: -300200000, longitudeE7: 200500000}}},
    {placeVisit: {duration: {startTimestampMs: '1767254400000'}, location: {latitudeE7: -301000000, longitudeE7: 201000000}}}
  ]})
  assert.equal(points.length, 4)
  assert.equal(points[1].lat, -30.011)
  assert.ok(points[3].estimated)
})

test('removes implausible returns while protecting tagged flights', () => {
  const source = android(['0,0', startTime], ['10,0', '2025-12-31T18:17:00Z'], ['0,0.01', endTime])
  assert.equal(parseTimeline(source).removed, 1)
  source.semanticSegments.push({startTime, endTime, activity: {topCandidate: {type: 'FLYING'}}})
  assert.equal(parseTimeline(source).removed, 0)
})

test('keeps sparse international round trips even without a flight tag', () => {
  const source = android(['35,140', '2026-06-01T17:00:00+09:00'],
    ['37,-122', '2026-06-01T12:00:00-07:00'], ['35,140', '2026-06-02T18:00:00+09:00'])
  const {points} = parseTimeline(source)
  assert.equal(points.length, 3)
  const route = buildRoute(points)
  assert.ok(route.km > 16000 && route.km < 18000)
  assert.deepEqual(route.points.map(p => p.gap), [false, true, true])
})

test('empty, unrelated, incomplete and stationary files fail with guidance', () => {
  for (const invalid of [null, [], {}, {locations: [null, 12]}, {semanticSegments: [null, {timelinePath: {}}]}]) {
    assert.throws(() => parseTimeline(invalid), /No usable journey/)
  }
  const {points} = parseTimeline(android(['0,0', startTime], ['0,0', endTime]))
  assert.throws(() => buildRoute(points), /No movement/)
})

test('large multi-year history with repeated journeys is monotone', () => {
  const locations = Array.from({length: 100_000}, (_, i) => ({
    timestampMs: Date.UTC(2024, 0, 1) + i * 900_000, latitudeE7: 600000000, longitudeE7: i % 2 * 100000
  }))
  const {points} = parseTimeline({locations})
  assert.equal(points.length, locations.length)
  const route = buildRoute(points)
  assert.equal(route.days, 1042)
  assert.ok(route.points.every((p, i) => !i || p.km > route.points[i - 1].km))
})

test('trim removes repeated visits near either end and marks the new inferred span',()=>{
  const samples=[0,.001,.02,.005,.98,.995,1].map((lon,i)=>({lat:0,lon,t:i*600000,day:'2026-01-01'}))
  const visible=trimEnds(samples)
  assert.deepEqual(visible.map(p=>p.lon),[.02,.98])
  assert.equal(visible[1].afterTrim,true)
  assert.equal(buildRoute(visible).points[1].gap,true)
  assert.equal(samples[4].afterTrim,undefined)
  assert.deepEqual(trimEnds(samples.slice(0,2)),[])
})

test('selectedTimeline strips extra metadata and proportions overlapping activities',()=>{
  const parsed=parseTimeline({
    semanticSegments:[
      {timelinePath:[
        {point:'45.4642°, 9.1900°',time:'2026-05-10T08:00:00+02:00'},
        {point:'47.3769°, 8.5417°',time:'2026-05-10T12:00:00+02:00'}
      ]},
      {
        startTime:'2026-05-10T08:00:00+02:00',
        endTime:'2026-05-10T12:00:00+02:00',
        activity:{distanceMeters:280000,topCandidate:{type:'IN_TRAIN'}}
      }
    ]
  })
  const out=selectedTimeline(parsed.points,parsed.activities,'2026')
  assert.equal(out.year,2026)
  assert.equal(out.lastYear,2026)
  assert.equal(out.offset,120)
  assert.equal(Math.round(out.km),280)
  assert.equal(out.timeline.semanticSegments.length,2)
  assert.equal(out.timeline.semanticSegments[1].activity.topCandidate.type,'IN_TRAIN')
})
