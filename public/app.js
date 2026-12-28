import {parseTimeline,buildRoute,trimEnds,selectedTimeline} from './route.js'
import {createHero} from './hero.js'
import {createPreview} from './preview.js'
import {soundtrack} from './record.js'

const $=id=>document.getElementById(id)
const all=selector=>document.querySelectorAll(selector)
const show=id=>{document.querySelector('dialog[open]')?.close();$(id).showModal()}
const offline=location.protocol==='file:'
const alps=new Image()
alps.src='assets/alps.jpg'
const demoData=fetch('demo.json').then(r=>r.json())
const localEngine=['127.0.0.1','localhost'].includes(location.hostname)
  ?post('renderer').then(r=>r.available).catch(()=>false):false
const ready=Promise.all([alps.decode(),demoData,...['Space','Sans','Lora','Mono'].map(f=>document.fonts.load('16px '+f))])
const reduceMotion=matchMedia('(prefers-reduced-motion: reduce)').matches
let hero,flightActive=!reduceMotion,travel=.64
let isDemo
let data,route,playing=false,position=0,lastFrame,source,worker,aborter,downloadURL
let audioContext,audioBuffer,tracks=[],decoding=0
const setIcon=(id,active,name)=>{
  $(id).querySelector('use').setAttribute('href',active?'#pause':'#play')
  $(id).setAttribute('aria-label',(active?'Pause ':'Play ')+name)
}

ready.then(([,demo])=>{
  hero=createHero($('earth'),alps,buildRoute(parseTimeline(demo).points))
  hero(travel)
}).catch(()=>errorBox('Could not load the map. Check the local server and reload.'))
function flight(active){
  flightActive=active
  setIcon('flight',active,'journey')
}
flight(flightActive)
$('flight').onclick=()=>flight(!flightActive)
$('scrub').oninput=()=>{
  flight(false)
  travel=+$('scrub').value/1000
  hero?.(travel)
}
window.onresize=()=>hero?.(travel)
for(const b of all('[data-open]'))b.onclick=()=>show(b.dataset.open)
for(const b of all('.close'))b.onclick=()=>b.closest('dialog').close()
function device(id){
  for(const button of all('#devices button')){
    button.setAttribute('aria-pressed',button.value===id)
    $(button.value).hidden=button.value!==id
  }
}
device(/Android/i.test(navigator.userAgent)?'android':/iPhone|iPad/.test(navigator.userAgent)||navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1?'ios':'desktop')
for(const b of all('#devices button'))b.onclick=()=>device(b.value)

function status(title,message,busy=false){
  $('heading').textContent=title;$('message').textContent=message
  $('cancel').textContent=busy?'Cancel':'Close'
  $('progress').hidden=!busy;$('progress').removeAttribute('value')
  $('share').hidden=$('download').hidden=true
  if(!$('status').open)show('status')
}
function errorBox(message){status('Something went wrong',message)}
function cancel(){
  worker?.terminate();worker=null
  aborter?.abort()
  $('status').close()
}
$('cancel').onclick=cancel
$('status').oncancel=cancel
$('status').onclose=()=>{
  $('movie').pause();$('movie').hidden=true;$('movie').removeAttribute('src');$('movie').load()
  if(downloadURL){URL.revokeObjectURL(downloadURL);downloadURL=null}
  $('share').onclick=null;$('download').removeAttribute('href')
}
function resetAudio(){
  decoding++;audioBuffer=null;tracks=[]
  $('mix').hidden=$('library').hidden=true
  $('search').value='';$('track').replaceChildren();$('audioStatus').textContent=''
  $('sound').textContent='Off'
  audioContext?.close();audioContext=null
}
function home(){
  pause(false);resetAudio();preview.close();previewReady=false
  clearTimeout(titleTimer)
  data=route=project=null
  $('editor').hidden=true;$('landing').hidden=$('strip').hidden=false
  $('title').value='Travels'
  for(const id of ['period','month','stats','rangeHint','detail','empty'])$(id).replaceChildren()
  $('from').value=$('to').value=''
  hero?.(travel)
  window.scrollTo(0,0)
}
$('home').onclick=$('back').onclick=home

