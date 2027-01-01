import {distance} from './route.js'

export const mobilePhotos = !!globalThis.matchMedia?.('(pointer: coarse), (max-width: 720px)').matches
const PHOTO_SCAN_CONCURRENCY = mobilePhotos ? 1 : 4
const PHOTO_HEADER_BYTES = 4096
const PHOTO_METADATA_LIMIT = 1024 * 1024
const PHOTO_CONTAINER_LIMIT = 512
const PHOTO_PAGE_SIZE = mobilePhotos ? 6 : 16
const PHOTO_GROUP_RADIUS_KM = 0.5
const DAY_MS = 86_400_000
let photoReviewNumber = 0

const photoFormats = {
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  heic: 'image/heic',
  avif: 'image/avif'
}

function photoError() {
  return new Error('Photo metadata could not be read.')
}

function checkPhotoAbort(signal) {
  if (signal?.aborted) throw new DOMException('Photo scan cancelled.', 'AbortError')
}

function fitsPhotoRange(start, length, end) {
  return Number.isSafeInteger(start) && Number.isSafeInteger(length) &&
    start >= 0 && length >= 0 && length <= end - start
}

function photoAscii(view, start, length) {
  let value = ''
  for (let i = start; i < start + length; i++) value += String.fromCharCode(view.getUint8(i))
  return value
}

function hasExifHeader(view) {
  return view.byteLength >= 6 && photoAscii(view, 0, 6) === 'Exif\x00\x00'
}

// A stalled iCloud item should never hold the rest of a selection hostage.
async function photoRead(blob, signal, timeout) {
  checkPhotoAbort(signal)
  let timer, abort
  try {
    return await Promise.race([blob.arrayBuffer(),new Promise((_,reject) => {
      abort = () => reject(new DOMException('Cancelled','AbortError'))
      signal?.addEventListener('abort',abort,{once:true})
      timer = setTimeout(() => reject(new Error('timeout')),timeout)
    })])
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort',abort)
  }
}

function photoReader(file, signal, timeout) {
  let prefix
  return async (start, length) => {
    checkPhotoAbort(signal)
    if (!fitsPhotoRange(start, length, file.size) || length > PHOTO_METADATA_LIMIT) throw photoError()
    if (prefix && start + length <= prefix.byteLength) {
      return new DataView(prefix, start, length)
    }
    const buffer = await photoRead(file.slice(start, start + length),signal,timeout)
    checkPhotoAbort(signal)
    if (buffer.byteLength !== length) throw photoError()
    if (start === 0 && length <= PHOTO_HEADER_BYTES) prefix = buffer
    return new DataView(buffer)
  }
}

function tiffEntries(view, start, littleEndian) {
  if (start < 8 || !fitsPhotoRange(start, 2, view.byteLength)) return null
  const count = view.getUint16(start, littleEndian)
  if (count > 1024 || !fitsPhotoRange(start + 2, count * 12 + 4, view.byteLength)) return null
  const entries = new Map()
  const sizes = {2: 1, 3: 2, 4: 4, 5: 8}
  for (let index = 0; index < count; index++) {
    const entry = start + 2 + index * 12
    const tag = view.getUint16(entry, littleEndian)
    const type = view.getUint16(entry + 2, littleEndian)
    const units = view.getUint32(entry + 4, littleEndian)
    const bytes = sizes[type] * units
    if (!bytes) continue
    const valueOffset = bytes <= 4 ? entry + 8 : view.getUint32(entry + 8, littleEndian)
    if (fitsPhotoRange(valueOffset, bytes, view.byteLength)) {
      entries.set(tag, {type, units, valueOffset})
    }
  }
  return entries
}

function photoDayStamp(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.slice(0,4) < '1900') {
    return NaN
  }
  const stamp = Date.parse(value + 'T00:00:00Z')
  return Number.isFinite(stamp) && new Date(stamp).toISOString().slice(0, 10) === value ? stamp : NaN
}

