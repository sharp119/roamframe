// Zero-dependency ISO-BMFF (.mp4) fast-start muxer + WebCodecs H.264 / AAC offline encoder
// with automatic B-frame CTTS composition offsets and graceful MediaRecorder fallback.

import { frameRange } from './engine-plan.js'
import { soundtrack } from './record.js'

const encAscii = str => {
  const b = new Uint8Array(str.length)
  for (let i = 0; i < str.length; i++) b[i] = str.charCodeAt(i)
  return b
}

function u16(v) {
  const b = new Uint8Array(2)
  new DataView(b.buffer).setUint16(0, v, false)
  return b
}

function u32(v) {
  const b = new Uint8Array(4)
  new DataView(b.buffer).setUint32(0, v >>> 0, false)
  return b
}

function i32(v) {
  const b = new Uint8Array(4)
  new DataView(b.buffer).setInt32(0, v | 0, false)
  return b
}

function u64(v) {
  const b = new Uint8Array(8)
  const dv = new DataView(b.buffer)
  const hi = Math.floor(v / 0x100000000)
  const lo = v >>> 0
  dv.setUint32(0, hi >>> 0, false)
  dv.setUint32(4, lo, false)
  return b
}

function concatBytes(...parts) {
  let len = 0
  for (const p of parts) len += p.byteLength
  const out = new Uint8Array(len)
  let pos = 0
  for (const p of parts) {
    out.set(p instanceof Uint8Array ? p : new Uint8Array(p), pos)
    pos += p.byteLength
  }
  return out
}

export function box(type, ...payloads) {
  let len = 8
  for (const p of payloads) len += p.byteLength
  const out = new Uint8Array(len)
  const dv = new DataView(out.buffer)
  dv.setUint32(0, len, false)
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i)
  let pos = 8
  for (const p of payloads) {
    out.set(p instanceof Uint8Array ? p : new Uint8Array(p), pos)
    pos += p.byteLength
  }
  return out
}

function fullBox(type, version, flags, ...payloads) {
  const vf = new Uint8Array(4)
  vf[0] = version & 0xff
  vf[1] = (flags >> 16) & 0xff
  vf[2] = (flags >> 8) & 0xff
  vf[3] = flags & 0xff
  return box(type, vf, ...payloads)
}

const IDENTITY_MATRIX = concatBytes(
  u32(0x00010000), u32(0), u32(0),
  u32(0), u32(0x00010000), u32(0),
  u32(0), u32(0), u32(0x40000000)
)

function buildEsds(audioSpecificConfig) {
  const asc = audioSpecificConfig?.byteLength ? new Uint8Array(audioSpecificConfig) : new Uint8Array([0x11, 0x90])
  // DecoderSpecificInfo (tag 0x05)
  const dsi = concatBytes(new Uint8Array([0x05, asc.length]), asc)
  // DecoderConfigDescriptor (tag 0x04): objectType=0x40 (MPEG-4 AAC), streamType=0x15 (audio)
  const dcdBody = concatBytes(
    new Uint8Array([0x40, 0x15, 0x00, 0x00, 0x00]),
    u32(192000), // maxBitrate
    u32(192000), // avgBitrate
    dsi
  )
  const dcd = concatBytes(new Uint8Array([0x04, dcdBody.length]), dcdBody)
  // SLConfigDescriptor (tag 0x06)
  const slc = new Uint8Array([0x06, 0x01, 0x02])
  // ES_Descriptor (tag 0x03)
  const esBody = concatBytes(u16(2), new Uint8Array([0x00]), dcd, slc)
  const es = concatBytes(new Uint8Array([0x03, esBody.length]), esBody)
  return fullBox('esds', 0, 0, es)
}

function runLengthEncodePairs(values) {
  const runs = []
  for (let i = 0; i < values.length; i++) {
    const v = values[i]
    if (runs.length && runs[runs.length - 1][1] === v) runs[runs.length - 1][0]++
    else runs.push([1, v])
  }
  return runs
}