for(const b of all('.import'))b.onclick=()=>{b.closest('dialog')?.close();$('file').click()}
$('file').onchange=()=>{
  const file=$('file').files[0];$('file').value=''
  if(file)openFile(file)
}
for(const b of all('.demo'))b.onclick=async()=>{
  try{
    const demo=await demoData
    await loadProject(parseTimeline(demo),true)
  }catch{errorBox('Could not load the demo. Check the local files.')}
}
window.ondragover=e=>{
  e.preventDefault()
  if(!document.querySelector('dialog[open]')&&e.dataTransfer.types.includes('Files'))$('drop').hidden=false
}
window.ondragleave=e=>{if(!e.relatedTarget)$('drop').hidden=true}
window.ondrop=e=>{
  e.preventDefault();$('drop').hidden=true
  if(e.dataTransfer.files.length&&!document.querySelector('dialog[open]'))openFile(e.dataTransfer.files[0])
}
function openFile(file){
  pause()
  if(!/\.json$/i.test(file.name))return errorBox('Choose a .json Timeline file. Unzip any archive first.')
  if(!file.size||file.size>100*1024**2)return errorBox('Use a nonempty JSON file of up to 100 MB. Try a smaller export on a phone.')
  status('Reading your Timeline','Checking dates and locations on this device…',true)
  try{
    worker=new Worker('worker.js',{type:'module'})
    worker.onerror=()=>{worker?.terminate();worker=null;errorBox('The file could not be processed. Try a smaller export or another browser.')}
    worker.onmessage=e=>{
      worker?.terminate();worker=null
      if(e.data.error)return errorBox(e.data.error)
      loadProject(e.data,false).catch(()=>errorBox('Could not open this journey. Try a different file.'))
    }
    worker.postMessage(file)
  }catch{errorBox('This browser cannot read the file locally. Try Chrome or the local server.')}
}

let frameCount=0,fps=30,project,previewReady=false,seekTimer,titleTimer
const preview=createPreview($('preview'),(size,index)=>{
  $('loading').hidden=true
  $('resolution').textContent=size===1080?'1080p · HD':size+'p'
  if(!previewReady){
    previewReady=true
    checkCodec()
  }
},e=>{
  pause(false)
  previewReady=false
  $('loading').hidden=$('retry').hidden=false
  $('empty').textContent=e.message
  $('resolution').textContent=''
  checkCodec()
})
window.addEventListener('pagehide',()=>preview.close())

async function loadProject(input,demo){
  await ready
  document.querySelector('dialog[open]')?.close()
  if(!await localEngine)return errorBox('TimelineFilm is unavailable. Install the Python requirements and start the local server.')
  if(!demo){
    const ok=await new Promise(resolve=>{
      const dialog=$('permission')
      dialog.returnValue=''
      $('proceed').onclick=()=>dialog.close('yes')
      dialog.onclose=()=>resolve(dialog.returnValue==='yes')
      show('permission')
    })
    if(!ok)return
  }
  pause(false);resetAudio();data=input;isDemo=demo
  const india=!demo&&data.points.filter(p=>p.lat>6&&p.lat<38&&p.lon>68&&p.lon<98).length>data.points.length*.9
  $('format').value='wide';$('duration').value=demo?'30':'180'
  $('trim').checked=false
  $('editor').hidden=false;$('strip').hidden=$('landing').hidden=true
  $('source').textContent=demo?'Demo trip':'Your Timeline'
  const months=[...new Set(data.points.map(p=>p.day.slice(0,7)))].sort().reverse()
  const years=[...new Set(months.map(m=>m.slice(0,4)))]
  $('month').replaceChildren(...months.map(m=>new Option(m,m)))
  $('period').replaceChildren(...years.map(y=>new Option(y,y)),new Option('Specific month','month'),new Option('Custom dates','custom'),new Option('All history','all'))
  const days=data.points.reduce(([a,b],p)=>[p.day<a?p.day:a,p.day>b?p.day:b],['9999-12-31',''])
  $('rangeHint').textContent=days.join('  –  ')
  $('from').value=days[0];$('to').value=days[1]
  $('title').value=demo?'Alps':india?'India':'Travels'
  refreshRoute()
  window.scrollTo(0,0)
}