function exifPhotoDate(value, offset, fraction) {
  const match = /^(\d{4}):(\d{2}):(\d{2})(?:[ T](\d{2}):(\d{2}):(\d{2}))?$/.exec(value)
  if (!match) return null
  const [, year, month, date, hours, minutes, seconds] = match
  const day = year + '-' + month + '-' + date
  const midnight = photoDayStamp(day)
  if (!Number.isFinite(midnight)) return null
  const hour = Number(hours)
  const minute = Number(minutes)
  const second = Number(seconds)
  if (hour > 23 || minute > 59 || second > 59 || !hours) return {day, time: null}
  const zone = /^([+-])(\d{2}):(\d{2})$/.exec(offset)
  let offsetMinutes = 0
  if (zone && +zone[2] <= 14 && +zone[3] < 60) {
    const totalMinutes = +zone[2] * 60 + +zone[3]
    if (totalMinutes <= 14 * 60) offsetMinutes = zone[1] === '-' ? -totalMinutes : totalMinutes
  }
  const milliseconds = /^\d+$/.test(fraction) ? Number((fraction + '000').slice(0, 3)) : 0
  return {day, time: midnight + ((hour * 60 + minute - offsetMinutes) * 60 + second) * 1000 + milliseconds}
}

function parsePhotoExif(payload) {
  const skip = hasExifHeader(payload) ? 6 : 0
  const view = new DataView(payload.buffer, payload.byteOffset + skip, payload.byteLength - skip)
  if (view.byteLength < 8) throw photoError()
  const order = view.getUint16(0)
  const littleEndian = order === 0x4949
  if ((!littleEndian && order !== 0x4d4d) || view.getUint16(2, littleEndian) !== 42) throw photoError()
  const root = tiffEntries(view, view.getUint32(4, littleEndian), littleEndian)
  if (!root) throw photoError()

  function text(entries, tag) {
    const entry = entries?.get(tag)
    if (entry?.type !== 2 || entry.units > 128) return ''
    return photoAscii(view, entry.valueOffset, entry.units).split('\x00', 1)[0].trim()
  }

  function directory(tag) {
    const entry = root.get(tag)
    if (entry?.type !== 4 || entry.units !== 1) return null
    return tiffEntries(view, view.getUint32(entry.valueOffset, littleEndian), littleEndian)
  }

  const camera = directory(0x8769)
  const gps = directory(0x8825)

  function gpsCoordinate(tag, refTag, positive, negative, limit) {
    const field = gps?.get(tag)
    const ref = text(gps, refTag)
    if (field?.type !== 5 || field.units !== 3 || (ref !== positive && ref !== negative)) return null
    const parts = []
    for (let i = 0; i < 3; i++) {
      const part = field.valueOffset + i * 8
      const numerator = view.getUint32(part, littleEndian)
      const denominator = view.getUint32(part + 4, littleEndian)
      if (!denominator) return null
      parts.push(numerator / denominator)
    }
    const [degrees, minutes, seconds] = parts
    const decimal = degrees + minutes / 60 + seconds / 3600
    if (minutes >= 60 || seconds >= 60 || decimal > limit) return null
    return ref === negative && decimal ? -decimal : decimal
  }

  const capture = exifPhotoDate(text(camera, 0x9003), text(camera, 0x9011), text(camera, 0x9291)) ??
    exifPhotoDate(text(camera, 0x9004), text(camera, 0x9012), text(camera, 0x9292)) ??
    exifPhotoDate(text(root, 0x0132), text(camera, 0x9010), text(camera, 0x9290))
  const lat = gpsCoordinate(2, 1, 'N', 'S', 90)
  const lon = gpsCoordinate(4, 3, 'E', 'W', 180)
  return {day: capture?.day ?? '', time: capture?.time ?? null, lat, lon}
}

