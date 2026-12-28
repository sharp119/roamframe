import {parseTimeline} from './route.js'

self.onmessage = async ({data:file})=>{
  try {
    const data=JSON.parse((await file.text()).replace(/^\uFEFF/,''))
    self.postMessage(parseTimeline(data))
  } catch (error) {
    self.postMessage({error:error instanceof SyntaxError?'This JSON is incomplete or damaged. Try exporting it again.':error.message})
  }
}
