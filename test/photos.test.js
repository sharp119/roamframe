import assert from 'node:assert/strict'
import {test} from 'node:test'
import {photoStops, scanPhotos, uniquePhotos} from '../public/photos.js'

function exifFixture({little = true, date = '2025:12:31 23:59:59', gps = true, gpsBroken = false} = {}) {
  const bytes = Buffer.alloc(280)
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const word = (offset, value) => data.setUint16(offset, value, little)
  const long = (offset, value) => data.setUint32(offset, value, little)
  const entry = (offset, tag, type, count, value) => {
    word(offset, tag)
    word(offset + 2, type)
    long(offset + 4, count)
    if (typeof value === 'string') bytes.write(value, offset + 8)
    else long(offset + 8, value)
  }
  bytes.write(little ? 'II' : 'MM')
  word(2, 42)
  long(4, 8)
  word(8, gps ? 2 : 1)
  entry(10, 0x8769, 4, 1, 48)
  if (gps) entry(22, 0x8825, 4, 1, 102)
  word(48, 3)
  entry(50, 0x9003, 2, 20, 180)
  entry(62, 0x9011, 2, 7, 202)
  entry(74, 0x9291, 2, 4, '275')
  bytes.write(date, 180)
  bytes.write('+05:45', 202)
  if (gps) {
    word(102, 4)
    entry(104, 1, 2, 2, 'S')
    entry(116, 2, 5, 3, 220)
    entry(128, 3, 2, 2, 'W')
    entry(140, 4, 5, 3, 244)
    for (const [index, number] of [33, 30, 0, 118, 15, 30].entries()) {
      long(220 + index * 8, number)
      long(224 + index * 8, gpsBroken && index === 4 ? 0 : 1)
    }
  }
  return bytes
}

function byteField(value, width, little = false) {
  const field = Buffer.alloc(width)
  if (little) field.writeUIntLE(value, 0, width)
  else field.writeUIntBE(value, 0, width)
  return field
}

function jpegFixture(tiff) {
  const signature = Buffer.from([0xff, 0xd8])
  const end = Buffer.from([0xff, 0xd9])
  if (!tiff) return Buffer.concat([signature, end])
  return Buffer.concat([
    signature, Buffer.from([0xff, 0xe1]), byteField(tiff.length + 8, 2),
    Buffer.from('Exif\0\0'), tiff, end
  ])
}

function pngFixture(tiff, imageSize) {
  const chunk = (type, data = Buffer.alloc(0)) => Buffer.concat([
    byteField(data.length, 4), Buffer.from(type), data, Buffer.alloc(4)
  ])
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', Buffer.alloc(13)),
    chunk('IDAT', Buffer.alloc(imageSize)), chunk('eXIf', tiff), chunk('IEND')
  ])
}

function webpFixture(tiff, imageSize) {
  const chunk = (type, data) => Buffer.concat([
    Buffer.from(type), byteField(data.length, 4, true), data, Buffer.alloc(data.length % 2)
  ])
  const body = Buffer.concat([Buffer.from('WEBP'), chunk('VP8 ', Buffer.alloc(imageSize)), chunk('EXIF', tiff)])
  return Buffer.concat([Buffer.from('RIFF'), byteField(body.length, 4, true), body])
}

function box(type, ...parts) {
  const content = Buffer.concat(parts)
  return Buffer.concat([byteField(8 + content.length, 4), Buffer.from(type), content])
}

function heifFixture(tiff, {dataBox = false, brand = 'heic'} = {}) {
  const item = Buffer.concat([byteField(6, 4), Buffer.from('Exif\0\0'), tiff])
  const info = box('iinf', Buffer.alloc(4), byteField(1, 2),
    box('infe', Buffer.from([2, 0, 0, 0]), byteField(7, 2), Buffer.alloc(2), Buffer.from('Exif\0')))
  const ftyp = box('ftyp', Buffer.from(brand), Buffer.alloc(4), Buffer.from('mif1'))
  const image = box('mdat', Buffer.alloc(48_000))
  const base = Buffer.concat([Buffer.from([dataBox ? 1 : 0, 0, 0, 0, 0x44, 0]), byteField(1, 2), byteField(7, 2)])
  if (dataBox) {
    const locations = box('iloc', base, byteField(1, 2), Buffer.alloc(2), byteField(2, 2),
      byteField(1, 4), byteField(10, 4), byteField(13, 4), byteField(item.length - 10, 4))
    const data = box('idat', Buffer.alloc(1), item.subarray(0, 10), Buffer.alloc(2), item.subarray(10))
    return Buffer.concat([ftyp, image, box('meta', Buffer.alloc(4), info, locations, data)])
  }
  const location = ftyp.length + image.length + 8
  const locations = box('iloc', base, Buffer.alloc(2), byteField(1, 2), byteField(location, 4), byteField(item.length, 4))
  return Buffer.concat([ftyp, image, box('mdat', item), box('meta', Buffer.alloc(4), info, locations)])
}

function sizedPhoto(name, contents, reads) {
  const file = new File([contents], name, {lastModified: Date.UTC(2020, 0, 1)})
  if (reads) {
    const slice = file.slice.bind(file)
    file.slice = (start, end, type) => {
      reads.push([start, end])
      return slice(start, end, type)
    }
  }
  return file
}