function buildVideoTrak({ width, height, fps, avcC, samples, chunkOffset }) {
  const timescale = fps * 1000
  const sampleDelta = 1000
  const sampleCount = samples.length
  const duration = sampleCount * sampleDelta
  const mvhdDuration = Math.round((sampleCount * 1000) / fps)

  const tkhd = fullBox(
    'tkhd', 0, 0x000003,
    u32(0), u32(0), u32(1), u32(0), u32(mvhdDuration),
    u32(0), u32(0), u16(0), u16(0), u16(0), u16(0),
    IDENTITY_MATRIX,
    u32(width << 16), u32(height << 16)
  )

  const mdhd = fullBox(
    'mdhd', 0, 0,
    u32(0), u32(0), u32(timescale), u32(duration),
    u16(0x55c4), u16(0)
  )

  const hdlr = fullBox('hdlr', 0, 0, u32(0), encAscii('vide'), u32(0), u32(0), u32(0), encAscii('VideoHandler\0'))
  const vmhd = fullBox('vmhd', 0, 1, u16(0), u16(0), u16(0), u16(0))
  const dref = fullBox('dref', 0, 0, u32(1), fullBox('url ', 0, 1))
  const dinf = box('dinf', dref)

  const compressor = new Uint8Array(32)
  const avc1 = box(
    'avc1',
    new Uint8Array(6), u16(1),
    u16(0), u16(0), u32(0), u32(0), u32(0),
    u16(width), u16(height),
    u32(0x00480000), u32(0x00480000), u32(0),
    u16(1), compressor, u16(0x0018), u16(0xffff),
    box('avcC', avcC)
  )
  const stsd = fullBox('stsd', 0, 0, u32(1), avc1)
  const stts = fullBox('stts', 0, 0, u32(1), u32(sampleCount), u32(sampleDelta))

  // Compute CTTS if any encoded chunk had B-frame PTS != DTS
  let hasCtts = false
  let minOffset = 0
  const rawOffsets = new Int32Array(sampleCount)
  const firstTs = samples[0]?.timestamp ?? 0
  for (let i = 0; i < sampleCount; i++) {
    const ptsTicks = Math.round(((samples[i].timestamp - firstTs) * timescale) / 1_000_000)
    const dtsTicks = i * sampleDelta
    const off = ptsTicks - dtsTicks
    rawOffsets[i] = off
    if (off !== 0) hasCtts = true
    if (off < minOffset) minOffset = off
  }
  let ctts = null
  if (hasCtts) {
    const shifted = new Int32Array(sampleCount)
    for (let i = 0; i < sampleCount; i++) shifted[i] = rawOffsets[i] - minOffset
    const runs = runLengthEncodePairs(shifted)
    const body = new Uint8Array(4 + runs.length * 8)
    const dv = new DataView(body.buffer)
    dv.setUint32(0, runs.length, false)
    for (let i = 0; i < runs.length; i++) {
      dv.setUint32(4 + i * 8, runs[i][0], false)
      dv.setUint32(8 + i * 8, runs[i][1] >>> 0, false)
    }
    ctts = fullBox('ctts', 0, 0, body)
  }

  const keyIndices = []
  for (let i = 0; i < sampleCount; i++) if (samples[i].key) keyIndices.push(i + 1)
  const stssBody = new Uint8Array(4 + keyIndices.length * 4)
  const stssDv = new DataView(stssBody.buffer)
  stssDv.setUint32(0, keyIndices.length, false)
  for (let i = 0; i < keyIndices.length; i++) stssDv.setUint32(4 + i * 4, keyIndices[i], false)
  const stss = fullBox('stss', 0, 0, stssBody)

  const stsc = fullBox('stsc', 0, 0, u32(1), u32(1), u32(sampleCount), u32(1))

  const stszBody = new Uint8Array(8 + sampleCount * 4)
  const stszDv = new DataView(stszBody.buffer)
  stszDv.setUint32(0, 0, false)
  stszDv.setUint32(4, sampleCount, false)
  for (let i = 0; i < sampleCount; i++) stszDv.setUint32(8 + i * 4, samples[i].size ?? samples[i].data.byteLength, false)
  const stsz = fullBox('stsz', 0, 0, stszBody)

  const co64 = fullBox('co64', 0, 0, u32(1), u64(chunkOffset))

  const stbl = ctts
    ? box('stbl', stsd, stts, ctts, stss, stsc, stsz, co64)
    : box('stbl', stsd, stts, stss, stsc, stsz, co64)
  const minf = box('minf', vmhd, dinf, stbl)
  const mdia = box('mdia', mdhd, hdlr, minf)
  return box('trak', tkhd, mdia)
}