async function jpegPhotoExif(read, size) {
  let cursor = 2
  for (let index = 0; cursor < size && index < PHOTO_CONTAINER_LIMIT; index++) {
    const marker = await read(cursor, 2)
    if (marker.getUint8(0) !== 0xff) throw photoError()
    const code = marker.getUint8(1)
    if (code === 0xff) { cursor++; continue }
    if (code === 0xd9 || code === 0xda) return null
    if (code === 0x01 || (code >= 0xd0 && code <= 0xd7)) { cursor += 2; continue }
    const length = (await read(cursor + 2, 2)).getUint16(0)
    if (length < 2 || !fitsPhotoRange(cursor + 2, length, size)) throw photoError()
    if (code === 0xe1 && length >= 8 && hasExifHeader(await read(cursor + 4, 6))) {
      return read(cursor + 4, length - 2)
    }
    cursor += length + 2
  }
  throw photoError()
}

async function pngPhotoExif(read, size) {
  let cursor = 8
  for (let index = 0; cursor < size && index < PHOTO_CONTAINER_LIMIT; index++) {
    const header = await read(cursor, 8)
    const length = header.getUint32(0)
    const type = photoAscii(header, 4, 4)
    if (!fitsPhotoRange(cursor, length + 12, size)) throw photoError()
    if (type === 'IEND') return null
    if (type === 'eXIf') return read(cursor + 8, length)
    cursor += length + 12
  }
  throw photoError()
}

async function webpPhotoExif(read, size, prefix) {
  const end = prefix.getUint32(4, true) + 8
  if (end < 12 || end > size) throw photoError()
  let cursor = 12
  for (let index = 0; cursor < end && index < PHOTO_CONTAINER_LIMIT; index++) {
    if (!fitsPhotoRange(cursor, 8, end)) throw photoError()
    const header = await read(cursor, 8)
    const type = photoAscii(header, 0, 4)
    const length = header.getUint32(4, true)
    const padded = length + length % 2
    if (!fitsPhotoRange(cursor + 8, padded, end)) throw photoError()
    if (type === 'EXIF') return read(cursor + 8, length)
    cursor += 8 + padded
  }
  if (cursor === end) return null
  throw photoError()
}

async function heifPhotoBox(read, start, end) {
  if (!fitsPhotoRange(start, 8, end)) throw photoError()
  const header = await read(start, 8)
  const size = header.getUint32(0)
  const type = photoAscii(header, 4, 4)
  let headerSize = 8
  let length = size || end - start
  if (size === 1) {
    if (!fitsPhotoRange(start, 16, end)) throw photoError()
    headerSize = 16
    length = Number((await read(start + 8, 8)).getBigUint64(0))
  }
  if (length < headerSize || !fitsPhotoRange(start, length, end)) throw photoError()
  return {type, start: start + headerSize, end: start + length}
}

async function heifExifItems(read, info) {
  if (!fitsPhotoRange(info.start, 6, info.end)) throw photoError()
  const version = (await read(info.start, 1)).getUint8(0)
  if (version > 1) throw photoError()
  const countBytes = version === 0 ? 2 : 4
  if (!fitsPhotoRange(info.start + 4, countBytes, info.end)) throw photoError()
  const field = await read(info.start + 4, countBytes)
  const count = version === 0 ? field.getUint16(0) : field.getUint32(0)
  if (count > PHOTO_CONTAINER_LIMIT) throw photoError()
  let cursor = info.start + 4 + countBytes
  const ids = new Set()
  for (let index = 0; index < count; index++) {
    const item = await heifPhotoBox(read, cursor, info.end)
    cursor = item.end
    if (item.type !== 'infe' || item.start === item.end) continue
    const itemVersion = (await read(item.start, 1)).getUint8(0)
    if (itemVersion !== 2 && itemVersion !== 3) continue
    const idBytes = itemVersion === 2 ? 2 : 4
    const fieldBytes = 4 + idBytes + 2 + 4
    if (!fitsPhotoRange(item.start, fieldBytes, item.end)) throw photoError()
    const entry = await read(item.start, fieldBytes)
    if (photoAscii(entry, fieldBytes - 4, 4) === 'Exif') {
      const id = itemVersion === 2 ? entry.getUint16(4) : entry.getUint32(4)
      ids.add(id)
    }
  }
  return ids
}

