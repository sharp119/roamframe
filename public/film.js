import {colors,createOverlay} from './overlay.js'
import {alpsXY} from './hero.js'
import {cities} from './cities.js'

const clamp = t => Math.min(1,Math.max(0,t))
const smooth = t => clamp(t)**2*(3-2*clamp(t))
const mix = (a,b,t) => a+(b-a)*t
const counter=new Intl.NumberFormat(undefined,{maximumFractionDigits:1})
export function distanceText(km,unit){
  return counter.format(km*(unit==='mi'?.621371:1))+' '+unit
}

// A continuous longitude axis keeps a Pacific crossing on the short side.
// Use a local latitude correction so a neighbourhood doesn't stretch east-west.
export function plan(route,aspect,duration=30){
  const {points}=route
  let low=90,high=-90
  for(const p of points){low=Math.min(low,p.lat);high=Math.max(high,p.lat)}
  const scale=Math.max(.12, Math.cos((low+high)*Math.PI/360))
  const path=[]
  let xmin=Infinity,xmax=-Infinity,ymin=Infinity,ymax=-Infinity
  let tick=0, lon=points[0].lon
  function append(x,y,km,day,gap){
    path.push({x,y,km,day,gap,tick})
    xmin=Math.min(xmin,x);xmax=Math.max(xmax,x)
    ymin=Math.min(ymin,y);ymax=Math.max(ymax,y)
  }
  append(lon*scale,-points[0].lat,0,points[0].day,false)
  for(let i=1;i<points.length;i++){
    const p=points[i],a=points[i-1]
    const d=p.km-a.km
    const dx=((p.lon-lon)%360+540)%360-180
    // Bound extra curve vertices even when a file is mostly sparse trips.
    const steps=p.gap && d>400 && path.length-i<40000 ? 20:1
    const arc=steps===1?0:Math.max(0,Math.min(89-Math.max(a.lat,p.lat),d/820))
    const speed=p.flight?195:d>22?98:49
    const weight=d*Math.max(.08,Math.min(1,d/.135))/speed+.000001
    for(let j=1;j<=steps;j++){
      const f=j/steps
      tick+=weight/steps
      append((lon+f*dx)*scale,-mix(a.lat,p.lat,f)-arc*4*f*(1-f),mix(a.km,p.km,f),f<.5?a.day:p.day,p.gap)
    }
    lon+=dx
  }
  // Match the Python time budget. Reserve screen time for quieter recorded days.
  const tail=Math.min(.18,(aspect<1?6:8)/duration)
  const lead=Math.min(.025,.35/duration)
  const active=1-tail-lead
  const counts=new Map()
  for(let i=0;i<path.length-1;i++){
    const day=path[i].day
    counts.set(day,(counts.get(day)||0)+1)
  }
  const reserve=Math.min(1.1/(duration*(aspect<1?60:30)),active*.4/counts.size)
  const scaleTime=(active-reserve*counts.size)/tick
  let daily=0
  for(let i=1;i<path.length;i++){
    daily+=reserve/counts.get(path[i-1].day)
    path[i].tick=path[i].tick*scaleTime+daily
  }
  tick=path.at(-1).tick
  const center={x:(xmax+xmin)/2,y:(ymax+ymin)/2}
  const whole=Math.max(.01,(xmax-xmin)/.79,(ymax-ymin)*aspect/.56)
  function position(f){
    const time=clamp(f)*tick
    let lo=0,hi=path.length-1
    while(hi-lo>1){
      const m=(lo+hi)>>1
      if(path[m].tick>time) hi=m
      else lo=m
    }
    const p=path[lo],q=path[hi],v=clamp((time-p.tick)/(q.tick-p.tick))
    return {x:mix(p.x,q.x,v),y:mix(p.y,q.y,v),km:mix(p.km,q.km,v),day:v<.5?p.day:q.day,index:hi,gap:q.gap}
  }
  function frame(t){
    const f=clamp((t-lead)/active)
    const tip=position(f)
    const end=smooth((t-1+tail)/(tail*.68))
    let x=0,y=0,total=0
    const samples=[]
    for(let j=-14;j<=14;j++){
      const sample=position(f+j*Math.min(.006,.12/duration))
      const weight=Math.exp(-j*j/75)
      samples.push(sample)
      total+=weight;x+=sample.x*weight;y+=sample.y*weight
    }
    x/=total;y/=total
    let span=0
    for(const p of samples)span+=Math.hypot(p.x-x,(p.y-y)*aspect)
    const width=Math.min(.87*whole, Math.max(Math.min(whole*.45,.42),span*5/samples.length))
    const view=width*(whole/width)**end
    x=mix(x,center.x,end*view/whole);y=mix(y,center.y,end*view/whole)
    return {tip,x,y,end,view:Math.max(view,Math.abs(x-tip.x)/.41,Math.abs(y-tip.y)*aspect/.29)}
  }
  return {path,frame,scale}
}

