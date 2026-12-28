import {parseTimeline,buildRoute,trimEnds} from './route.js'
import {createHero} from './hero.js'
import {createFilm,distanceText} from './film.js'
import {recordingType,soundtrack,record} from './record.js'

const $=id=>document.getElementById(id)
const all=selector=>document.querySelectorAll(selector)
const show=id=>{document.querySelector('dialog[open]')?.close();$(id).showModal()}
const offline=location.protocol==='file:'
const standalone=!!document.getElementById('sample')
const earth=new Image()
earth.src='assets/earth.jpg'
const alps=new Image()
alps.src='assets/alps.jpg'
const demoData=standalone?Promise.resolve(JSON.parse($('sample').textContent)):fetch('demo.json').then(r=>r.json())
const localEngine=!standalone&&['127.0.0.1','localhost'].includes(location.hostname)
  ?post('renderer').then(r=>r.available).catch(()=>false):false
const ready=Promise.all([earth.decode(),alps.decode(),demoData,...['Space','Sans','Lora','Mono'].map(f=>document.fonts.load('16px '+f))])
const reduceMotion=matchMedia('(prefers-reduced-motion: reduce)').matches
let hero,flightActive=!reduceMotion,travel=.64
let originalFile,isDemo,installed=false
let data,route,render,playing=false,position=0,lastFrame,source,worker,aborter,downloadURL
let audioContext,audioBuffer,tracks=[],decoding=0
const setIcon=(id,active,name)=>{
  $(id).querySelector('use').setAttribute('href',active?'#pause':'#play')
  $(id).setAttribute('aria-label',(active?'Pause ':'Play ')+name)
}

ready.then(([, ,demo])=>{
  hero=createHero($('earth'),alps,buildRoute(parseTimeline(demo).points))
  hero(travel)
}).catch(()=>errorBox('Could not load the map. Reopen the standalone file or start the local server.'))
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
  pause();resetAudio()
  data=route=render=originalFile=null
  $('preview').width=720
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
    await loadProject(parseTimeline(demo),true,new File([JSON.stringify(demo)],'demo.json'))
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
    const url=standalone?URL.createObjectURL(new Blob([$('parser').textContent],{type:'text/javascript'})):'worker.js'
    worker=standalone?new Worker(url):new Worker(url,{type:'module'})
    if(standalone)$('status').addEventListener('close',()=>URL.revokeObjectURL(url),{once:true})
    worker.onerror=()=>{worker?.terminate();worker=null;errorBox('The file could not be processed. Try a smaller export or another browser.')}
    worker.onmessage=e=>{
      worker?.terminate();worker=null
      if(e.data.error)return errorBox(e.data.error)
      loadProject(e.data,false,file).catch(()=>errorBox('Could not open this journey. Try a different file.'))
    }
    worker.postMessage(file)
  }catch{errorBox('This browser cannot read the file locally. Try Chrome or the local server.')}
}

async function loadProject(project,demo,file){
  await ready
  document.querySelector('dialog[open]')?.close()
  pause();resetAudio();data=project
  installed=await localEngine
  originalFile=file;isDemo=demo
  const india=!demo&&data.points.filter(p=>p.lat>6&&p.lat<38&&p.lon>68&&p.lon<98).length>data.points.length*.9
  $('atlas').value=demo?'alps':india?'india':'world'
  $('zone').value=demo?60:india?330:-new Date().getTimezoneOffset()
  $('engine').value=installed?'original':'browser'
  $('maps').value=demo?'cached':'satellite'
  $('format').value='wide';$('duration').value=demo?'30':'180'
  $('quality').value='1080'
  if(demo)$('trim').checked=false
  $('editor').hidden=false;$('strip').hidden=$('landing').hidden=true
  $('source').textContent=demo?'Demo trip':'Your Timeline'
  const months=[...new Set(data.points.map(p=>p.day.slice(0,7)))].sort().reverse()
  const years=[...new Set(months.map(m=>m.slice(0,4)))]
  $('month').replaceChildren(...months.map(m=>new Option(m,m)))
  $('period').replaceChildren(...years.map(y=>new Option(y,y)),new Option('Specific month','month'),new Option('Custom dates','custom'),new Option('All history','all'))
  const hasYear=years.includes('2026')
  if(!hasYear)$('period').prepend(new Option('Choose dates…',''))
  $('period').value=hasYear?'2026':''
  const days=data.points.reduce(([a,b],p)=>[p.day<a?p.day:a,p.day>b?p.day:b],['9999-12-31',''])
  $('rangeHint').textContent=days.join('  –  ')+(hasYear?'':'. No 2026 data. Try '+years[0]+'.')
  $('from').value=days[0];$('to').value=days[1]
  $('title').value=demo?'Alps':india?'India':'Travels'
  refreshRoute()
  window.scrollTo(0,0)
  if(render&&!reduceMotion)play()
}