function heifExifExtents(view, ids) {
  if (view.byteLength < 8) throw photoError()
  const version = view.getUint8(0)
  if (version > 2) throw photoError()
  const offsetWidth = view.getUint8(4) >> 4
  const lengthWidth = view.getUint8(4) & 15
  const baseWidth = view.getUint8(5) >> 4
  const indexWidth = version === 0 ? 0 : view.getUint8(5) & 15
  if ([offsetWidth, lengthWidth, baseWidth, indexWidth].some(width => width > 8)) throw photoError()
  let cursor = 6

  function uint(width) {
    if (!fitsPhotoRange(cursor, width, view.byteLength)) throw photoError()
    let value = 0
    for (let i = 0; i < width; i++) value = value * 256 + view.getUint8(cursor++)
    if (!Number.isSafeInteger(value)) throw photoError()
    return value
  }

  const count = uint(version < 2 ? 2 : 4)
  if (count > PHOTO_CONTAINER_LIMIT) throw photoError()
  for (let item = 0; item < count; item++) {
    const id = uint(version < 2 ? 2 : 4)
    const method = version === 0 ? 0 : uint(2) & 15
    const reference = uint(2)
    const base = uint(baseWidth)
    const extentCount = uint(2)
    if (extentCount > PHOTO_CONTAINER_LIMIT) throw photoError()
    const wanted = ids.has(id) && reference === 0 && method <= 1 && extentCount > 0
    const extents = []
    for (let index = 0; index < extentCount; index++) {
      uint(indexWidth)
      const offset = base + uint(offsetWidth)
      const length = uint(lengthWidth)
      if (wanted) extents.push({offset: offset, length: length})
    }
    if (wanted) return {method: method, extents: extents}
  }
  throw photoError()
}

async function heifPhotoExif(read, size) {
  let cursor = 0
  let meta
  for (let index = 0; cursor < size && index < PHOTO_CONTAINER_LIMIT; index++) {
    const box = await heifPhotoBox(read, cursor, size)
    cursor = box.end
    if (box.type === 'meta') { meta = box; break }
  }
  if (!meta) {
    if (cursor === size) return null
    throw photoError()
  }
  let info, locations, itemData
  cursor = meta.start + 4
  if (cursor > meta.end) throw photoError()
  for (let index = 0; cursor < meta.end && index < PHOTO_CONTAINER_LIMIT; index++) {
    const box = await heifPhotoBox(read, cursor, meta.end)
    cursor = box.end
    if (box.type === 'iinf') info = box
    if (box.type === 'iloc') locations = box
    if (box.type === 'idat') itemData = box
  }
  if (cursor !== meta.end) throw photoError()
  if (!info) return null
  const ids = await heifExifItems(read, info)
  if (!ids.size) return null
  if (!locations) throw photoError()
  const {method, extents} = heifExifExtents(await read(locations.start, locations.end - locations.start), ids)
  const container = method === 1 ? itemData : {start: 0, end: size}
  if (!container) throw photoError()
  let length = 0
  for (const extent of extents) {
    const start = container.start + extent.offset
    const count = extent.length || (container.end - start)
    if (!fitsPhotoRange(start, count, container.end) || length + count > PHOTO_METADATA_LIMIT) throw photoError()
    length += count
  }
  if (length < 4) throw photoError()
  const bytes = new Uint8Array(length)
  let destination = 0
  for (const extent of extents) {
    const start = container.start + extent.offset
    const count = extent.length || (container.end - start)
    const part = await read(start, count)
    bytes.set(new Uint8Array(part.buffer, part.byteOffset, part.byteLength), destination)
    destination += count
  }
  const tiff = new DataView(bytes.buffer).getUint32(0) + 4
  if (tiff >= length) throw photoError()
  return new DataView(bytes.buffer, tiff)
}

