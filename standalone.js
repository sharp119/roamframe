// Build a portable editor with no network access or runtime dependencies.
import { readFileSync, writeFileSync } from 'node:fs'
const read=file=>readFileSync('public/'+file,'utf8')
const moduleText=file=>read(file+'.js').replace(/^import .*$/gm,'').replace(/^export /gm,'')
const modules=['route','cities','hero','overlay','film','record','app']
const names=['parseTimeline,buildRoute,trimEnds','cities','createHero,alpsXY','colors,createOverlay','createFilm,distanceText','recordingType,record,soundtrack','']
const js=modules.map((file,i)=>names[i]?'const {'+names[i]+'}=(()=>{\n'+moduleText(file)+'\nreturn {'+names[i]+'}})()\n;':moduleText(file)).join('\n')
const notices=[readFileSync('LICENSE','utf8'),...['OFL','Sans-OFL','Lora-OFL','Space-OFL'].map(name=>read('assets/'+name+'.txt'))]
const html=read('index.html').replace('</head>',()=>'<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; font-src data:; style-src \'unsafe-inline\'; script-src \'unsafe-inline\'; worker-src blob:; media-src blob:; base-uri \'none\'; form-action \'none\'"></head>')
  .replace('<link rel="stylesheet" href="style.css">','<style>'+read('style.css')+'</style>')
  .replace('</body>',()=>'<script type="text/plain" id="licenses">'+notices.join('\n')+'</script></body>')
  .replace('<script type="module" src="app.js"></script>',()=>[
    '<script type="application/json" id="sample">'+read('demo.json')+'</script>',
    '<script type="text/plain" id="parser">'+moduleText('route')+moduleText('worker')+'</script>',
    '<script type="module">'+js+'</script>'
  ].join('\n'))
  .replace(/icon\.svg|assets\/[\w.]+\.(?:jpg|ttf)/g,path=>{
    const mime=path.endsWith('svg')?'image/svg+xml':path.endsWith('jpg')?'image/jpeg':'font/ttf'
    return 'data:'+mime+';base64,'+readFileSync('public/'+path).toString('base64')
  })
writeFileSync('Roamframe.html',html)
