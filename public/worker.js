import {parseTimeline,timelineParser} from './route.js'
import {timelineStreams,readTimelineStream} from './zip.js'

// Stream each top-level array element separately. Validate the enclosing JSON
// as well, so malformed input never silently turns into a partial journey.
async function streamTimeline(file,parser) {
  let shell = '', item = '', quoted = false, escaped = false, depth = 0
  let key = null, base = 0, comma = false
  const fields = new Set(['semanticSegments','locations','timelineObjects','rawSignals'])
  const decoder = new TextDecoder()
  function feed(text) {
    for (const ch of text) {
      if (!quoted && key !== null && depth === base && (ch === ',' || ch === ']')) {
        if (item.trim()) {
          const row = JSON.parse(item)
          if (!key) parser.consume([row])
          else if (fields.has(key)) parser.consume({[key]:[row]})
        } else if (ch === ',' || comma) throw new SyntaxError()
        item = ''
        comma = true
        if (ch === ',') continue
        key = null
      }
      if (!quoted && key === null && ch === '[' && (depth === 0 || depth === 1)) {
        const match = /"([^"\\]+)"\s*:\s*$/.exec(shell)
        key = depth === 0 ? '' : match?.[1] || '_'
        comma = false
        base = depth + 1
        shell += '['
      } else if (key === null) shell += ch
      else item += ch
      if (quoted) {
        if (escaped) escaped = false
        else if (ch === '\\') escaped = true
        else if (ch === '"') quoted = false
      } else if (ch === '"') quoted = true
      else if (ch === '[' || ch === '{') depth++
      else if (ch === ']' || ch === '}') depth--
    }
    if (item.length > 16*1024**2 || shell.length > 16*1024**2)
      throw new Error('An individual Timeline record exceeds 16 MB. Split this export.')
  }
  await readTimelineStream(file,chunk => feed(decoder.decode(chunk,{stream:true})))
  feed(decoder.decode())
  JSON.parse(shell)
}

self.onmessage = async ({data}) => {
  try {
    const file = data.file || data
    if (typeof file.slice !== 'function') return self.postMessage(parseTimeline(JSON.parse(await file.text())))
    const parser = timelineParser(data.year)
    if (typeof file.stream !== 'function') throw new Error('This browser cannot stream Timeline files. Update your browser or try a different device.')
    const files = await timelineStreams(file)
    for (const entry of files) await streamTimeline(entry,parser)
    self.postMessage({...parser.finish(),fileCount:files.length})
  } catch (error) {
    self.postMessage({error:error instanceof SyntaxError?'This JSON is incomplete or damaged. Try exporting it again.':error.message})
  }
}