function original(){
  return !$('engineBox').hidden && $('engine').value==='original'
}
function refreshRoute(){
  pause()
  const period=$('period').value
  $('custom').hidden=period!=='custom';$('monthBox').hidden=period!=='month'
  render=route=null;position=0;$('engineBox').hidden=true
  try{
    if(!period)throw new Error('Choose an available year or date range to preview.')
    const from=$('from').value,to=$('to').value
    if(period==='custom'&&(!from||!to||from>to))throw new Error('Choose a valid start and end date.')
    let samples=data.points.filter(({day})=>period==='all'||(period==='custom'?day>=from&&day<=to:day.startsWith(period==='month'?$('month').value:period)))
    if($('trim').checked&&samples.length){
      samples=trimEnds(samples)
      if(samples.length<2)throw new Error('Too little movement remains after hiding the ends. Extend the dates or turn off trimming.')
    }
    route=buildRoute(samples)
    let east=-180,west=180
    for(const p of samples){east=Math.max(east,p.lon);west=Math.min(west,p.lon)}
    $('engineBox').hidden=!installed||!data.pathYears.includes(period)||$('trim').checked||
      $('format').value==='square'||east-west>180||samples.some(p=>Math.abs(p.lat)>85.05)
    if(original()){
      const start=Date.UTC(+period,0,1)-Number($('zone').value)*60000
      const end=Date.UTC(+period+1,0,1)-Number($('zone').value)*60000
      let km=0
      for(const [a,b,d] of data.activities)km+=d*Math.max(0,Math.min(end,b)-Math.max(start,a))/(b-a)
      if(km>0){
        for(const p of route.points)p.km*=km/route.km
        route.km=km
      }
    }
    $('empty').hidden=true;$('preview').hidden=false
  }catch(error){
    $('preview').hidden=true;$('empty').hidden=false
    $('empty').textContent=error.message
    $('stats').textContent=$('detail').textContent=''
  }
  $('playback').disabled=$('seek').disabled=!route
  refreshPreview()
}
function settings(){
  const opt={}
  for(const id of ['format','theme','title','unit','color'])opt[id]=$(id).value
  for(const id of ['labels','date','distance','glow','fade'])opt[id]=$(id).checked
  for(const id of ['duration','quality','offset','volume'])opt[id]=Number($(id).value)
  opt.volume/=100
  opt.offset=Math.min(Math.max(0,opt.offset),Math.max(0,(audioBuffer?.duration||0)-.01))
  if(isDemo)opt.alps=alps
  if(original())Object.assign(opt,{quality:1080,theme:$('maps').value==='grid'?'grid':'atlas',unit:'km',
    color:'months',labels:true,date:true,distance:true,glow:true})
  return opt
}
function size(canvas,format,side){
  const long=Math.round(side*16/9)
  canvas.width=format==='wide'?long:side;canvas.height=format==='tall'?long:side
}
function refreshPreview(){
  pause()
  $('originalPanel').hidden=!original()
  $('stylePanel').hidden=$('quality').closest('label').hidden=original()
  $('title').maxLength=original()?12:48
  if(route){
    const opt=settings()
    size($('preview'),opt.format,1080)
    $('preview').className=opt.format
    render=createFilm($('preview'),earth,route,opt)
    $('stats').textContent='≈ '+distanceText(route.km,opt.unit)+'  ·  '+route.days+' recorded day'+(route.days===1?'':'s')+'  ·  '+route.points.length.toLocaleString()+' points'
    $('detail').textContent=original()?(isDemo?'Preview only. The finished film uses the original camera and distance calculation.':'This is an offline route preview. Export uses the original camera, labels and selected map.'):(route.points.some(p=>p.gap)?'Dashed lines are estimated connections, included in distance. ':'Distance estimated from GPS. ')+
      (data.skipped||data.removed?'File cleanup skipped '+data.skipped+' invalid or duplicate points and '+data.removed+' spikes.':'')
  }
  sync();checkCodec()
}
function sync(){
  render?.(position)
  $('seek').value=position*1000
  const duration=+$('duration').value
  $('elapsed').textContent=Math.floor(position*duration)+' / '+duration+' s'
}
function pause(){
  source?.stop();source=null;playing=false
  setIcon('playback',false,'preview')
}
function play(){
  if(!render)return
  if(position>=1)position=0
  if(audioBuffer){
    audioContext.resume()
    source=soundtrack(audioContext,audioBuffer,settings(),position*Number($('duration').value),audioContext.destination)
  }
  playing=true;lastFrame=performance.now()
  setIcon('playback',true,'preview')
}
$('playback').onclick=()=>playing?pause():play()
$('seek').oninput=()=>{pause();position=+$('seek').value/1000;sync()}
for(const id of ['period','month','from','to','trim'])$(id).onchange=refreshRoute
$('format').onchange=()=>{
  if(!isDemo)$('duration').value=$('format').value==='tall'?'90':'180'
  refreshRoute()
}
$('engine').onchange=$('zone').onchange=refreshRoute
for(const id of ['maps','duration','unit','labels','date','distance','glow','theme','color','title'])$(id).oninput=refreshPreview
for(const id of ['volume','fade','offset'])$(id).oninput=pause
document.onvisibilitychange=()=>{
  if(!document.hidden)return
  pause()
  if(!original())aborter?.abort(new Error('Recording paused when you left the tab. Keep it visible and try again.'))
}
function animate(now){
  requestAnimationFrame(animate)
  const elapsed=Math.max(0,now-(lastFrame||0))
  if(elapsed<(playing&&$('format').value==='tall'?15:31))return
  lastFrame=now
  if(playing){
    position=Math.min(1,position+elapsed/(1000*Number($('duration').value)))
    sync()
    if(position===1)pause()
  }else if(hero&&flightActive&&!$('landing').hidden&&!document.querySelector('dialog[open]')){
    travel=(travel+Math.min(elapsed,100)/40000)%1;hero(travel)
  }
}
requestAnimationFrame(animate)

