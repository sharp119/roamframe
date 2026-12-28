// Loopback only. Render one film at a time, in a temporary private directory.
// No user-controlled paths, command strings or URLs are passed to the renderer.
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
    const title=form.get('title'),mode=form.get('map'),seconds=form.get('seconds')
    const offset=form.get('offset'),audio=form.get('audio'),atlas=form.get('atlas')
    if(!(file instanceof File)||file.size>100*1024**2||!['vertical','wide'].includes(format)||
      !/^\d{4}$/.test(year)||!['grid','satellite','cached'].includes(mode)||!['india','alps','world'].includes(atlas)||
      !/^[a-zA-Z0-9 ][a-zA-Z0-9 ._-]{0,11}$/.test(title||'')||
      !['5','15','30','60','90','180'].includes(seconds)||!/^[-]?\d{1,3}$/.test(offset)||
      Math.abs(+offset)>840||mode==='satellite'&&form.get('tiles')!=='yes')
      return reply(400,'Check the year, title and map permission.')
    folder=await mkdtemp(join(dir,'film-'))
    const input=join(folder,'input.json')
    await writeFile(input,new Uint8Array(await file.arrayBuffer()),{mode:0o600})
    const args=['-u',join(engine,'timeline.py'),input,'--year',year,'--format',format,
      '--title',title,'--offset',offset,'--seconds',seconds,'--size','1080','--map',mode,
      '--cache',join(dir,'map-cache'),'--places',join(engine,atlas==='india'?'places.csv':atlas+'.csv'),
      '--out',folder]
    if(audio instanceof File){
      // Raw signed PCM only. The browser decodes uploaded music, never FFmpeg.
      if(audio.size!==48000*4*Number(seconds))return reply(400,'Audio length does not match.')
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