function buildAudioTrak({ sampleRate, channels, asc, samples, chunkOffset }) {
  const sampleCount = samples.length
  const sampleDelta = 1024
  const duration = sampleCount * sampleDelta
  const mvhdDuration = Math.round((duration * 1000) / sampleRate)

  const tkhd = fullBox(
    'tkhd', 0, 0x000003,
    u32(0), u32(0), u32(2), u32(0), u32(mvhdDuration),
    u32(0), u32(0), u16(0), u16(0), u16(0x0100), u16(0),
    IDENTITY_MATRIX,
    u32(0), u32(0)
  )
  const mdhd = fullBox(
    'mdhd', 0, 0,
    u32(0), u32(0), u32(sampleRate), u32(duration),
    u16(0x55c4), u16(0)
  )
  const hdlr = fullBox('hdlr', 0, 0, u32(0), encAscii('soun'), u32(0), u32(0), u32(0), encAscii('SoundHandler\0'))
  const smhd = fullBox('smhd', 0, 0, u16(0), u16(0))
  const dref = fullBox('dref', 0, 0, u32(1), fullBox('url ', 0, 1))
  const dinf = box('dinf', dref)

  const mp4a = box(
    'mp4a',
    new Uint8Array(6), u16(1),
    u32(0), u32(0),
    u16(channels), u16(16),
    u16(0), u16(0),
    u32(sampleRate << 16),
    buildEsds(asc)
  )
  const stsd = fullBox('stsd', 0, 0, u32(1), mp4a)
  const stts = fullBox('stts', 0, 0, u32(1), u32(sampleCount), u32(sampleDelta))
  const stsc = fullBox('stsc', 0, 0, u32(1), u32(1), u32(sampleCount), u32(1))

  const stszBody = new Uint8Array(8 + sampleCount * 4)
  const stszDv = new DataView(stszBody.buffer)
  stszDv.setUint32(0, 0, false)
  stszDv.setUint32(4, sampleCount, false)
  for (let i = 0; i < sampleCount; i++) stszDv.setUint32(8 + i * 4, samples[i].byteLength, false)
  const stsz = fullBox('stsz', 0, 0, stszBody)
  const co64 = fullBox('co64', 0, 0, u32(1), u64(chunkOffset))

  const stbl = box('stbl', stsd, stts, stsc, stsz, co64)
  const minf = box('minf', smhd, dinf, stbl)
  const mdia = box('mdia', mdhd, hdlr, minf)
  return box('trak', tkhd, mdia)
}

export function muxMp4({ width, height, fps, avcC, videoSamples, videoParts, audio = null }) {
  const ftyp = box('ftyp', encAscii('isom'), u32(0x200), encAscii('isomiso2avc1mp41'))
  const mvhdDuration = Math.round((videoSamples.length * 1000) / fps)
  const nextTrackId = audio ? 3 : 2
  const mvhd = fullBox(
    'mvhd', 0, 0,
    u32(0), u32(0), u32(1000), u32(mvhdDuration),
    u32(0x00010000), u16(0x0100), new Uint8Array(10),
    IDENTITY_MATRIX,
    new Uint8Array(24),
    u32(nextTrackId)
  )

  let videoBytes = 0
  for (const s of videoSamples) videoBytes += s.size ?? s.data.byteLength
  let audioBytes = 0
  if (audio) for (const a of audio.samples) audioBytes += a.byteLength

  // First pass with dummy co64 offsets (co64 is fixed 64-bit width so moov byte length is invariant!)
  const dummyVideoTrak = buildVideoTrak({ width, height, fps, avcC, samples: videoSamples, chunkOffset: 0 })
  const dummyAudioTrak = audio
    ? buildAudioTrak({ sampleRate: audio.sampleRate, channels: audio.channels, asc: audio.asc, samples: audio.samples, chunkOffset: 0 })
    : null
  const dummyMoov = dummyAudioTrak ? box('moov', mvhd, dummyVideoTrak, dummyAudioTrak) : box('moov', mvhd, dummyVideoTrak)

  const mdatPayloadBytes = videoBytes + audioBytes
  const useLargeMdat = mdatPayloadBytes + 8 > 0xffffffff
  const mdatHeaderBytes = useLargeMdat ? 16 : 8
  const videoChunkOffset = ftyp.byteLength + dummyMoov.byteLength + mdatHeaderBytes
  const audioChunkOffset = videoChunkOffset + videoBytes

  const videoTrak = buildVideoTrak({ width, height, fps, avcC, samples: videoSamples, chunkOffset: videoChunkOffset })
  const audioTrak = audio
    ? buildAudioTrak({ sampleRate: audio.sampleRate, channels: audio.channels, asc: audio.asc, samples: audio.samples, chunkOffset: audioChunkOffset })
    : null
  const moov = audioTrak ? box('moov', mvhd, videoTrak, audioTrak) : box('moov', mvhd, videoTrak)

  const mdatHeader = useLargeMdat
    ? concatBytes(u32(1), encAscii('mdat'), u64(mdatPayloadBytes + 16))
    : concatBytes(u32(mdatPayloadBytes + 8), encAscii('mdat'))

  const blobParts = [ftyp, moov, mdatHeader]
  if (videoParts) blobParts.push(...videoParts)
  else for (const s of videoSamples) blobParts.push(s.data)
  if (audio) for (const a of audio.samples) blobParts.push(a)
  return new Blob(blobParts, { type: 'video/mp4' })
}