function refreshRoute(){
  pause(false);preview.close();previewReady=false
  clearTimeout(titleTimer)
  const period=$('period').value
  $('custom').hidden=period!=='custom';$('monthBox').hidden=period!=='month'
  project=route=null
  $('loading').hidden=false;$('retry').hidden=true
  $('stats').textContent=$('detail').textContent=$('resolution').textContent=''
  try{
    const from=$('from').value,to=$('to').value
    if(period==='custom'&&(!from||!to||from>to))throw Error('Choose a valid start and end date.')
    let samples=data.points.filter(({day})=>period==='all'||(period==='custom'?day>=from&&day<=to:day.startsWith(period==='month'?$('month').value:period)))
    const observed=samples.filter(p=>!p.estimated)
    if(observed.length>=2)samples=observed
    if($('trim').checked){
      samples=trimEnds(samples)
      if(samples.length<2)throw Error('Too little movement remains after hiding the ends. Extend the dates or turn off trimming.')
    }
    route=buildRoute(samples)
    const opt=settings()
    if(!/^[a-zA-Z0-9][a-zA-Z0-9 ._-]{0,11}$/.test(opt.title))throw Error('Enter a short title with 1–12 Latin letters or digits.')
    const selection=selectedTimeline(samples,$('trim').checked?[]:data.activities,period)
    project={timeline:new Blob([JSON.stringify(selection.timeline)],{type:'application/json'}),
      year:selection.year,lastYear:selection.lastYear,offset:selection.offset,
      format:opt.format==='tall'?'vertical':'wide',seconds:opt.duration,title:opt.title,tiles:isDemo?'no':'yes'}
    fps=opt.format==='tall'?60:30
    frameCount=fps*opt.duration
    $('seek').max=frameCount-1
    position=Math.round((frameCount-1)*.36)
    $('preview').className=opt.format
    $('spec').textContent=(fps===60?'1080 × 1920':'1920 × 1080')+' · '+fps+' fps · MP4'
    $('stats').textContent=(selection.km?'':'≈ ')+(selection.km||route.km).toLocaleString('en-US',{maximumFractionDigits:1})+' km  ·  '+route.days+' recorded day'+(route.days===1?'':'s')+'  ·  '+samples.length.toLocaleString()+' points'
    $('detail').textContent='Opening on a highlight. Play from here or choose From start.'
    $('empty').textContent='Preparing your journey…'
    sync()
    preview.start(formFor('preview'),position)
  }catch(e){
    project=null
    $('spec').textContent=''
    $('empty').textContent=e.message
  }
  checkCodec()
}