test('extracts JPEG capture day, timezone, subseconds and signed GPS with both EXIF byte orders', async () => {
  const files = [true, false].map(little => sizedPhoto('same.jpg', jpegFixture(exifFixture({little}))))
  const progress = []
  const records = await scanPhotos(files, {onProgress: (done, total) => progress.push([done, total])})
  assert.notEqual(records[0].id, records[1].id)
  assert.deepEqual(records.map(record => record.file), files)
  for (const record of records) {
    assert.equal(record.day, '2025-12-31')
    assert.equal(record.time, Date.parse('2025-12-31T23:59:59.275+05:45'))
    assert.equal(record.lat, -33.5)
    assert.equal(record.lon, -(118.25 + 30 / 3600))
    assert.equal(record.format, 'jpeg')
    assert.equal(record.unreadable, false)
  }
  assert.deepEqual(progress[0], [0, 2])
  assert.deepEqual(progress.at(-1), [2, 2])
})

test('handles PNG, WebP, HEIC and AVIF without reading their image payloads', async () => {
  const tiff = exifFixture()
  const observed = [[], [], [], []]
  const files = [
    sizedPhoto('photo.png', pngFixture(tiff, 96_000), observed[0]),
    sizedPhoto('photo.webp', webpFixture(tiff, 96_001), observed[1]),
    sizedPhoto('photo.heic', heifFixture(tiff), observed[2]),
    sizedPhoto('photo.avif', heifFixture(tiff, {brand: 'avif', dataBox: true}), observed[3])
  ]
  const records = await scanPhotos(files)
  assert.deepEqual(records.map(record => record.format), ['png', 'webp', 'heic', 'avif'])
  for (const [index, record] of records.entries()) {
    assert.equal(record.unreadable, false)
    assert.equal(record.day, '2025-12-31')
    assert.equal(record.lat, -33.5)
    assert.ok(observed[index].some(([start]) => start > 45_000))
    assert.ok(observed[index].reduce((total, [start, end]) => total + end - start, 0) < 4600)
  }
})

test('retains unsupported, malformed and missing metadata for corrections without inventing capture dates', async () => {
  const files = [
    sizedPhoto('no-exif.jpg', jpegFixture()),
    sizedPhoto('bad-exif.jpg', jpegFixture(Buffer.from('II\0\0\0\0\0\0'))),
    sizedPhoto('unsupported.gif', Buffer.from('GIF89a')),
    sizedPhoto('bad-date.jpg', jpegFixture(exifFixture({date: '2025:02:29 10:00:00'}))),
    sizedPhoto('no-location.jpg', jpegFixture(exifFixture({gps: false}))),
    sizedPhoto('bad-location.jpg', jpegFixture(exifFixture({gpsBroken: true})))
  ]
  const records = await scanPhotos(files)
  assert.deepEqual(records.map(record => record.unreadable), [false, true, true, false, false, false])
  assert.deepEqual(records.map(record => record.day), ['', '', '', '', '2025-12-31', '2025-12-31'])
  assert.deepEqual(records.map(record => record.lon), [null, null, null, -(118.25 + 30 / 3600), null, null])
  assert.deepEqual(photoStops(records), [])
})

test('processes a large batch in input order and cancels after queued reads', async () => {
  const jpeg = jpegFixture(exifFixture())
  const files = Array.from({length: 750}, (_, index) => sizedPhoto(index + '.jpg', jpeg))
  const result = await scanPhotos(files)
  assert.equal(new Set(result.map(record => record.id)).size, files.length)
  assert.deepEqual(result.map(record => record.file), files)

  const controller = new AbortController()
  const reads = []
  const pending = Array.from({length: 30}, (_, index) => sizedPhoto(index + '.jpg', jpeg, reads))
  const scan = scanPhotos(pending, {signal: controller.signal})
  controller.abort()
  await assert.rejects(scan, {name: 'AbortError'})
  assert.ok(reads.length > 0 && reads.length < pending.length)
})

test('groups nearby consecutive fixes per day while preserving revisits and manual corrections', () => {
  const first = '2025-05-01'
  const second = '2025-05-02'
  const photos = [
    {id: 'evening', day: first, lat: 1, lon: 0, time: 400},
    {id: 'morning', day: first, lat: 1, lon: 0, time: 100},
    {id: 'nearby', day: first, lat: 1.003, lon: 0, time: 200, name: 'Park'},
    {id: 'far', day: first, lat: 5, lon: 0, time: 300},
    {id: 'excluded', day: first, lat: 19, lon: 0, time: 301, excluded: true},
    {id: 'missing', day: first, lat: null, lon: 0, time: 302},
    {id: 'invalid', day: '2025-02-30', lat: 41, lon: 4, time: 400},
    {id: 'manual', day: second, lat: 1, lon: 0, time: null}
  ]
  const original = structuredClone(photos)
  const result = photoStops(photos)
  assert.deepEqual(result, photoStops(photos))
  assert.deepEqual(photos, original)
  assert.deepEqual(result.map(stop => stop.photoIds), [['morning', 'nearby'], ['far'], ['evening'], ['manual']])
  assert.deepEqual(result.map(stop => stop.id), ['morning', 'far', 'evening', 'manual'])
  assert.equal(result[0].name, 'Park')
  assert.equal(result[3].time, null)
  assert.ok(result.every(stop => stop.source === 'photo'))
})

test('a stalled iPhone item cannot block 29 other photos and exact copies are skipped', async () => {
  const jpeg = jpegFixture(exifFixture())
  const batch = Array.from({length:30},(_,i) => sizedPhoto(i+'.jpg',Buffer.concat([jpeg,Buffer.of(i)])))
  batch[9].slice = () => ({arrayBuffer:() => new Promise(()=>{})})
  const records = await scanPhotos(batch,{timeout:30})
  assert.equal(records.filter(r=>r.day).length,29)
  assert.equal(records[9].timedOut,true)
  const [copy] = await scanPhotos([sizedPhoto('renamed.jpg',Buffer.concat([jpeg,Buffer.of(0)]))])
  assert.deepEqual(await uniquePhotos(records,[copy]),[])
  assert.equal((await uniquePhotos([],records)).length,30)
})
