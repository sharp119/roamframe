// Zero-dependency client-side PKZIP extractor so users can drop Google Takeout
// or phone Timeline .zip archives directly without unzipping first.

export async function extractTimelineJsonText(blob) {
  const files = await timelineStreams(blob)
  let text = ''
  const decoder = new TextDecoder()
  await readTimelineStream(files[0],chunk => { text += decoder.decode(chunk,{stream:true}) })
  return text + decoder.decode()
}

export async function timelineStreams(blob) {
  const head = new Uint8Array(await blob.slice(0, 4).arrayBuffer())
  // Not a PKZIP header (0x50 0x4b 0x03 0x04) -> read directly as UTF-8 JSON text
  if (!(head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04)) {
    return [{stream:() => blob.stream(),size:blob.size}]
  }

  const tailLen = Math.min(blob.size, 65557)
  const tailBuf = await blob.slice(blob.size - tailLen).arrayBuffer()
  const tail = new DataView(tailBuf)
  let eocd = -1
  for (let i = tailLen - 22; i >= 0; i--) {
    if (tail.getUint32(i, true) === 0x06054b50) { eocd = i; break }
  }
  if (eocd === -1) throw new Error('Could not read the ZIP archive. Unzip it and choose the .json file.')

  const cdEntries = tail.getUint16(eocd + 10, true)
  const cdSize = tail.getUint32(eocd + 12, true)
  const cdOffset = tail.getUint32(eocd + 16, true)
  if (cdOffset === 0xffffffff || cdSize === 0xffffffff) {
    throw new Error('This ZIP64 archive is too large to unpack in memory. Unzip it and import Timeline.json.')
  }

  const cdBuf = await blob.slice(cdOffset, cdOffset + cdSize).arrayBuffer()
  const cd = new DataView(cdBuf)
  const cdBytes = new Uint8Array(cdBuf)
  const decoder = new TextDecoder()

  let pos = 0
  const entries = []
  for (let i = 0; i < cdEntries && pos + 46 <= cdSize; i++) {
    if (cd.getUint32(pos, true) !== 0x02014b50) break
    const flags = cd.getUint16(pos + 8, true)
    const method = cd.getUint16(pos + 10, true)
    const compSize = cd.getUint32(pos + 20, true)
    const uncompSize = cd.getUint32(pos + 24, true)
    const nameLen = cd.getUint16(pos + 28, true)
    const extraLen = cd.getUint16(pos + 30, true)
    const commentLen = cd.getUint16(pos + 32, true)
    const localOffset = cd.getUint32(pos + 42, true)
    const name = decoder.decode(cdBytes.subarray(pos + 46, pos + 46 + nameLen))
    pos += 46 + nameLen + extraLen + commentLen

    if (!/\.json$/i.test(name) || /__MACOSX|\/\./.test(name) || uncompSize === 0) continue
    if (flags & 1) continue // Encrypted entry
    const recognized = /(?:timeline|location[-_ ]?history|records|semantic location|(?:19|20)\d\d[_-])/i.test(name)
    entries.push({recognized,method,compSize,uncompSize,localOffset})
  }
  if (!entries.length) throw new Error('No Timeline .json file was found inside that ZIP archive.')
  const matches = entries.filter(entry => entry.recognized)
  const selected = matches.length ? matches : entries
  if (selected.length > 500) throw new Error('Choose a ZIP with at most 500 Timeline files.')
  const budget = {remaining:100 * 1024 ** 2}
  if (selected.reduce((sum,entry) => sum + entry.uncompSize,0) > budget.remaining)
    throw new Error('The combined Timeline JSON exceeds 100 MB. Split the archive.')
  return selected.map(entry => ({size:entry.uncompSize,budget,stream:() => entryStream(blob,entry)}))
}

export async function readTimelineStream(file, consume) {
  const reader = (await file.stream()).getReader()
  let bytes = 0
  try {
    while (true) {
      const {value,done} = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (file.budget && (file.budget.remaining -= value.byteLength) < 0)
        throw new Error('The combined Timeline JSON exceeds 100 MB. Split the archive.')
      if (bytes > file.size) throw new Error('ZIP data exceeds its declared size.')
      consume(value)
    }
    if (bytes !== file.size) throw new Error('Incomplete Timeline file. Try exporting again.')
  } finally {
    await reader.cancel().catch(() => {})
  }
}

async function entryStream(blob,best) {
  const lhBuf = await blob.slice(best.localOffset, best.localOffset + 30).arrayBuffer()
  const lh = new DataView(lhBuf)
  if (lh.getUint32(0, true) !== 0x04034b50) throw new Error('Corrupt ZIP entry header.')
  const lhNameLen = lh.getUint16(26, true)
  const lhExtraLen = lh.getUint16(28, true)
  const dataStart = best.localOffset + 30 + lhNameLen + lhExtraLen
  const compressedSlice = blob.slice(dataStart, dataStart + best.compSize)

  if (best.method === 0) {
    return compressedSlice.stream()
  }
  if (best.method === 8) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('This browser cannot decompress ZIP files. Unzip the file first.')
    }
    const stream = compressedSlice.stream().pipeThrough(new DecompressionStream('deflate-raw'))
    return stream
  }
  throw new Error('Unsupported ZIP compression method. Unzip the archive and choose the .json file.')
}