async function readOnePhoto(file, id, signal, timeout) {
  const record = {id: id, file: file, day: '', time: null, lat: null, lon: null,
    format: '', unreadable: false, excluded: false}
  try {
    const read = photoReader(file, signal, timeout)
    const header = await read(0, Math.min(PHOTO_HEADER_BYTES, file.size))
    const bytes = header.byteLength
    // Shortlist candidates from the header already in memory. Equality still
    // requires checking the entire file, even if size and metadata match.
    let hint = 0
    for (let i=0;i<bytes;i++) hint = (Math.imul(hint,31)+header.getUint8(i))|0
    record.hint = file.size + '/' + hint
    let payload
    if (bytes >= 2 && header.getUint16(0) === 0xffd8) {
      record.format = 'jpeg'
      payload = await jpegPhotoExif(read, file.size)
    } else if (bytes >= 8 && header.getUint32(0) === 0x89504e47 && header.getUint32(4) === 0x0d0a1a0a) {
      record.format = 'png'
      payload = await pngPhotoExif(read, file.size)
    } else if (bytes >= 12 && photoAscii(header, 0, 4) === 'RIFF' && photoAscii(header, 8, 4) === 'WEBP') {
      record.format = 'webp'
      payload = await webpPhotoExif(read, file.size, header)
    } else if (bytes >= 16 && photoAscii(header, 4, 4) === 'ftyp') {
      const typeBox = await heifPhotoBox(read, 0, file.size)
      const brands = await read(typeBox.start, Math.min(typeBox.end - typeBox.start, 128))
      const formats = new Set()
      for (let index = 0; index + 4 <= brands.byteLength; index += 4) {
        if (index !== 4) formats.add(photoAscii(brands, index, 4))
      }
      if (formats.has('avif') || formats.has('avis')) record.format = 'avif'
      else if (['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs', 'mif1', 'msf1']
        .some(brand => formats.has(brand))) record.format = 'heic'
      if (record.format) payload = await heifPhotoExif(read, file.size)
    }
    if (payload) Object.assign(record, parsePhotoExif(payload))
    if (!record.format) record.unreadable = true
  } catch (error) {
    checkPhotoAbort(signal)
    record.timedOut = error.message === 'timeout'
    record.unreadable = true
  }
  return record
}

export async function scanPhotos(files, {signal, onProgress, timeout = 12000} = {}) {
  checkPhotoAbort(signal)
  const queue = Array.from(files)
  const records = new Array(queue.length)
  const batch = globalThis.crypto?.randomUUID?.() ??
    Date.now().toString(36) + '-' + Math.random().toString(36).slice(2)
  let next = 0
  let completed = 0
  let lastProgress = performance.now()
  onProgress?.(0, queue.length)
  await Promise.all(Array.from({length: Math.min(PHOTO_SCAN_CONCURRENCY, queue.length)}, async () => {
    while (next < queue.length) {
      checkPhotoAbort(signal)
      const index = next++
      records[index] = await readOnePhoto(queue[index], 'photo-' + batch + '-' + index, signal, timeout)
      if (records[index].timedOut) records[index] = await readOnePhoto(queue[index], records[index].id, signal, timeout)
      checkPhotoAbort(signal)
      completed++
      const now = performance.now()
      if (completed === queue.length || (mobilePhotos && completed % 3 === 0) || now - lastProgress >= 50) {
        lastProgress = now
        onProgress?.(completed, queue.length)
        await new Promise(resolve => setTimeout(resolve,0))
      }
    }
  }))
  checkPhotoAbort(signal)
  return records
}

// Only compare same-size candidates. Read in chunks and never persist fingerprints.
export async function uniquePhotos(existing, records, signal) {
  const groups = new Map()
  function keep(record) {
    const size = record.hint
    if (!groups.has(size)) groups.set(size,[])
    groups.get(size).push(record.file)
  }
  for (const record of existing) if (!record.unreadable) keep(record)
  async function equal(a,b) {
    if (a === b) return true
    const chunk = 256 * 1024
    for (let end=a.size; end>0; end-=chunk) {
      const i = Math.max(0,end-chunk)
      const x = new Uint8Array(await photoRead(a.slice(i,end),signal,6000))
      const y = new Uint8Array(await photoRead(b.slice(i,end),signal,6000))
      if (x.length !== end-i || y.length !== x.length) return false
      for (let j=0;j<x.length;j++) if (x[j] !== y[j]) return false
    }
    return true
  }
  const fresh = []
  for (const record of records) {
    checkPhotoAbort(signal)
    let duplicate = false
    if (!record.unreadable) {
      for (const file of groups.get(record.hint) || []) {
        try { if (await equal(file,record.file)) { duplicate = true; break } }
        catch { checkPhotoAbort(signal); break }
      }
      if (!duplicate) keep(record)
    }
    if (!duplicate) fresh.push(record)
  }
  return fresh
}

