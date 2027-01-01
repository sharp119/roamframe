import test from 'node:test'
import assert from 'node:assert/strict'
import {trackData,trackRows} from '../public/tracks.js'
import {metricsProperties} from '../public/metrics.js'
import {readTimelineStream} from '../public/zip.js'

test('CSV accepts dated points and keeps undated rows in file order with a supplied date',()=>{
  const rows = trackRows('lat,longitude,date\n12,22,\n12,23,\n,24,\n13,25,2026-04-12T15:00:00+05:30','csv')
  const trip = trackData(rows,'2026-04-11')
  assert.equal(trip.points.length,3)
  assert.equal(trip.skipped,1)
  assert.equal(trip.points[2].zone,330)
  assert.ok(trip.points[0].t < trip.points[1].t)
})
test('photo statistics contain only buckets',()=>{
  const result = metricsProperties('photo_scan',{photos:29,missing:12,unsupported:3,name:'private',lat:1})
  assert.deepEqual(result,{photo_count:30,gps_missing_pct:25,unreadable_pct:10})
  assert.equal(metricsProperties('photo_scan',{...result,lat:1},true),null)
})
test('stream enforces cumulative decompression and declared size before passing any excess',async()=>{
  const data = new Blob(['12345'])
  const file = {stream:()=>data.stream(),size:5,budget:{remaining:9}}
  let bytes = 0
  await readTimelineStream(file,b=>{ bytes+=b.length })
  await assert.rejects(readTimelineStream(file,b=>{ bytes+=b.length }),/exceeds/)
  assert.equal(bytes,5)
  await assert.rejects(readTimelineStream({...file,budget:null,size:4},()=>{}),/declared/)
})
test('streamed Timeline handles nested values and filters by local year',async()=>{
  let result
  globalThis.self = {postMessage:r=>{ result=r }}
  await import('../public/worker.js')
  const locations = ['2025-12-30','2026-01-01','2026-01-02'].map(day=>({
    latitudeE7:123450000,longitudeE7:334450000,timestamp:day+'T01:00:00+05:30',unused:'a"[]\\,'
  }))
  const file = new Blob([JSON.stringify({locations,other:[1,{},[]]})])
  await self.onmessage({data:{file,year:'2026'}})
  assert.deepEqual(result.points.map(p=>p.day),['2026-01-01','2026-01-02'])
  await self.onmessage({data:new Blob(['{"locations":[{},]}'])})
  assert.match(result.error,/incomplete/)
})
