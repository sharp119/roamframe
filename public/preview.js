// One local TimelineFilm process owns the motion plan. Only one frame is in flight.
// Seeking replaces queued frames, so late responses cannot overwrite a paused frame.
export function createPreview(image,ready,failed){
  let session,opening,inflight,queued,busy=false,url
  function request(id,index,size,keepalive=false,signal){
    return fetch('/api/frame',{method:'POST',keepalive,signal,headers:{
      'x-roamframe':'original','x-preview':id,'x-frame':String(index),'x-size':String(size)
    }})
  }
  function close(){
    opening?.abort();opening=null
    inflight?.abort();inflight=null
    if(session)request(session,-1,360,true).catch(()=>{})
    session=queued=null
    if(url){URL.revokeObjectURL(url);url=null}
    image.removeAttribute('src')
    image.hidden=true
  }
  async function start(body,index){
    close()
    const controller=opening=new AbortController()
    try{
      const res=await fetch('/api/render',{method:'POST',headers:{'x-roamframe':'original'},body,signal:controller.signal})
      const info=await res.json()
      if(!res.ok)throw Error(info.error)
      if(controller.signal.aborted)return
      session=info.id
      show(index,1080)
    }catch(e){if(!controller.signal.aborted)failed(e)}
  }
  async function show(index,size){
    if(!session)return
    queued={index,size}
    if(busy)return
    busy=true
    try{
      while(queued&&session){
        const id=session,frame=queued
        queued=null
        const controller=inflight=new AbortController()
        try{
          const r=await request(id,frame.index,frame.size,false,controller.signal)
          if(r.status===409)continue
          if(!r.ok)throw Error((await r.json()).error)
          const blob=await r.blob()
          if(id!==session||controller.signal.aborted||queued&&queued.size===1080)continue
          const previous=url
          image.src=url=URL.createObjectURL(blob)
          image.hidden=false
          if(previous)URL.revokeObjectURL(previous)
          ready(frame.size,frame.index)
        }catch(e){
          if(controller.signal.aborted)continue
          if(id===session){close();failed(e)}
        }finally{
          if(inflight===controller)inflight=null
        }
      }
    }finally{busy=false}
  }
  return {start,show,close}
}