function hasPhotoLocation(record) {
  return Number.isFinite(record.lat) && Math.abs(record.lat) <= 90 &&
    Number.isFinite(record.lon) && Math.abs(record.lon) <= 180
}

export function photoStops(records) {
  const ordered = records
    .filter(record => !record.excluded && Number.isFinite(photoDayStamp(record.day)) && hasPhotoLocation(record))
    .sort((a, b) => a.day.localeCompare(b.day) ||
      (Number.isFinite(a.time) ? a.time : Infinity) - (Number.isFinite(b.time) ? b.time : Infinity))
  const stops = []
  for (const record of ordered) {
    const previous = stops.at(-1)
    if (previous && record.day === previous.day && distance(previous, record) <= PHOTO_GROUP_RADIUS_KM) {
      previous.photoIds.push(record.id)
      if (!previous.name && record.name) previous.name = record.name
    } else {
      stops.push({
        id: record.id, day: record.day, lat: record.lat, lon: record.lon, time: record.time ?? null,
        name: record.name || undefined, source: 'photo', photoIds: [record.id]
      })
    }
  }
  return stops
}

function photoMatches(record, filter) {
  if (filter === 'all') return true
  if (filter === 'excluded') return record.excluded
  if (record.excluded) return false
  if (filter === 'mapped') return Boolean(record.day) && hasPhotoLocation(record)
  if (filter === 'location') return !hasPhotoLocation(record)
  if (filter === 'date') return !record.day
  return record.unreadable
}

function photoShared(records, property, fallback) {
  const first = records[0][property] ?? fallback
  return records.every(record => (record[property] ?? fallback) === first) ? first : fallback
}

function updatePhotoRecord(record, detail) {
  const next = {...record}
  const day = photoDayStamp(detail.day)
  if (Number.isFinite(day)) {
    const formerDay = photoDayStamp(record.day)
    next.day = detail.day
    next.time = Number.isFinite(record.time) && Number.isFinite(formerDay) ? record.time + day - formerDay : null
  }
  if (hasPhotoLocation(detail)) {
    next.lat = detail.lat
    next.lon = detail.lon
    if (next.lat !== record.lat || next.lon !== record.lon) delete next.name
  }
  if (typeof detail.name === 'string' && detail.name.trim()) next.name = detail.name.trim()
  return next
}

function photoCard(record, selection, thumbnails, onSelect) {
  const entry = document.createElement('li')
  const label = document.createElement('label')
  label.className = 'photo-card'
  const input = document.createElement('input')
  input.type = 'checkbox'
  input.checked = selection.has(record.id)
  input.addEventListener('change', () => onSelect(record.id, input.checked))
  const thumbnail = document.createElement('span')
  thumbnail.className = 'photo-thumb'
  thumbnail.setAttribute('aria-hidden', 'true')
  thumbnail.textContent = 'Preview unavailable'
  const imageType = photoFormats[record.format]
  if (imageType) {
    const load = () => {
      if (mobilePhotos) {
        for (const url of thumbnails) URL.revokeObjectURL(url)
        thumbnails.length = 0
        for (const img of entry.parentNode.querySelectorAll('.photo-thumb img')) {
          img.parentElement.textContent = 'View'
        }
      }
      const url = URL.createObjectURL(record.file.slice(0,record.file.size,imageType))
      thumbnails.push(url)
      const image = document.createElement('img')
      image.alt = ''
      image.loading = 'lazy'
      image.decoding = 'async'
      image.addEventListener('load', () => image.classList.add('photo-loaded'), {once:true})
      image.addEventListener('error', () => { thumbnail.textContent = 'No preview' }, {once:true})
      image.src = url
      thumbnail.replaceChildren(image)
    }
    if (mobilePhotos) {
      thumbnail.textContent = 'View'
      thumbnail.removeAttribute('aria-hidden')
      thumbnail.setAttribute('role','button')
      thumbnail.tabIndex = 0
      thumbnail.onclick = event => { event.preventDefault(); load() }
      thumbnail.onkeydown = event => { if (event.key === 'Enter' || event.key === ' ') thumbnail.click() }
    } else load()
  }
  const description = document.createElement('span')
  description.className = 'photo-description'
  const name = document.createElement('strong')
  name.className = 'photo-name'
  name.textContent = record.file.name || 'Untitled photo'
  name.title = name.textContent
  const date = document.createElement('span')
  date.textContent = record.day || 'Missing date'
  const state = document.createElement('span')
  state.textContent = record.excluded ? 'Excluded' :
    record.day && hasPhotoLocation(record) ? 'Mapped' :
    record.timedOut ? 'Timed out · try Files' : record.unreadable ? 'Unreadable metadata' :
    hasPhotoLocation(record) ? 'Location found' : 'Missing location'
  if (record.name) description.title = record.name
  description.append(name, date, state)
  label.append(input, thumbnail, description)
  entry.append(label)
  return entry
}

