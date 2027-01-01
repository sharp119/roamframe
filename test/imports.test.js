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

test('multiple compressed monthly Timeline files form one route',async()=>{
  const {deflateRawSync}=await import('node:zlib')
  const local=[],directory=[]
  let offset=0
  for (const day of ['2026-02-11','2026-03-12']) {
    const name=Buffer.from(day+'_Timeline.json')
    const raw=Buffer.from(JSON.stringify({locations:[{timestamp:day+'T10:00:00Z',latitudeE7:3000000,longitudeE7:2000000}]}))
    const packed=deflateRawSync(raw)
    const header=Buffer.alloc(30)
    header.writeUInt32LE(0x04034b50)
    header.writeUInt16LE(name.length,26)
    const entry=Buffer.alloc(46)
    entry.writeUInt32LE(0x02014b50)
    entry.writeUInt16LE(8,10)
    entry.writeUInt32LE(packed.length,20)
    entry.writeUInt32LE(raw.length,24)
    entry.writeUInt16LE(name.length,28)
    entry.writeUInt32LE(offset,42)
    local.push(header,name,packed)
    directory.push(entry,name)
    offset+=header.length+name.length+packed.length
  }
  const end=Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(2,10)
  end.writeUInt32LE(Buffer.concat(directory).length,12)
  end.writeUInt32LE(offset,16)
  let result
  globalThis.self = {postMessage:r=>{ result=r }}
  await import('../public/worker.js?zip')
  await self.onmessage({data:{file:new Blob([...local,...directory,end])}})
  assert.equal(result.fileCount,2)
  assert.equal(result.points.length,2)
})

test('illustrative routing uses different road and rail layers and declines distant connections',async()=>{
  const {estimatePath}=await import('../public/map-styles.js')
  const {readFileSync}=await import('node:fs')
  const {gunzipSync}=await import('node:zlib')
  const raw=gunzipSync(readFileSync(new URL('../public/assets/geography.pack',import.meta.url)))
  let offset=raw.byteOffset+4160
  const cells=Array.from(new Uint32Array(raw.buffer,raw.byteOffset,1040),size=>{
    const start=offset
    offset+=size
    return new Uint16Array(raw.buffer,start,size/2)
  })
  const start={lat:28.62,lon:77.21}, end={lat:27.18,lon:78.02}
  const road=estimatePath(cells,start,{...end,mode:'road'})
  const rail=estimatePath(cells,start,{...end,mode:'rail'})
  assert.ok(road.length>2 && rail.length>2)
  assert.notDeepEqual(road,rail)
  assert.deepEqual(estimatePath(cells,start,{lat:0,lon:-34,mode:'road'}),[])
})