function checkCodec(){
  if(original()){
    const tall=$('format').value==='tall',fps=tall?60:30
    $('spec').textContent=(tall?'1080 × 1920':'1920 × 1080')+' · '+fps+' fps · '+(fps*Number($('duration').value)).toLocaleString()+' frames'
    const valid=/^[a-zA-Z0-9][a-zA-Z0-9 ._-]{0,11}$/.test($('title').value.trim())
    $('codec').textContent=!valid?'Use a short title with 1–12 Latin letters or digits.':'MP4 · Original TimelineFilm renderer'
    $('export').disabled=!render||!valid||!!$('track').value&&!audioBuffer
    return
  }
  const type=recordingType(!!audioBuffer)
  $('export').disabled=!render||!type||!!$('track').value&&!audioBuffer
  $('codec').textContent=type?(type.startsWith('video/mp4')?'MP4':'WebM · MP4 unavailable in this browser')+' · Real-time recording on this device':'Recording unavailable. Try a current Chrome or Safari browser.'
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
async function originalMovie(opt,signal){
  const body=new FormData()
  const map=$('maps').value
  for(const [k,v] of Object.entries({timeline:originalFile,year:$('period').value,atlas:$('atlas').value,
    format:opt.format==='tall'?'vertical':'wide',title:opt.title.trim(),map,seconds:opt.duration,
    offset:$('zone').value,tiles:map==='satellite'?'yes':'no'}))body.set(k,v)
  if(audioBuffer){
    const ctx=new OfflineAudioContext(2,opt.duration*48000,48000)
    soundtrack(ctx,audioBuffer,opt,0,ctx.destination)
    const mix=await ctx.startRendering()
    const pcm=new Int16Array(mix.length*2)
    for(let channel=0;channel<2;channel++){
      const samples=mix.getChannelData(channel)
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
  if(!video||!chunks.length)throw new Error(map==='cached'
    ?'Could not render from the local cache. Try Satellite for missing tiles or use Offline grid.'
    :'Could not render this year. Check the recorded locations or try the offline grid.')
  return new Blob(chunks,{type:'video/mp4'})
}
$('export').onclick=()=>{
  if(!render||aborter)return
  pause()
  if(!original())return exportFilm()
  if(!$('zone').checkValidity()||!$('zone').value)return errorBox('Choose a UTC offset between −840 and 840 minutes.')
  $('tilesNotice').hidden=$('maps').value!=='satellite'
  show('permission')
}
$('proceed').onclick=()=>{$('permission').close();exportFilm()}
async function exportFilm(){
  const job=aborter=new AbortController()
  const opt=settings()
  try{
    let blob
    if(original()){
      status('Rendering your film','Planning the journey on this computer…',true)
      blob=await originalMovie(opt,job.signal)
    }else{
      status('Recording your film','Keep this tab visible for '+opt.duration+' seconds.',true)
      const canvas=document.createElement('canvas')
      size(canvas,opt.format,opt.quality)
      const draw=createFilm(canvas,earth,route,opt)
      blob=await record(canvas,draw,opt,audioContext,audioBuffer,job.signal,value=>{$('progress').value=value})
    }
    if(job.signal.aborted)return
    const name='Roamframe.'+(blob.type==='video/mp4'?'mp4':'webm')
    status('Your film is ready','Save a copy before closing. Check the video for sensitive places before sharing.')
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
    if(error.name!=='AbortError')errorBox(error.message||'Try a shorter film at 720p.')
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