export function reviewPhotos(records, {edit, onChange}) {
  const dialog = document.createElement('dialog')
  dialog.className = 'photo-review'
  const reviewId = 'photo-review-' + ++photoReviewNumber
  dialog.setAttribute('aria-labelledby', reviewId + '-title')
  dialog.innerHTML = '<h2>Review photos</h2>' +
    '<button type="button" class="close" aria-label="Close photo review">×</button>' +
    '<p class="photo-summary" data-summary></p>' +
    '<div class="photo-toolbar">' +
      '<label>Show <select data-filter>' +
        '<option value="all">All photos</option><option value="mapped">Mapped</option>' +
        '<option value="location">Missing location</option><option value="date">Missing date</option>' +
        '<option value="unreadable">Unreadable metadata</option><option value="excluded">Excluded</option>' +
      '</select></label>' +
      '<button type="button" data-select>Select all results</button>' +
      '<button type="button" data-clear>Clear selection</button>' +
    '</div>' +
    '<p class="photo-selection" data-count role="status"></p>' +
    '<div class="photo-toolbar photo-bulk">' +
      '<button type="button" data-edit>Edit date or location</button>' +
      '<button type="button" data-exclude>Exclude</button><button type="button" data-restore>Include</button>' +
    '</div>' +
    '<p class="photo-error" data-error role="alert" hidden></p>' +
    '<ul class="photo-results" role="list" aria-label="Photos"></ul>' +
    '<p class="photo-empty" data-empty hidden>No photos match this filter.</p>' +
    '<div class="photo-toolbar photo-pagination" data-pagination>' +
      '<button type="button" data-prev>Previous</button><span data-page role="status"></span>' +
      '<button type="button" data-next>Next</button>' +
    '</div>'
  const find = selector => dialog.querySelector(selector)
  const filter = find('[data-filter]')
  const select = find('[data-select]')
  const clear = find('[data-clear]')
  const editButton = find('[data-edit]')
  const exclude = find('[data-exclude]')
  const restore = find('[data-restore]')
  const results = find('.photo-results')
  results.id = reviewId + '-results'
  find('h2').id = reviewId + '-title'
  filter.setAttribute('aria-controls', results.id)
  const previous = find('[data-prev]')
  const next = find('[data-next]')
  const error = find('[data-error]')
  const selection = new Set()
  const thumbnails = []
  let current = records.slice()
  let matching = []
  let byId = new Map()
  let page = 0
  let busy = false

  function clearThumbnails() {
    for (const url of thumbnails) URL.revokeObjectURL(url)
    thumbnails.length = 0
  }

  function updateControls() {
    const count = selection.size
    let includesExcluded = false
    let includesActive = false
    for (const id of selection) {
      if (byId.get(id).excluded) includesExcluded = true
      else includesActive = true
      if (includesExcluded && includesActive) break
    }
    find('[data-count]').textContent = count + ' selected'
    select.disabled = busy || !matching.length || count === matching.length
    clear.disabled = busy || !count
    editButton.disabled = busy || !count
    exclude.disabled = busy || !includesActive
    restore.disabled = busy || !includesExcluded
  }

  function drawPage() {
    clearThumbnails()
    const pages = Math.max(1, Math.ceil(matching.length / PHOTO_PAGE_SIZE))
    page = Math.min(page, pages - 1)
    const first = page * PHOTO_PAGE_SIZE
    const visible = matching.slice(first, first + PHOTO_PAGE_SIZE)
    const cards = visible.map(record => photoCard(record, selection, thumbnails, (id, checked) => {
      if (checked) selection.add(id)
      else selection.delete(id)
      updateControls()
    }))
    results.replaceChildren(...cards)
    results.scrollTop = 0
    find('[data-empty]').hidden = Boolean(matching.length)
    find('[data-pagination]').hidden = pages < 2
    find('[data-page]').textContent = 'Page ' + (page + 1) + ' of ' + pages
    previous.disabled = page === 0
    next.disabled = page >= pages - 1
    updateControls()
  }

  function refreshPhotos() {
    let mapped = 0
    let excluded = 0
    for (const record of current) {
      if (record.excluded) excluded++
      else if (photoMatches(record, 'mapped')) mapped++
    }
    find('[data-summary]').textContent = current.length + (current.length === 1 ? ' photo · ' : ' photos · ') + mapped + ' mapped · ' + excluded + ' excluded'
    matching = current.filter(record => photoMatches(record, filter.value))
    byId = new Map(matching.map(record => [record.id, record]))
    drawPage()
  }

  function applyChanges(update) {
    current = current.map(record => selection.has(record.id) ? update(record) : record)
    selection.clear()
    refreshPhotos()
    onChange(current.slice())
  }

  function changeExclusion(excluded) {
    applyChanges(record => ({...record, excluded: excluded}))
    filter.focus()
  }

  filter.addEventListener('change', () => { selection.clear(); page = 0; refreshPhotos() })
  select.addEventListener('click', () => {
    for (const record of matching) selection.add(record.id)
    for (const input of results.querySelectorAll('input')) input.checked = true
    updateControls()
    clear.focus()
  })
  clear.addEventListener('click', () => {
    selection.clear()
    for (const input of results.querySelectorAll('input')) input.checked = false
    updateControls()
    select.focus()
  })
  previous.addEventListener('click', () => { page--; drawPage(); if (previous.disabled) next.focus() })
  next.addEventListener('click', () => { page++; drawPage(); if (next.disabled) previous.focus() })
  exclude.addEventListener('click', () => changeExclusion(true))
  restore.addEventListener('click', () => changeExclusion(false))
  editButton.addEventListener('click', async () => {
    const picked = matching.filter(record => selection.has(record.id))
    if (!picked.length) return
    const lat = photoShared(picked, 'lat', null)
    const lon = photoShared(picked, 'lon', null)
    const sharedLocation = hasPhotoLocation({lat: lat, lon: lon})
    busy = true
    error.hidden = true
    updateControls()
    try {
      const detail = await edit({
        day: photoShared(picked, 'day', ''), lat: sharedLocation ? lat : null,
        lon: sharedLocation ? lon : null, name: photoShared(picked, 'name', ''), photoCount: picked.length
      })
      if (detail && dialog.open) applyChanges(record => updatePhotoRecord(record, detail))
    } catch {
      error.textContent = 'The selected photos could not be updated.'
      error.hidden = false
    } finally {
      busy = false
      updateControls()
      if (dialog.open) (editButton.disabled ? filter : editButton).focus()
    }
  })
  find('.close').addEventListener('click', () => dialog.close())
  dialog.addEventListener('close', () => {
    clearThumbnails()
    dialog.remove()
  }, {once: true})
  document.body.append(dialog)
  refreshPhotos()
  dialog.showModal()
  return dialog
}
