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

