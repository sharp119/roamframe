import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {plan,distanceText} from '../public/film.js'
import {buildRoute,parseTimeline} from '../public/route.js'
import {record,recordingType,soundtrack} from '../public/record.js'

const demo=buildRoute(parseTimeline(JSON.parse(readFileSync(new URL('../public/demo.json',import.meta.url)))).points)
const journey=coordinates=>buildRoute(coordinates.map(([lat,lon],i)=>({lat,lon,t:3600000*i,day:'2026-01-01'})))
test('eastbound and westbound crossings stay near the date line',()=>{
  for(const sign of [1,-1]){
    const {path}=plan(journey([[40,179*sign],[40,-179*sign]]),1)
    assert.ok(Math.abs(path.at(-1).x-path[0].x)<2.1)
  }
})
for(const aspect of [16/9,1,9/16]){
  test('dot remains visible and final view includes every leg at aspect '+aspect,()=>{
    for(const route of [demo,journey([[89.9,0],[85.8,120]]),journey([[0,0],[0,.0001]]),journey([[-30,151],[21,-160],[48,-122],[20,-100],[22,143]])]){
      const {frame,path}=plan(route,aspect)
      let km=0
      for(let j=0;j<=500;j++){
        const {tip,x,y,view}=frame(j/500)
        assert.ok(view>0&&Number.isFinite(view))
        assert.ok(Math.abs(tip.x-x)/view<.42)
        assert.ok(Math.abs(tip.y-y)*aspect/view<.3)
        assert.ok(tip.km>=km)
        km=tip.km
      }
      assert.ok(Math.abs(km-route.km)<.00001)
      const {x,y,view}=frame(1)
      assert.ok(path.every(p=>Math.abs(p.x-x)/view<.41&&Math.abs(p.y-y)*aspect/view<.29))
    }
  })
}
test('units change display only',()=>{
  assert.match(distanceText(1.609344,'mi'),/^1 mi$/)
  assert.match(distanceText(100,'km'),/^100 km$/)
})
test('music loops from the chosen point and fades to silence',()=>{
  const events=[]
  const gain={setValueAtTime:(...a)=>events.push(a),linearRampToValueAtTime:(...a)=>events.push(a)}
  const source={connect:()=>({connect(){}}),start:(...a)=>events.push(a)}
  const context={currentTime:1,createBufferSource:()=>source,createGain:()=>({gain})}
  soundtrack(context,{duration:3},{duration:15,fade:true,offset:2,volume:.7},3,{})
  assert.equal(source.loop,true)
  assert.deepEqual(events.at(-2),[0,13])
  assert.deepEqual(events.at(-1),[1,2,12])
})
test('recording unavailable on unsupported platforms',async()=>{
  assert.equal(recordingType(false),'')
  await assert.rejects(record(null,null,null,null,null),/unavailable/)
})

test('cancel releases the recording stream and rejects incomplete video',async t=>{
  class Recorder{
    static isTypeSupported(type){return type.startsWith('video/webm')}
    start(){this.state='recording'}
    stop(){this.state='inactive';this.onstop()}
  }
  let stopped=false,frameCancelled=false
  const stream={getTracks:()=>[{stop(){stopped=true}}]}
  class Canvas{captureStream(){return stream}}
  const shim={MediaRecorder:Recorder,HTMLCanvasElement:Canvas,requestAnimationFrame:()=>1,cancelAnimationFrame:()=>{frameCancelled=true}}
  Object.assign(globalThis,shim)
  t.after(()=>{for(const key in shim)delete globalThis[key]})
  assert.match(recordingType(true),/^video\/webm/)
  const job=new AbortController()
  const pending=record(new Canvas(),()=>{},{quality:720},null,null,job.signal,()=>{})
  job.abort()
  await assert.rejects(pending,{name:'AbortError'})
  assert.ok(stopped&&frameCancelled)
})

test('the annual camera visits every demo month and retains dense tracks',()=>{
  for(const [aspect,duration,fps] of [[16/9,180,30],[9/16,90,60]]){
    const {frame}=plan(demo,aspect,duration)
    const shown=new Set()
    for(let i=0;i<duration*fps;i++)shown.add(frame(i/(duration*fps)).tip.day.slice(5,7))
    assert.equal(shown.size,12)
    assert.equal(frame(1).end,1)
  }
  const dense=journey(Array.from({length:20001},(_,i)=>[45,10+i*.00001]))
  assert.equal(plan(dense,16/9,180).path.length,20001)
})