function settings(){
  return {duration:Number($('duration').value),format:$('format').value,title:$('title').value.trim(),
    offset:Math.min(Math.max(0,Number($('offset').value)),Math.max(0,(audioBuffer?.duration||0)-.01)),
    fade:$('fade').checked,volume:Number($('volume').value)/100}
}
function formFor(kind,start=0){
  const form=new FormData()
  for(const [key,value] of Object.entries({...project,kind,start}))form.set(key,value)
  return form
}
function sync(){
  $('seek').value=position
  $('elapsed').textContent=(position/fps).toFixed(1)+' / '+frameCount/fps+' s'
}
function pause(sharpen=true){
  clearTimeout(seekTimer)
  source?.stop();source=null;playing=false
  setIcon('playback',false,'preview')
  if(sharpen&&previewReady)preview.show(position,1080)
}
function play(){
  if(!previewReady)return
  clearTimeout(seekTimer)
  if(position>=frameCount-1)position=0
  if(audioBuffer){
    audioContext.resume()
    source=soundtrack(audioContext,audioBuffer,settings(),position/fps,audioContext.destination)
  }
  $('detail').textContent='Pause to inspect a Full HD frame.'
  playing=true;lastFrame=performance.now()
  playStart=lastFrame-position*1000/fps
  setIcon('playback',true,'preview')
}
let playStart
$('retry').onclick=refreshRoute
$('restart').onclick=()=>{pause(false);position=0;sync();play()}
$('playback').onclick=()=>playing?pause():play()
$('seek').oninput=()=>{
  pause(false);position=Number($('seek').value);sync()
  preview.show(position,360)
  seekTimer=setTimeout(()=>preview.show(position,1080),300)
}
for(const id of ['period','month','from','to','trim','duration'])$(id).onchange=refreshRoute
$('format').onchange=()=>{
  if(!isDemo)$('duration').value=$('format').value==='tall'?'90':'180'
  refreshRoute()
}
$('title').oninput=()=>{
  pause(false);previewReady=false;checkCodec()
  clearTimeout(titleTimer);titleTimer=setTimeout(refreshRoute,450)
}
for(const id of ['volume','fade','offset'])$(id).oninput=()=>pause()
document.onvisibilitychange=()=>{if(document.hidden&&playing)pause()}
function animate(now){
  requestAnimationFrame(animate)
  const elapsed=Math.max(0,now-(lastFrame||0))
  if(elapsed<32)return
  lastFrame=now
  if(playing){
    position=Math.min(frameCount-1,Math.floor((now-playStart)*fps/1000))
    sync()
    if(position===frameCount-1)pause()
    else preview.show(position,720)
  }else if(hero&&flightActive&&!$('landing').hidden&&!document.querySelector('dialog[open]')){
    travel=(travel+Math.min(elapsed,100)/40000)%1;hero(travel)
  }
}
requestAnimationFrame(animate)
function checkCodec(){
  $('playback').disabled=$('restart').disabled=$('seek').disabled=!previewReady
  $('export').disabled=$('clip').disabled=!project||!previewReady||!!$('track').value&&!audioBuffer
  $('codec').textContent='Rendered on this computer with TimelineFilm'
}
function trackList(selected){
  const search=$('search').value.toLowerCase()
  $('track').replaceChildren(new Option('No music',''))
  for(const [i,file] of tracks.entries()){
    if(file.name.toLowerCase().includes(search)||selected===String(i))$('track').add(new Option(file.name,String(i)))
  }
  $('track').value=selected
}
$('search').oninput=()=>trackList($('track').value)
$('audioFiles').onchange=()=>{
  const files=Array.from($('audioFiles').files)
  $('audioFiles').value=''
  if(!files.length)return
  if(files.length+tracks.length>30||files.some(f=>!f.size||f.size>30*1024**2))return errorBox('Choose up to 30 tracks, each under 30 MB and not empty.')
  const first=tracks.length
  tracks.push(...files)
  $('library').hidden=false;$('search').value=''
  trackList(String(first))
  chooseTrack()
}
$('track').onchange=chooseTrack
$('remove').onclick=()=>{
  tracks.splice(Number($('track').value),1)
  trackList('');chooseTrack()
  $('library').hidden=!tracks.length
}
async function chooseTrack(){
  const request=++decoding
  pause();audioBuffer=null
  $('offset').value=0;$('mix').hidden=true;$('sound').textContent='Off'
  const id=$('track').value
  checkCodec()
  if(!id){$('audioStatus').textContent='';return}
  $('audioStatus').textContent='Reading audio…'
  try{
    audioContext??=new AudioContext()
    const buffer=await audioContext.decodeAudioData(await tracks[id].arrayBuffer())
    if(request!==decoding)return
    if(buffer.duration>900)throw new Error()
    audioBuffer=buffer
    $('offset').max=Math.floor((buffer.duration-.01)*10)/10
    $('mix').hidden=false;$('sound').textContent='On'
    $('audioStatus').textContent=Math.round(buffer.duration)+' s · Press play to hear your mix.'
  }catch{
    if(request!==decoding)return
    $('track').value=''
    $('audioStatus').textContent='Could not open that track. Try an MP3 or WAV under 15 minutes.'
  }
  checkCodec()
}
async function originalMovie(opt,signal,clip){
  const start=clip?Math.min(position,frameCount-5*fps):0
  const body=formFor(clip?'clip':'film',start)
  if(audioBuffer){
    const ctx=new OfflineAudioContext(2,opt.duration*48000,48000)
    soundtrack(ctx,audioBuffer,opt,0,ctx.destination)
    const mix=await ctx.startRendering()
    const frames=clip?5*48000:mix.length
    const pcm=new Int16Array(frames*2)
    for(let channel=0;channel<2;channel++){
      const samples=mix.getChannelData(channel).subarray(Math.round(start*48000/fps),Math.round(start*48000/fps)+frames)
      for(let i=0;i<samples.length;i++)pcm[i*2+channel]=Math.max(-1,Math.min(1,samples[i]))*32767
    }
    body.set('audio',new Blob([pcm]),'mix.pcm')
  }
  const res=await fetch('/api/render',{method:'POST',headers:{'x-roamframe':'original'},body,signal})
  if(!res.ok)throw new Error((await res.json()).error)
  const reader=res.body.getReader(),chunks=[]
  let line='',video=false
  for(;;){
    const {done,value}=await reader.read()
    if(done)break
    let i=0
    while(!video&&i<value.length){
      const byte=value[i++]
      if(byte!==10){line+=String.fromCharCode(byte);continue}
      if(line==='video')video=true
      if(line==='maps'||line.startsWith('Maps '))$('message').textContent=line==='maps'?'Preparing satellite maps…':line
      if(line==='rendering')$('message').textContent='Rendering frames…'
      if(line.endsWith('%')){
        $('progress').value=parseInt(line)/100
        $('message').textContent='Rendering frames · '+line
      }
      line=''
    }
    if(i<value.length)chunks.push(value.subarray(i))
  }
  if(!video||!chunks.length)throw Error('Rendering failed. Check map coverage and try a shorter date range.')
  return new Blob(chunks,{type:'video/mp4'})
}
$('clip').onclick=()=>exportFilm(true)
$('export').onclick=()=>exportFilm(false)
async function exportFilm(clip){
  if(!project||aborter)return
  pause(false)
  const job=aborter=new AbortController()
  try{
    status(clip?'Preparing your five-second preview':'Rendering your film','Preparing the selected frames…',true)
    const blob=await originalMovie(settings(),job.signal,clip)
    if(job.signal.aborted)return
    const name=clip?'Roamframe-preview.mp4':'Roamframe.mp4'
    status(clip?'Full HD preview':'Your film is ready',clip?'Five seconds at export quality, including your audio mix.':'Check the video for sensitive places before sharing.')
    downloadURL=URL.createObjectURL(blob)
    $('movie').src=downloadURL;$('movie').hidden=false
    $('download').href=downloadURL;$('download').download=name;$('download').hidden=false
    const files=[new File([blob],name,{type:blob.type})]
    if(navigator.canShare?.({files})){
      $('share').hidden=false
      $('share').onclick=()=>navigator.share({files}).catch(error=>{
        if(error.name!=='AbortError')$('message').textContent='Sharing failed. Download the film and share it from your device.'
      })
    }
  }catch(error){
    if(error.name!=='AbortError')errorBox(error.message||'Try a shorter date range.')
  }finally{aborter=null}
}

