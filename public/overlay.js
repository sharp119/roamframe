// Reference layout in 1080 design pixels, matching TimelineFilm/draw.py.
export const months=['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC']
export const colors=['#ffb236','#f75f9a','#39e7fc','#aaff65','#ff745c','#ff57bf',
  '#ffd245','#00efd6','#b69aff','#5bd2ff','#ff8069','#d2fb56']
function labelDay(day,year=true){
  return day.slice(-2)+' '+months[+day.slice(5,7)-1]+(year?' '+day.slice(0,4):'')
}
export function monthFraction(day){
  const date=new Date(day)
  return (date.getUTCDate()-1)/new Date(Date.UTC(date.getUTCFullYear(),date.getUTCMonth()+1,0)).getUTCDate()
}
export function createOverlay(c,route,options){
  const k=Math.min(c.canvas.width,c.canvas.height)/1080
  const W=c.canvas.width/k,H=c.canvas.height/k
  const pv=W<H, square=W===H
  const first=route.points[0].day, last=route.points.at(-1).day
  const period=labelDay(first,first.slice(0,4)!==last.slice(0,4))+'  –  '+labelDay(last)
  const margin=pv||square?68:80, white='#fffef6'
  function text(s,x,y,size,font,co=white,align='left',limit=W-2*margin,spacing=0){
    c.font=size+'px '+font+', sans-serif'
    c.fillStyle=co;c.textAlign=align;c.letterSpacing=spacing+'px'
    c.fillText(s,x,y,limit)
    c.letterSpacing='0px'
  }
  function ruler(day,y,accent){
    const month=Number(day.slice(5,7))-1, frac=monthFraction(day)
    const dx=(W-2*margin+7)/12
    for(let i=0;i<12;i++){
      const x=margin+i*dx,w=dx-7
      c.fillStyle='#fffef63b';c.fillRect(x,y,w,5)
      c.fillStyle=options.color==='months'?colors[i]:accent
      c.fillRect(x,y,w*(i<month?1:i===month?frac:0),5)
      text(months[i],x+w/2,y+(pv?38:32),pv?22:18,'Mono',i===month?accent:'#fffef6b0','center',w)
    }
    c.fillStyle=white;c.fillRect(margin+dx*month+(dx-7)*frac-1.5,y-6,3,16)
  }
  return function overlay(tip,accent,end,chapter){
    c.save();c.scale(k,k)
    const top=pv?200:92
    c.save();c.translate(margin+26,top-12)
    c.strokeStyle=accent;c.lineWidth=3.3
    for(let i=0;i<16;i++){
      c.rotate(Math.PI/8);c.beginPath();c.moveTo(0,6.5)
      c.lineTo(0,27*(i%4===3?1.05:i%2?.77:.6));c.stroke()
    }
    c.restore()
    const title=options.title.toUpperCase()
    const size=pv?33:30
    const limit=W-2*margin-325
    text(title,margin+72,top,size,'Space',white,'left',limit,5)
    const yearX=margin+94+Math.min(limit,c.measureText(title).width+title.length*5)
    if(options.date)text(tip.day.slice(0,4),yearX,top,size,'Space',accent,'left',150,3)
    const north=W-margin-24
    text('N',north,top-34,19,'Mono',white,'center')
    c.fillStyle=white;c.beginPath();c.moveTo(north,top-23)
    c.lineTo(north-13,top+14);c.lineTo(north,top+6);c.lineTo(north+13,top+14);c.fill()
    const base=pv?329:square?188:H-132, dateY=pv?396:square?238:H-222
    const max=pv||square?W-2*margin:1000
    const f=Math.min(1,Math.max(0,(end-.56)/.33))
    c.globalAlpha=1-f
    if(options.labels)text(chapter,margin-2,base,pv?89:77,'Sans',white,'left',max)
    if(options.date)text(labelDay(tip.day),margin,dateY,pv?36:30,'Mono',accent,'left',max,2)
    c.globalAlpha=f
    text('My year in motion',margin-2,base,pv?87:74,'Lora',white,'left',max)
    if(options.date)text(period,margin,dateY,pv?34:29,'Mono',accent,'left',max,2)
    c.globalAlpha=1
    if(options.distance){
      const number=(tip.km*(options.unit==='mi'?.621371:1)).toLocaleString('en-US',{minimumFractionDigits:1,maximumFractionDigits:1})
      const fs=pv?116:92, cy=pv?H-380:H-132
      const advances=Array.from(number,ch=>fs*(/\d/.test(ch)?.628:.268))
      const length=advances.reduce((a,b)=>a+b,0)
      c.save();c.translate(pv||square?margin:W-margin,cy)
      c.scale(Math.min(1,(pv||square?W-2*margin:700)/(length+100)),1)
      let x=pv||square?0:-length-90
      for(let i=0;i<number.length;i++){
        text(number[i],x+advances[i]/2,0,fs,'Space',white,'center')
        x+=advances[i]
      }
      text(options.unit,x+13,0,pv?55:47,'Space',accent);c.restore()
    }
    if(options.date)ruler(tip.day,pv?H-306:H-83,accent)
    c.restore()
  }
}

