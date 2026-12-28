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
  const color='#ffcf67'
  let prevWidth=0,prevHeight=0,xy,labels,base
  function layout(w,h){
    prevWidth=w;prevHeight=h
    const mobile=w<=760
    const ratio=Math.min(2,window.devicePixelRatio||1,2600/w)
    canvas.width=w*ratio;canvas.height=h*ratio
    c.setTransform(ratio,0,0,ratio,0,0)
    // Keep the entire route between the masthead and the transport controls.
    const s=mobile?Math.min(w*.14,(h-158)/4):Math.min(w*.081,(h-318)/4)
    const left=(mobile?.5:.70)*w-6.84*s,top=(mobile?(h+65)/2:(h-56)/2)-4.29*s
    const pos=([x,y])=>[left+x*s,top+y*s]
    xy=route.map(p=>pos(p.xy))
    labels=stops.map(([name,lat,lon,dx,dy])=>[name,...pos(alpsXY(lat,lon)),dx,dy])
    base=document.createElement('canvas');base.width=canvas.width;base.height=canvas.height
    const b=base.getContext('2d')
    b.scale(ratio,ratio)
    b.fillStyle='#0b100f';b.fillRect(0,0,w,h)
    b.drawImage(image,left,top,s*12,s*9)
    function fade(grad,stops){
      for(const [t,alpha] of stops)grad.addColorStop(t,'rgba(11,16,15,'+alpha+')')
      b.fillStyle=grad;b.fillRect(0,0,w,h)
    }
    if(!mobile){
      fade(b.createLinearGradient(0,0,w,0),[[0,1],[.18,.96],[.31,.82],[.48,.27],[.67,.02],[1,.16]])
    }
    if(left>0)fade(b.createLinearGradient(left,0,left+s*1.6,0),[[0,1],[1,0]])
    if(left+s*12<w)fade(b.createLinearGradient(left+s*10.4,0,left+s*12,0),[[0,0],[1,1]])
    if(top>0)fade(b.createLinearGradient(0,top,0,top+s),[[0,1],[1,0]])
    if(top+s*9<h)fade(b.createLinearGradient(0,top+s*7.4,0,top+s*9),[[0,0],[1,1]])
    fade(b.createLinearGradient(0,0,0,h),mobile?[[0,.98],[.27,.16],[.55,.02],[.8,.19],[1,1]]:[[0,.88],[.19,.10],[.55,.04],[.74,.23],[.89,.92],[1,1]])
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
    for(let j=0;j<12;j++)ticks[j].classList.toggle('current',j===m)
    const [x,y]=xy[i].map((v,k)=>v+((xy[i+1]?.[k]??v)-v)*(cursor-i))
    c.lineCap='round';c.lineJoin='round'
    // A dashed line shows what is still to come.
    c.beginPath();c.moveTo(x,y)
    for(let j=i+1;j<xy.length;j++)c.lineTo(...xy[j])
    c.setLineDash([4,5]);c.strokeStyle='#fffdf1c9';c.lineWidth=1.7;c.stroke();c.setLineDash([])
    c.beginPath()
    for(let j=0;j<=i;j++)c.lineTo(...xy[j])
    c.lineTo(x,y)
    c.strokeStyle='#231d10a0';c.lineWidth=mobile?4:5.5;c.stroke()
    c.lineWidth=mobile?2.3:3.3;c.strokeStyle=color;c.stroke()
    function circle(a,b,r,fill){
      c.beginPath();c.arc(a,b,r,0,Math.PI*2);c.fillStyle=fill;c.fill()
    }
    c.font=(mobile?12:Math.min(18,Math.max(13,w*.0115)))+'px Sans,sans-serif'
    c.textAlign='center'
    for(const [name,a,b,dx,dy] of labels){
      if((mobile||w<1020)&&['Bolzano','Como','St. Moritz'].includes(name))continue
      circle(a,b,mobile?4.5:6,'#151a15');circle(a,b,mobile?2.5:3.5,'white')
      c.fillStyle='white';c.shadowColor='#050807';c.shadowBlur=7
      const tx=a+dx*(mobile?.6:1),ty=b+dy*(mobile?.65:1)
      c.strokeStyle='#11151096';c.lineWidth=3;c.strokeText(name,tx,ty)
      c.fillText(name,tx,ty);c.shadowBlur=0
    }
    const radius=mobile?5:7
    circle(x,y,radius*(3.1+.4*Math.sin(t*120)),'#ffcf6744')
    circle(x,y,radius+3,'#fffdf1')
    circle(x,y,radius,'#fba927')
    const km=p.km+((route[i+1]?.km??p.km)-p.km)*(cursor-i)
    meter.textContent=km.toLocaleString('en-US',{maximumFractionDigits:1,minimumFractionDigits:1})+' km'
    seek.value=Math.round(t*1000)
    seek.style.setProperty('--played',t*100+'%')
    seek.setAttribute('aria-valuetext',p.day)
    document.getElementById('heroDate').textContent=new Date(p.day).toLocaleDateString('en-GB',{month:'short',year:'numeric',day:'2-digit',timeZone:'UTC'}).toUpperCase()
  }
}