async function post(action,body={}){
  const response=await fetch('/api/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
  const result=await response.json()
  if(!response.ok)throw new Error(result.error)
  return result
}
function checkLink(){
  if(!/^#remove=[a-f0-9]{64}$/.test(location.hash))return
  $('confirm').hidden=false
  $('removalStatus').textContent='Remove this address from the local list.'
  show('removal')
}
if(!offline){
  post('visit').then(({visits})=>{
    $('visits').lastElementChild.textContent=visits.toLocaleString()+(visits===1?' visit':' visits')
    $('visits').hidden=$('signup').hidden=false
  }).catch(()=>{})
  $('subscribe').onsubmit=async e=>{
    e.preventDefault()
    const button=e.currentTarget.querySelector('button')
    button.disabled=true
    try{
      const {token}=await post('subscribe',{email:$('email').value,consent:$('consent').checked,website:$('website').value})
      $('subStatus').textContent=token?'Saved locally. Keep the removal link below.':'If already subscribed, use your original removal link.'
      if(token){
        $('unsub').hidden=false
        $('unsub').href='#remove='+token
      }
      $('subscribe').reset()
    }catch(error){$('subStatus').textContent=error.message}
    finally{button.disabled=false}
  }
  window.addEventListener('hashchange',checkLink)
  checkLink()
  $('removal').onclose=()=>history.replaceState(null,'',location.pathname)
  $('confirm').onclick=async()=>{
    try{
      await post('unsubscribe',{token:location.hash.slice(8)})
      $('confirm').hidden=$('unsub').hidden=true
      $('removalStatus').textContent='Unsubscribed. This link can now be discarded.'
      $('subStatus').textContent=''
    }catch(error){$('removalStatus').textContent=error.message}
  }
}