export async function selectH264Config(width, height, fps) {
  if (typeof VideoEncoder === 'undefined') return null
  const shorter = Math.min(width,height)
  const bitrate = shorter >= 2160 ? 32_000_000 : shorter <= 720 ? 4_000_000 : fps >= 60 ? 12_000_000 : 9_000_000
  for (const codec of shorter >= 2160 ? ['avc1.640033','avc1.640034'] : ['avc1.64002a', 'avc1.640028', 'avc1.4d002a', 'avc1.4d0028', 'avc1.42e028']) {
    const cfg = {
      codec,
      width,
      height,
      bitrate,
      framerate: fps,
      avc: { format: 'avc' }
    }
    try {
      const res = await VideoEncoder.isConfigSupported(cfg)
      if (res.supported) return res.config || cfg
    } catch {
      // Try next profile/level
    }
  }
  return null
}

async function encodeAacTrack(audioBuffer, options, startSec, durationSec, signal) {
  if (!audioBuffer) return null
  if (typeof AudioEncoder === 'undefined' || typeof AudioData === 'undefined') return undefined
  const sampleRate = 48000
  const channels = 2
  const aacCfg = { codec: 'mp4a.40.2', sampleRate, numberOfChannels: channels, bitrate: 192_000 }
  try {
    const sup = await AudioEncoder.isConfigSupported(aacCfg)
    if (!sup.supported) return undefined
  } catch {
    return undefined
  }

  const totalSamples = Math.round(options.duration * sampleRate)
  const offline = new OfflineAudioContext(channels, totalSamples, sampleRate)
  soundtrack(offline, audioBuffer, options, 0, offline.destination)
  const rendered = await offline.startRendering()
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')

  const sliceStart = Math.min(rendered.length, Math.round(startSec * sampleRate))
  const sliceLen = Math.min(rendered.length - sliceStart, Math.round(durationSec * sampleRate))
  const ch0 = rendered.getChannelData(0).subarray(sliceStart, sliceStart + sliceLen)
  const ch1 = rendered.getChannelData(1).subarray(sliceStart, sliceStart + sliceLen)

  const packets = []
  let asc = null
  let encErr = null
  const encoder = new AudioEncoder({
    output(chunk, meta) {
      if (!asc && meta?.decoderConfig?.description) {
        const d = meta.decoderConfig.description
        asc = new Uint8Array(d instanceof ArrayBuffer ? d.slice(0) : d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength))
      }
      const buf = new Uint8Array(chunk.byteLength)
      chunk.copyTo(buf)
      packets.push(buf)
    },
    error(e) { encErr = e }
  })
  encoder.configure(aacCfg)

  const frameSize = 1024
  for (let pos = 0; pos < sliceLen; pos += frameSize) {
    if (signal?.aborted) { encoder.close(); throw new DOMException('Aborted', 'AbortError') }
    if (encErr) throw encErr
    const count = Math.min(frameSize, sliceLen - pos)
    const planar = new Float32Array(frameSize * 2)
    planar.set(ch0.subarray(pos, pos + count), 0)
    planar.set(ch1.subarray(pos, pos + count), frameSize)
    const ad = new AudioData({
      format: 'f32-planar',
      sampleRate,
      numberOfFrames: frameSize,
      numberOfChannels: channels,
      timestamp: Math.round((pos * 1_000_000) / sampleRate),
      data: planar
    })
    encoder.encode(ad)
    ad.close()
  }
  await encoder.flush()
  encoder.close()
  if (encErr) throw encErr
  return { sampleRate, channels, asc, samples: packets }
}

