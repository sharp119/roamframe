import {parseTimeline} from './route.js'
import {extractTimelineJsonText} from './zip.js'

self.onmessage = async ({data:file})=>{
  try {
    const raw = typeof file.slice === 'function' ? await extractTimelineJsonText(file) : await file.text()
    const data = JSON.parse(raw.replace(/^\uFEFF/,''))
    self.postMessage(parseTimeline(data))
  } catch (error) {
    self.postMessage({error:error instanceof SyntaxError?'This JSON is incomplete or damaged. Try exporting it again.':error.message})
  }
}
