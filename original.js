// Loopback only. Render one film at a time, in a temporary private directory.
// No user-controlled paths, command strings or URLs are passed to the renderer.
import {randomUUID} from 'node:crypto'
import {spawn} from 'node:child_process'
import {createReadStream,existsSync} from 'node:fs'
import {mkdtemp,rm,writeFile,readdir} from 'node:fs/promises'
import {join} from 'node:path'
import {pipeline} from 'node:stream/promises'
import {createInterface} from 'node:readline'

const engine=join(import.meta.dirname,'TimelineFilm')
const python=join(import.meta.dirname,'.local/venv',process.platform==='win32'?'Scripts/python.exe':'bin/python')
export const installed=()=>existsSync(python)&&existsSync(join(engine,'timeline.py'))
let busy=false
let preview
export const closePreview=()=>preview?.stop()

// Single-user loopback editor. A new project replaces the previous in-memory plan.
function openPreview(args,folder){
  preview?.stop()
  const process=spawn(python,[...args,'--preview'],{cwd:engine,stdio:['pipe','pipe','ignore']})
  let pending,timer,queue=Promise.resolve()
  const current=preview={id:randomUUID(),stop,frame}
  function expire(){
    clearTimeout(timer)
    timer=setTimeout(stop,15*60*1000)
    timer.unref()
  }
  function stop(){
    if(preview===current)preview=null
    clearTimeout(timer)
    pending?.(null)
    pending=null
    if(process.exitCode===null)process.kill()
  }
  function requestFrame(index,size){
    if(preview!==current||process.exitCode!==null)return Promise.resolve(null)
    expire()
    return new Promise(resolve=>{
      pending=resolve
      process.stdin.write(index+' '+size+'\n',err=>{if(err){pending=null;resolve(null)}})
    })
  }
  function frame(index,size){
    const next=queue.then(()=>requestFrame(index,size))
    queue=next.catch(()=>{})
    return next
  }
  process.once('error',stop)
  process.stdin.on('error',stop)
  process.once('close',()=>{
    stop()
    rm(folder,{recursive:true,force:true}).catch(()=>{})
  })
  createInterface({input:process.stdout}).on('line',line=>{
    if(line.startsWith('frame ')||line==='unavailable'){
      pending?.(line==='unavailable'?null:Buffer.from(line.slice(6),'base64'))
      pending=null
    }
  })
  expire()
  return current.id
}

export async function previewFrame(req,res,reply){
  const session=preview
  if(!session||req.headers['x-preview']!==session.id)return reply(410,'Preview expired. Refresh the preview to restart.')
  const index=Number(req.headers['x-frame']),size=Number(req.headers['x-size'])
  if(index===-1){session.stop();return reply(200,{closed:true})}
  if(!Number.isInteger(index)||index<0||index>10800||![360,720,1080].includes(size))return reply(400,'Invalid frame.')
  const jpg=await session.frame(index,size)
  if(res.destroyed)return
  if(!jpg)return reply(503,'Map or frame unavailable. Check your connection and retry.')
  res.writeHead(200,{'Content-Type':'image/jpeg','Cache-Control':'no-store','Content-Length':jpg.length})
  res.end(jpg)
}

export async function renderOriginal(req,res,dir,reply){
  if(!installed())return reply(503,'Install the local renderer using the README first.')
  if(busy)return reply(409,'A film is already rendering. Please wait for it to finish.')
  const type=req.headers['content-type']
  if(!type?.startsWith('multipart/form-data;')||!req.headers['content-length']||+req.headers['content-length']>142*1024**2)
    return reply(413,'Choose a smaller file.')
  busy=true
  let folder,child
  const fail=()=>{if(!res.destroyed)res.end('error\n')}
  try{
    const form=await new Response(req,{headers:{'content-type':type}}).formData()
    const file=form.get('timeline'),format=form.get('format'),year=form.get('year')
    const title=form.get('title'),seconds=form.get('seconds'),lastYear=form.get('lastYear')
    const kind=form.get('kind'),clip=Number(form.get('start'))
    const mode=form.get('tiles')==='yes'?'satellite':'cached'
    const offset=form.get('offset'),audio=form.get('audio')
    if(!(file instanceof File)||file.size>100*1024**2||!['vertical','wide'].includes(format)||
      !/^\d{4}$/.test(year)||!/^\d{4}$/.test(lastYear)||+year<1900||+lastYear>9998||+lastYear<+year||
      !['preview','film','clip'].includes(kind)||!Number.isInteger(clip)||clip<0||clip>10800||
      !/^[a-zA-Z0-9 ][a-zA-Z0-9 ._-]{0,11}$/.test(title||'')||
      !['5','15','30','60','90','180'].includes(seconds)||!/^[-]?\d{1,3}$/.test(offset)||
      Math.abs(+offset)>840)
      return reply(400,'Check the year, title and map permission.')
    folder=await mkdtemp(join(dir,'film-'))
    const input=join(folder,'input.json')
    await writeFile(input,new Uint8Array(await file.arrayBuffer()),{mode:0o600})
    const args=['-u',join(engine,'timeline.py'),input,'--year',year,'--format',format,
      '--title',title,'--offset',offset,'--seconds',seconds,'--size','1080','--map',mode,
      '--cache',join(dir,'map-cache'),'--last-year',lastYear,'--auto-places','--out',folder]
    if(kind==='preview'){
      if(res.destroyed)return
      const id=openPreview(args,folder)
      folder=null // The worker now owns cleanup.
      return reply(200,{id})
    }
    if(kind==='clip')args.push('--clip-frame',String(clip))
    if(audio instanceof File){
      // Raw signed PCM only. The browser decodes uploaded music, never FFmpeg.
      if(audio.size!==48000*4*(kind==='clip'?5:Number(seconds)))return reply(400,'Audio length does not match.')
      const raw=join(folder,'mix.pcm')
      await writeFile(raw,new Uint8Array(await audio.arrayBuffer()),{mode:0o600})
      args.push('--pcm',raw)
    }
    if(res.destroyed)return
    res.writeHead(200,{'Content-Type':'application/octet-stream','Cache-Control':'no-store'})
    res.write('planning\n')
    child=spawn(python,args,{cwd:engine,stdio:['ignore','pipe','ignore']})
    res.once('close',()=>{if(child.exitCode===null)child.kill()})
    const done=new Promise((resolve,reject)=>{
      child.once('error',reject)
      child.once('close',resolve)
    })
    // Forward only fixed progress messages, never coordinates or local paths.
    createInterface({input:child.stdout}).on('line',line=>{
      if(res.destroyed)return
      if(/^(Maps \d+\/\d+|\d+%)$/.test(line))res.write(line+'\n')
      if(line.startsWith('Satellite tiles:'))res.write('maps\n')
      if(line.startsWith('Rendering '))res.write('rendering\n')
    })
    if(await done!==0||res.destroyed)return fail()
    const name=(await readdir(folder)).find(n=>n.endsWith('.mp4'))
    if(!name)return fail()
    res.write('video\n')
    await pipeline(createReadStream(join(folder,name)),res)
  }catch{
    if(!res.headersSent&&!res.destroyed)reply(400,'The local render request could not be read.')
    else fail()
  }finally{
    if(folder)await rm(folder,{recursive:true,force:true}).catch(()=>{})
    busy=false
  }
}