export function createFilm(canvas,earth,route,options){
  const c=canvas.getContext('2d',{alpha:false})
  const {width:w,height:h}=canvas
  const {frame,path,scale}=plan(route,w/h,options.duration)
  const unit=Math.min(w,h)/720
  const world=360*scale
  const dark=options.theme==='night'
  const palette=p=>options.color==='months'?colors[Number(p.day.slice(5,7))-1]:options.color
  const overlay=createOverlay(c,route,options)
  for(const p of path)p.color=palette(p)
  const citiesInView=cities.map(([name,lat,lon])=>({name,x:lon*scale,y:-lat}))
  const margin=unit*46

  const vignette=c.createLinearGradient(0,0,0,h)
  for(const [f,a] of [[0,.91],[.15,.62],[.28,.06],[.66,.05],[1,.93]])vignette.addColorStop(f,'rgba(4,12,21,'+a+')')
  function text(s,x,y,size,font='Sans',align='left',color='#fffdf4',max=w-2*margin){
    c.font=size*unit+'px '+font+',sans-serif'
    c.fillStyle=color;c.textAlign=align;c.fillText(s,x,y,max)
  }
  function dot(x,y,r,color){
    c.beginPath();c.arc(x,y,unit*r,0,Math.PI*2);c.fillStyle=color;c.fill()
  }
  return t=>{
    const {tip,x,y,view,end}=frame(t)
    const zoom=w/view
    const px=a=>(a-x)*zoom+w/2, py=b=>(b-y)*zoom+h*.48
    const tx=px(tip.x),ty=py(tip.y)
    const color=palette(tip)
    c.fillStyle='#112434';c.fillRect(0,0,w,h)
    c.globalAlpha=(dark?.24:.85)*mix(.19,1,smooth(view/11))
    if(options.theme!=='grid'){
      const left=px(-world/2),ww=world*zoom
      // Only draw visible source rectangles, even on a street-scale route.
      const top=py(-90),bottom=py(90)
      const dy=Math.max(top,0),dh=Math.min(bottom,h)-dy
      for(let dx=left+Math.floor(-left/ww)*ww;dx<w&&ww>=1;dx+=ww){
        const start=Math.max(dx,0),width=Math.min(w,dx+ww)-start
        if(width>0&&dh>0)c.drawImage(earth,(start-dx)/ww*earth.width,(dy-top)/(bottom-top)*earth.height,
          width/ww*earth.width,dh/(bottom-top)*earth.height,start,dy,width+.5,dh)
      }
      c.globalAlpha=1
      // Blend polar edges into the background on tall or very wide journeys.
      const blend=Math.min(90*zoom,h*.16)
      for(const [edge,dir] of [[top,1],[bottom,-1]]){
        if(edge < -blend || edge > h+blend)continue
        const fade=c.createLinearGradient(0,edge,0,edge+dir*blend)
        fade.addColorStop(0,'#112434');fade.addColorStop(1,'rgba(17,36,52,0)')
        c.fillStyle=fade;c.fillRect(0,edge-dir,w,(blend+1)*dir)
      }
    }
    c.globalAlpha=1
    const alpine=options.alps&&options.theme!=='grid'
    if(alpine){
      const [ax,ay]=alpsXY(-y,x/scale)
      const tile=zoom*world/512
      c.globalAlpha=dark?.35:.87
      c.drawImage(options.alps,w/2-ax*tile,h*.48-ay*tile,12*tile,9*tile)
      c.globalAlpha=1
    }
    // Fade between two map grid levels.
    const level=Math.log2(view/7)
    if(!alpine)for(let i=Math.floor(level);i<=Math.ceil(level);i++){
      const step=2**i*zoom
      c.strokeStyle='rgba(207,234,255,'+((1-Math.abs(i-level))*.13)+')'
      c.lineWidth=unit;c.beginPath()
      for(let a=px(0)%step;a<w;a+=step){c.moveTo(a,0);c.lineTo(a,h)}
      for(let b=py(0)%step;b<h;b+=step){c.moveTo(0,b);c.lineTo(w,b)}
      c.stroke()
    }
    c.lineCap='round';c.lineJoin='round'
    let prev=path[0],stroke,gap
    function line(p,col,dash){
      if(col!==stroke||gap!==dash){
        if(stroke)c.stroke()
        stroke=col;gap=dash;c.strokeStyle=stroke
        c.setLineDash(gap?[6*unit,7*unit]:[])
        c.beginPath();c.moveTo(px(prev.x),py(prev.y))
      }
      c.lineTo(px(p.x),py(p.y));prev=p
    }
    c.globalAlpha=.78;c.lineWidth=1.55*unit
    for(let j=1;j<tip.index;j++){
      const p=path[j]
      if((p.x<x-view&&prev.x<x-view)||(p.x>x+view&&prev.x>x+view)||
         (p.y<y-view*2&&prev.y<y-view*2)||(p.y>y+view*2&&prev.y>y+view*2)){
        if(stroke)c.stroke()
        stroke=null;prev=p;continue
      }
      line(p,p.color,p.gap)
    }
    line(tip,color,tip.gap);c.stroke();c.setLineDash([]);c.globalAlpha=1
    if(options.glow&&!tip.gap){
      c.beginPath();c.moveTo(tx,ty)
      for(let i=tip.index-1;i>=0&&i>=tip.index-100;i--){
        const p=path[i],u=px(p.x),v=py(p.y)
        c.lineTo(u,v)
        if(p.gap||Math.hypot(u-tx,v-ty)>120*unit)break
      }
      c.strokeStyle=color;c.lineWidth=2.1*unit
      c.shadowColor=color;c.shadowBlur=9*unit;c.stroke();c.shadowBlur=0
    }
    c.fillStyle=vignette;c.fillRect(0,0,w,h)
    let nearby,nearest=40
    if(options.labels){
      const taken=[]
      for(const city of citiesInView){
        const longitude=city.x+Math.round((x-city.x)/world)*world
        const a=px(longitude),b=py(city.y)
        const d=111*Math.hypot((longitude-tip.x)/scale*Math.cos(tip.y*Math.PI/180),city.y-tip.y)
        if(d<nearest){nearest=d;nearby=city.name}
        const hw=(city.name.length*5.6+10)*unit
        if(a<hw||a>w-hw||b<.22*h||b>.76*h||Math.abs(tx-a)<hw+20*unit&&Math.abs(ty-b+20*unit)<42*unit)continue
        if(taken.some(([u,v,r])=>Math.abs(a-u)<hw+r&&Math.abs(b-v)<50*unit))continue
        taken.push([a,b,hw])
        c.globalAlpha=smooth(Math.min(a-hw,w-a-hw,b-.22*h,.76*h-b)/(35*unit))
        dot(a,b,3.3,'white')
        c.shadowColor='#000';c.shadowBlur=6*unit
        text(city.name,a,b-11*unit,20,'Sans','center','#fff',2*hw)
        c.shadowBlur=0
        if(taken.length>=9)break
      }
      c.globalAlpha=1
    }
    const glow=options.glow?1:0
    c.shadowColor=color;c.shadowBlur=glow*24*unit
    dot(tx,ty,10,color);dot(tx,ty,7,'#fff');c.shadowBlur=0
    c.beginPath();c.arc(tx,ty,(15+glow*Math.sin(t*options.duration*5)*3)*unit,0,Math.PI*2)
    c.lineWidth=1.5*unit;c.strokeStyle='#ffffffe0';c.stroke()
    overlay(tip,color,end,nearby||'On the move')
    if(alpine)text('EOxCloudless  /  cloudless.eox.at by EOX IT Services GmbH  /  Modified Copernicus Sentinel data 2025  /  CC BY-NC-SA 4.0',w/2,h-8*unit,10,'Mono','center','#ffffffb0')
  }
}
