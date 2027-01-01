// Optional portable, single-file build for private use without a local server.
import {readFileSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {buildStaticSite} from './build.js'

const {distDir,appFile,workerFile,cssFile} = buildStaticSite()
const read = file => readFileSync(join(distDir,file))
const uri = (file,type) => 'data:' + type + ';base64,' + read(file).toString('base64')
const css = read(cssFile).toString().replaceAll('assets/styles.webp',uri('assets/styles.webp','image/webp')).replaceAll('icon.svg',uri('icon.svg','image/svg+xml')).replace(/assets\/[\w-]+\.ttf/g,file=>uri(file,'font/ttf'))
let app = read(appFile).toString()
for (const path of ['demo.json','assets/places.pack','assets/geography.pack','assets/contours.pack','assets/relief.pack','assets/demo-tiles.pack','assets/alps.jpg']) {
  const type = path.endsWith('.jpg') ? 'image/jpeg' : path.endsWith('.json') ? 'application/json' : 'application/octet-stream'
  app = app.replaceAll("'" + path + (path.endsWith('alps.jpg') || path.endsWith('demo-tiles.pack') ? '?v=2016' : '') + "'", () => JSON.stringify(uri(path,type)))
}
const worker = JSON.stringify(read(workerFile).toString())
app = app.replace("'" + workerFile + "'", () => "URL.createObjectURL(new Blob(["+worker+"],{type:'text/javascript'}))")
const licenses = ['OFL.txt','Lora-OFL.txt','Space-OFL.txt','Sans-OFL.txt'].map(name=>read('assets/'+name).toString()).join('\n')
const html = read('index.html').toString().replace('<link rel="manifest" href="app.webmanifest">','').replaceAll('icon.svg',uri('icon.svg','image/svg+xml'))
  .replace('<link rel="stylesheet" href="'+cssFile+'">',()=>'<style>'+css+'</style>')
  .replace('<script defer src="'+appFile+'"></script>','')
  .replace('</body>',()=>'<script>'+app.replaceAll('</script','<\\/script')+'</script></body>')
  .replace('</html>',()=>'<\x21-- '+licenses.replaceAll('--','—')+' -->\n</html>')
writeFileSync(join(distDir,'Roamframe.html'),html)
console.log('Created dist/Roamframe.html')
