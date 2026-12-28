// Native browser encoders keep recordings on the device. Don't label WebM as MP4.
export function recordingType(audio){
  if(!globalThis.MediaRecorder || !HTMLCanvasElement.prototype.captureStream)return ''
  const mp4='video/mp4;codecs=avc1.42E028'+(audio?',mp4a.40.2':'')
  return [mp4,'video/mp4', 'video/webm;codecs=vp9'+(audio?',opus':''),'video/webm']
    .find(type=>MediaRecorder.isTypeSupported(type)) || ''
}

export function soundtrack(context,buffer,options,start,destination){
  if(!buffer)return
  const source=context.createBufferSource()
  source.buffer=buffer
  source.loop=true
  const volume=context.createGain()
  const now=context.currentTime
  const remaining=options.duration-start
  const fade=options.fade?Math.min(.8,options.duration*.1):0
  const level=options.volume
  volume.gain.setValueAtTime(fade?level*Math.min(1,start/fade,remaining/fade):level,now)
  if(fade){
    if(start<fade)volume.gain.linearRampToValueAtTime(level,now+fade-start)
    if(remaining>fade)volume.gain.setValueAtTime(level,now+remaining-fade)
    volume.gain.linearRampToValueAtTime(0,now+remaining)
  }
  source.connect(volume).connect(destination)
  source.start(now,(options.offset+start)%buffer.duration,remaining)
  return source
}

export async function record(canvas,draw,options,context,buffer,signal,progress){
  const mimeType=recordingType(!!buffer)
  if(!mimeType)throw new Error('Recording is unavailable here. Use a recent version of Chrome or Safari.')
  if(buffer)await context.resume()
  if(signal.aborted)throw signal.reason
  draw(0)
  const stream=canvas.captureStream(options.format==='tall'?60:30)
  let source,frame
  try{
    const audio=buffer && context.createMediaStreamDestination()
    if(audio)stream.addTrack(audio.stream.getAudioTracks()[0])
    const recorder=new MediaRecorder(stream,{mimeType,videoBitsPerSecond:options.quality===1080?14e6:6e6})
    const chunks=[]
    await new Promise((resolve,reject)=>{
      let complete=false
      recorder.ondataavailable=e=>{if(e.data.size)chunks.push(e.data)}
      recorder.onstop=()=>complete?resolve():reject(new Error('Recording stopped early. Try a shorter film or 720p.'))
      recorder.onerror=()=>reject(new Error('The browser encoder failed. Try 720p or a different browser.'))
      signal.addEventListener('abort',()=>{
        reject(signal.reason)
        if(recorder.state!=='inactive')recorder.stop()
      },{once:true})
      recorder.start(1000)
      source=soundtrack(context,buffer,options,0,audio)
      const start=performance.now()
      function tick(now){
        try{
          const t=Math.min(1,Math.max(0,(now-start)/(options.duration*1000)))
          draw(t);progress(t)
          if(t<1)frame=requestAnimationFrame(tick)
          else{complete=true;recorder.stop()}
        }catch(error){reject(error)}
      }
      frame=requestAnimationFrame(tick)
    })
    const blob=new Blob(chunks,{type:mimeType.split(';')[0]})
    if(!blob.size)throw new Error('No video was recorded. Try another browser.')
    return blob
  }finally{
    cancelAnimationFrame(frame)
    source?.stop()
    stream.getTracks().forEach(track=>track.stop())
  }
}
