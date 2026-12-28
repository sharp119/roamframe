// A fixed fictional route on an offline, Web Mercator mosaic of the Alps.
export function alpsXY(lat,lon){
  return [(lon/360+.5)*512-264,(.5-Math.asinh(Math.tan(lat*Math.PI/180))/(2*Math.PI))*512-177]
}
const stops=[['Milan',45.46,9.19,-15,30],['Zurich',47.38,8.54,0,-19],
  ['Innsbruck',47.27,11.40,0,-20],['Venice',45.44,12.33,-5,31],
  ['Verona',45.44,10.99,0,32],['Como',45.81,9.09,-44,-4],['St. Moritz',46.50,9.84,1,-20],
  ['Bolzano',46.5,11.35,50,-3]]
export function createHero(canvas,image,journey){
  const c=canvas.getContext('2d')
  const meter=document.getElementById('mileage'),seek=document.getElementById('scrub')
  const route=journey.points.map(p=>({...p,xy:alpsXY(p.lat,p.lon)}))
  const boundaries=route.flatMap((p,i)=>p.day===route[i-1]?.day?[]:[i])
  boundaries.push(route.length)
  const ticks=Array.from(document.querySelectorAll('.ticks span'))
  const trail=['#ffb236','#ff629f','#43eafd','#acff65','#ff755d','#ff58bf','#ffd245','#00efd6','#bb9eff','#5bd2ff','#ff8469','#d2fb56']
  let prevWidth=0,prevHeight=0,xy,labels,base
  function layout(w,h){
    prevWidth=w;prevHeight=h
    const mobile=w<=760
    const ratio=Math.min(2,window.devicePixelRatio||1,2600/w)
    canvas.width=w*ratio;canvas.height=h*ratio
    c.setTransform(ratio,0,0,ratio,0,0)
    const s=mobile?Math.min(w*.129,h*.055):Math.min(w*.080,h*.128)
    const left=(mobile?.5:.722)*w-6.85*s,top=(mobile?.277:.437)*h-4.35*s
    const pos=([x,y])=>[left+x*s,top+y*s]
    xy=route.map(p=>pos(p.xy))
    labels=stops.map(([name,lat,lon,dx,dy])=>[name,...pos(alpsXY(lat,lon)),dx,dy])
    base=document.createElement('canvas');base.width=canvas.width;base.height=canvas.height
    const b=base.getContext('2d')
    b.scale(ratio,ratio)
    b.fillStyle='#050d12';b.fillRect(0,0,w,h)
    b.drawImage(image,left,top,s*12,s*9)
    b.fillStyle='rgba(6,28,37,.3)';b.fillRect(0,0,w,h)
    function fade(grad,stops){
      for(const [t,alpha] of stops)grad.addColorStop(t,'rgba(4,12,17,'+alpha+')')
      b.fillStyle=grad;b.fillRect(0,0,w,h)
    }
    if(mobile&&top>0)fade(b.createLinearGradient(0,top,0,top+35),[[0,1],[1,0]])
    if(!mobile)fade(b.createLinearGradient(0,0,w,0),[[0,1],[.16,.97],[.29,.87],[.47,.41],[.66,.03],[1,.09]])
    fade(b.createLinearGradient(0,0,0,h),mobile?[[0,.94],[.14,.24],[.31,.03],[.45,.7],[.55,1],[1,1]]:[[0,.94],[.19,.17],[.6,0],[.82,.58],[1,1]])
  }
  return t=>{
    const w=canvas.clientWidth,h=canvas.clientHeight
    if(!w||!h)return
    if(w!==prevWidth||h!==prevHeight)layout(w,h)
    c.drawImage(base,0,0,w,h)
    const mobile=w<=760
    const m=Math.min(11,Math.floor(t*12))
    const cursor=boundaries[m]+(12*t-m)*(boundaries[m+1]-boundaries[m]-1)
    const i=Math.floor(cursor),p=route[i]
    for(let j=0;j<12;j++)ticks[j].style.color=j<=m?trail[j]:''
    const color=trail[+p.day.slice(5,7)-1]
    const [x,y]=xy[i].map((v,k)=>v+((xy[i+1]?.[k]??v)-v)*(cursor-i))
    c.lineCap='round';c.lineJoin='round'
    c.beginPath()
    for(const [u,v] of xy)c.lineTo(u,v)
    c.strokeStyle='#e2f7ff66';c.lineWidth=mobile?1:1.6;c.stroke()
    let start=0
    for(let j=1;j<=i+1;j++){
      if(j<=i&&route[j].day===route[start].day)continue
      const col=trail[+route[start].day.slice(5,7)-1]
      c.beginPath()
      for(let k=start;k<j;k++)c.lineTo(...xy[k])
      if(j===i+1)c.lineTo(x,y)
      c.shadowColor=col;c.shadowBlur=9;c.lineWidth=mobile?2.1:3.1;c.strokeStyle=col;c.stroke()
      c.shadowBlur=0;c.strokeStyle='#ffffffe0';c.lineWidth=.7;c.stroke()
      start=j
    }
    function circle(a,b,r,fill){
      c.beginPath();c.arc(a,b,r,0,Math.PI*2);c.fillStyle=fill;c.fill()
    }
    c.font=(mobile?12:Math.min(19,Math.max(14,w*.012)))+'px Sans,sans-serif'
    c.textAlign='center'
    for(const [name,a,b,dx,dy] of labels){
      if(mobile&&['Bolzano','Como','St. Moritz'].includes(name))continue
      circle(a,b,mobile?4:5,'#09222e');circle(a,b,mobile?2.5:3.5,'white')
      c.fillStyle='white';c.shadowColor='#001018';c.shadowBlur=7
      const tx=a+dx*(mobile?.6:1),ty=b+dy*(mobile?.65:1)
      c.strokeStyle='#06121a7d';c.lineWidth=3;c.strokeText(name,tx,ty)
      c.fillText(name,tx,ty);c.shadowBlur=0
    }
    const radius=mobile?5.5:8
    c.shadowColor=color;c.shadowBlur=25;circle(x,y,radius*1.6,color)
    c.shadowBlur=10;circle(x,y,radius,'white');c.shadowBlur=0
    c.strokeStyle='#ffffffcc';c.lineWidth=1.4
    c.beginPath();c.arc(x,y,radius*(2.6+.3*Math.sin(t*120)),0,Math.PI*2);c.stroke()
    const km=p.km+((route[i+1]?.km??p.km)-p.km)*(cursor-i)
    meter.textContent=km.toLocaleString('en-US',{maximumFractionDigits:1,minimumFractionDigits:1})+' km'
    seek.value=Math.round(t*1000)
    seek.style.setProperty('--played',t*100+'%')
    seek.style.setProperty('--cursor',color)
    document.getElementById('heroDate').textContent=new Date(p.day).toLocaleDateString('en-GB',{month:'short',year:'numeric',day:'2-digit',timeZone:'UTC'}).toUpperCase()
  }
}