// Fallback real-time MediaRecorder capture only for older browsers lacking WebCodecs
async function recordFallback({ renderer, prepareBatch, readyUntil, fps, startFrame, stopFrame, audioBuffer, options, signal, onProgress }) {
  if (typeof MediaRecorder === 'undefined') throw new Error('Video export requires a modern browser supporting WebCodecs or MediaRecorder.')
  const types = ['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm']
  const mimeType = types.find(t => MediaRecorder.isTypeSupported(t)) || ''
  if (!mimeType) throw new Error('Video recording is unavailable in this browser.')

  const canvas = document.createElement('canvas')
  canvas.width = renderer.W
  canvas.height = renderer.H
  const stream = canvas.captureStream(fps)
  let actx = null, src = null
  if (audioBuffer) {
    actx = new AudioContext()
    const dest = actx.createMediaStreamDestination()
    const clipOpt = { ...options, duration: (stopFrame - startFrame) / fps }
    src = soundtrack(actx, audioBuffer, { ...clipOpt, offset: (options.offset + startFrame / fps) % audioBuffer.duration }, 0, dest)
    for (const track of dest.stream.getAudioTracks()) stream.addTrack(track)
  }

  const chunks = []
  const rec = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: Math.min(renderer.W,renderer.H) === 720 ? 4_000_000 : 10_000_000 })
  rec.ondataavailable = e => { if (e.data.size) chunks.push(e.data) }

  return await new Promise((resolve, reject) => {
    const cleanup = () => {
      src?.stop()
      actx?.close().catch(() => {})
      for (const tr of stream.getTracks()) tr.stop()
    }
    const onAbort = () => {
      if (rec.state !== 'inactive') rec.stop()
      cleanup()
      reject(new DOMException('Aborted', 'AbortError'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    rec.onerror = () => { cleanup(); reject(new Error('Browser video recorder stopped unexpectedly.')) }
    rec.onstop = () => {
      signal?.removeEventListener('abort', onAbort)
      cleanup()
      if (signal?.aborted) return
      resolve(new Blob(chunks, { type: mimeType.split(';')[0] }))
    }

    rec.start(250)
    const total = stopFrame - startFrame
    let t0 = performance.now()
    async function tick() {
      if (signal?.aborted) return
      const elapsedSec = (performance.now() - t0) / 1000
      const idx = Math.min(total, Math.floor(elapsedSec * fps))
      // Stop both clocks while the next stretch of map loads.
      const frame = Math.min(stopFrame - 1, startFrame + idx)
      if (frame >= readyUntil) {
        const paused = performance.now()
        rec.pause()
        try {
          await actx?.suspend()
          readyUntil = await prepareBatch(frame)
          if (signal?.aborted) return
          await actx?.resume()
          rec.resume()
          t0 += performance.now() - paused
        } catch (err) {
          if (rec.state !== 'inactive') rec.stop()
          cleanup()
          reject(err)
          return
        }
      }
      if (idx >= total) {
        renderer.renderFrame(canvas, stopFrame - 1)
        onProgress?.(100)
        rec.stop()
        return
      }
      renderer.renderFrame(canvas, startFrame + idx)
      onProgress?.(Math.round((idx / total) * 100))
      requestAnimationFrame(tick)
    }
    renderer.renderFrame(canvas, startFrame)
    requestAnimationFrame(tick)
  })
}

export async function exportClientMovie({
  renderer,
  atlas,
  frames,
  portrait,
  mode,
  fps,
  clipFrame = null,
  audioBuffer = null,
  options,
  signal,
  onStatus,
  onFallback
}) {
  const [startFrame, stopFrame] = frameRange(renderer.totalFrames, fps, clipFrame)
  const count = stopFrame - startFrame
  const durationSec = count / fps

  const prepareBatch = first => atlas.prefetchWindow(frames, portrait, mode, first, stopFrame, signal, (done, total) => {
    onStatus?.('maps', `Loading map detail · ${done}/${total}`, (first - startFrame) / count)
  })
  let readyUntil = await prepareBatch(startFrame)
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')

  // Phase 2: Check hardware WebCodecs H.264 + AAC availability
  const videoCfg = await selectH264Config(renderer.W, renderer.H, fps)
  let audioTrack = null
  if (videoCfg && audioBuffer) {
    audioTrack = await encodeAacTrack(audioBuffer, options, startFrame / fps, durationSec, signal)
  }

  // If WebCodecs VideoEncoder is unsupported (or audio was requested on a browser without AAC AudioEncoder), fall back cleanly
  if (!videoCfg || (audioBuffer && audioTrack === undefined)) {
    if (Math.min(renderer.W,renderer.H) >= 2160) throw new Error('4K encoding is unavailable with these settings.')
    onFallback?.()
    onStatus?.('rendering', 'Recording frames…', 0)
    return await recordFallback({
      renderer, prepareBatch, readyUntil, fps, startFrame, stopFrame, audioBuffer, options, signal,
      onProgress: pct => onStatus?.('rendering', `Rendering frames · ${pct}%`, pct / 100)
    })
  }

  onStatus?.('rendering', 'Rendering frames…', 0)
  const surface = typeof OffscreenCanvas !== 'undefined'
    ? new OffscreenCanvas(renderer.W, renderer.H)
    : Object.assign(document.createElement('canvas'), { width: renderer.W, height: renderer.H })

  const videoSamples = []
  // Retain sample sizes for the MP4 index. Hand encoded bytes to Blob storage
  // incrementally instead of holding every frame in the JavaScript heap.
  const videoParts = []
  let pending = [], pendingBytes = 0
  function flushPart() {
    if (pending.length) videoParts.push(new Blob(pending))
    pending = []
    pendingBytes = 0
  }
  let avcC = null
  let encError = null

  const encoder = new VideoEncoder({
    output(chunk, meta) {
      if (!avcC && meta?.decoderConfig?.description) {
        const d = meta.decoderConfig.description
        avcC = new Uint8Array(d instanceof ArrayBuffer ? d.slice(0) : d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength))
      }
      const data = new Uint8Array(chunk.byteLength)
      chunk.copyTo(data)
      pending.push(data)
      pendingBytes += data.byteLength
      if (pendingBytes >= 4 * 1024 ** 2) flushPart()
      videoSamples.push({
        size:data.byteLength,
        key: chunk.type === 'key',
        timestamp: chunk.timestamp
      })
    },
    error(e) { encError = e }
  })
  encoder.configure(videoCfg)

  const keyInterval = fps * 2
  const stepReport = Math.max(1, Math.min(30, Math.floor(count / 25)))

  try {
    for (let j = 0; j < count; j++) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
      if (encError) throw encError

      // Respect encoder backpressure to keep peak memory low on mobile and laptops
      while (encoder.encodeQueueSize > 8) {
        await new Promise(r => setTimeout(r, 4))
        if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
        if (encError) throw encError
      }

      if (startFrame + j >= readyUntil) readyUntil = await prepareBatch(startFrame + j)
      signal?.throwIfAborted()
      renderer.renderFrame(surface, startFrame + j)
      const timestamp = Math.round((j * 1_000_000) / fps)
      const vf = new VideoFrame(surface, { timestamp, duration: Math.round(1_000_000 / fps) })
      encoder.encode(vf, { keyFrame: j % keyInterval === 0 })
      vf.close()

      if ((j + 1) % stepReport === 0 || j + 1 === count) {
        const pct = Math.round(((j + 1) / count) * 100)
        onStatus?.('rendering', `Rendering frames · ${pct}%`, pct / 100)
        // Yield briefly to keep progress UI and cancel button responsive
        await new Promise(r => setTimeout(r, 0))
      }
    }
    await encoder.flush()
  } finally {
    if (encoder.state !== 'closed') encoder.close()
  }

  if (encError) throw encError
  if (!avcC || !videoSamples.length) throw new Error('Video encoder produced no output.')

  flushPart()
  return muxMp4({
    width: renderer.W,
    height: renderer.H,
    fps,
    avcC,
    videoSamples, videoParts,
    audio: audioTrack
  })
}
