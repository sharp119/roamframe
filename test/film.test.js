import test from 'node:test'
import assert from 'node:assert/strict'
import {soundtrack} from '../public/record.js'
import {alpsXY} from '../public/hero.js'
import {createPreview} from '../public/preview.js'

test('music loops from the chosen point and fades to silence',()=>{
  const events=[]
  const gain={setValueAtTime:(...a)=>events.push(a),linearRampToValueAtTime:(...a)=>events.push(a)}
  const source={connect:()=>({connect(){}}),start:(...a)=>events.push(a)}
  const context={currentTime:1,createBufferSource:()=>source,createGain:()=>({gain})}
  soundtrack(context,{duration:3},{duration:15,fade:true,offset:2,volume:.7},3,{})
  assert.equal(source.loop,true)
  assert.deepEqual(events.at(-2),[0,13])
  assert.deepEqual(events.at(-1),[1,2,12])
  assert.equal(soundtrack(context,null,{duration:15},0,{}),undefined)
})

test('landing Alps projection places Milan and Innsbruck inside mosaic bounds',()=>{
  const [mx,my]=alpsXY(45.46,9.19)
  const [ix,iy]=alpsXY(47.27,11.40)
  assert.ok(mx>0&&mx<12&&my>0&&my<9)
  assert.ok(ix>mx&&iy<my)
})

test('preview session streams frames, coalesces seeks and sends close signal',async t=>{
  const calls=[]
  const origFetch=globalThis.fetch
  const origCreate=URL.createObjectURL
  const origRevoke=URL.revokeObjectURL
  const revoked=[]
  globalThis.URL.createObjectURL=()=>'blob:frame-'+calls.length
  globalThis.URL.revokeObjectURL=u=>revoked.push(u)
  globalThis.fetch=async(url,opts={})=>{
    calls.push({url,headers:opts.headers})
    if(url==='/api/render')return new Response(JSON.stringify({id:'session-1'}),{status:200})
    const frame=Number(opts.headers['x-frame'])
    if(frame===-1)return new Response(JSON.stringify({closed:true}),{status:200})
    return new Response(new Uint8Array([0xff,0xd8,0xff,0xd9]),{status:200,headers:{'content-type':'image/jpeg'}})
  }
  t.after(()=>{
    globalThis.fetch=origFetch
    globalThis.URL.createObjectURL=origCreate
    globalThis.URL.revokeObjectURL=origRevoke
  })

  const image={hidden:true,src:'',removeAttribute(k){if(k==='src')this.src=''}}
  const shown=[]
  const errors=[]
  const preview=createPreview(image,(size,index)=>shown.push([size,index]),e=>errors.push(e))

  await preview.start(new FormData(),42)
  await new Promise(r=>setTimeout(r,15))
  assert.equal(errors.length,0)
  assert.deepEqual(shown[0],[1080,42])
  assert.equal(image.hidden,false)

  await preview.show(100,360)
  await new Promise(r=>setTimeout(r,15))
  assert.deepEqual(shown.at(-1),[360,100])

  preview.close()
  assert.equal(image.hidden,true)
  assert.equal(calls.at(-1).headers['x-frame'],'-1')
  assert.ok(revoked.length>=1)
})
