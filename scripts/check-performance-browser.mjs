// node scripts/check-performance-browser.mjs <installed-playwright-directory> [chromium.exe]
import { checkProjects } from './check-project-browser.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { createServer } from 'vite'

const { chromium } = await import(process.argv[2] ? pathToFileURL(path.resolve(process.argv[2], 'index.mjs')).href : 'playwright')
const root = path.resolve(import.meta.dirname, '..')
await fs.mkdir(path.join(root, '.codex'), { recursive: true })
const temp = await fs.mkdtemp(path.join(root, '.codex/performance-check-'))
const reportDir = path.resolve(process.env.SHADOWTICK_TEST_REPORT_DIR || path.join(root, 'output/performance-check'))
await fs.mkdir(reportDir, { recursive: true })
const relative = path.relative(root, temp).replaceAll('\\', '/')
let server, browserServer, browser
const report = { startedAt: new Date().toISOString(), nodePid: process.pid, checks: [] }
try {
  await fs.writeFile(path.join(temp, 'index.html'), '<link rel="icon" href="data:,"><div id="root"></div><script type="module" src="./harness.tsx"></script>')
  await fs.writeFile(path.join(temp, 'harness.tsx'), `
import React, {useState} from 'react'; import {createRoot} from 'react-dom/client';
import * as storage from '/src/lib/recentSessions';
import {KaraokePreview} from '/src/components/KaraokePreview';
import {useWordAiDraft} from '/src/components/useWordAiDraft';
window.storage=storage;
window.pending=[]; window.events=new Set(); window.cancelled=[]; window.applied=[];
window.shadowtickDesktop={alignLyrics:r=>new Promise((resolve,reject)=>window.pending.push({request:r,resolve,reject})),
onAiProgress:fn=>{window.events.add(fn); return ()=>window.events.delete(fn)}, cancelAlignment:async id=>{window.cancelled.push(id);await new Promise(resolve=>window.finishCancel=resolve);window.pending.find(p=>p.request.requestId===id)?.reject(new Error('cancelled'))}};
window.emit=e=>window.events.forEach(fn=>fn(e));
function Harness(){
const [time,setTime]=useState(0),[lines,setLines]=useState([0,1,2].map(i=>({id:String(i),text:'你',startMs:i*1000,endMs:(i+1)*1000,source:'manual'})));
window.setTime=setTime;window.setLines=setLines;
const ai=useWordAiDraft({lines,selected:lines[0],mediaKey:'test',mediaPath:'C:/test.wav',durationMs:3000,timedIds:new Set(lines.map(l=>l.id)),busy:false,active:true,onSelect:()=>{},onChange:()=>{},onChangeBatch:updates=>{window.applied.push(...updates);setLines(old=>old.map(l=>{const u=updates.find(u=>u.id===l.id);return u?{...l,words:u.words}:l}))},onNotice:()=>{},onMediaPath:()=>{},onRequireModels:()=>{}});
return <>{ai.controls}<div id="karaoke"><KaraokePreview line={{id:'k',text:'你',startMs:0,endMs:1000,source:'manual',words:[{id:'w',text:'你',startMs:0,endMs:1000}]}} timeMs={time} playing={false} rate={1} mediaRef={{current:null}}/></div><output>{ai.status}</output></>;
} createRoot(document.getElementById('root')).render(<Harness/>);
`)
  server = await createServer({ root, server: { watch: { ignored: ['**/.codex/**'] }, port: 0, host: '127.0.0.1' }, logLevel: 'error' })
  await server.listen()
  const port = server.httpServer.address().port
  const origin = `http://127.0.0.1:${port}`
  browserServer = await chromium.launchServer({ headless: true, args: ['--no-proxy-server'], ...(process.argv[3] ? { executablePath: process.argv[3] } : {}) })
  report.browserPid = browserServer.process().pid
  report.port = port
  report.browserPort = Number(new URL(browserServer.wsEndpoint()).port)
  console.log(JSON.stringify({ purpose: 'isolated playback/storage/AI UI checks', ...report }))
  await fs.writeFile(path.join(reportDir, 'resources.json'), JSON.stringify(report, null, 2))
  browser = await chromium.connect(browserServer.wsEndpoint())
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
  const page = await context.newPage()
  page.setDefaultTimeout(15000)
  const errors = []
  page.on('pageerror', error => { errors.push(error.message); console.error('pageerror:', error.message) })
  page.on('console', message => { if(message.type()==='error') console.error('browser:',message.text()) })
  await page.goto(`${origin}/${relative}/index.html`, { waitUntil: 'domcontentloaded', timeout: 30000 })
  console.log('Harness loaded', await page.title())
  await page.waitForFunction(() => window.storage && window.setTime)
  console.log('Harness ready')

  const storage = await page.evaluate(async () => {
    const check = (ok, message) => { if (!ok) throw new Error(message) }
    const session = { id:'legacy', updatedAt:1, outputBaseName:'old', pasteText:'', lines:[], timedIds:[], currentTimeMs:0,
      durationMs:30000, playbackRate:1, mediaName:'audio.wav',mediaKind:'audio',mediaBlob:new Blob(['original']),waveform:[[[-1,1]]],spectrum:[[.2]],waveformMode:'mix',globalOffsetMs:0,snapMs:10 }
    await new Promise((resolve,reject)=>{
      const open=indexedDB.open('shadow-lrc',2)
      open.onupgradeneeded=()=>{const s=open.result.createObjectStore('recent-sessions',{keyPath:'id'});s.createIndex('summary',['updatedAt','id','outputBaseName','mediaName','mediaKind'])}
      open.onerror=()=>reject(open.error)
      open.onsuccess=()=>{const db=open.result,tx=db.transaction('recent-sessions','readwrite');tx.objectStore('recent-sessions').put(session);tx.oncomplete=()=>{db.close();resolve()}}
    })
    check((await window.storage.getRecentSession('legacy')).outputBaseName==='old','v2 upgrade/read')
    const originalPut=IDBObjectStore.prototype.put, originalGet=IDBObjectStore.prototype.get
    let resourceWrites=0, resourceReads=0, abort=false
    IDBObjectStore.prototype.put=function(value,...args){
      if(this.name==='session-resources')resourceWrites++
      if(this.name==='session-meta'){
        check(!('mediaBlob'in value)&&!('waveform'in value)&&!('spectrum'in value),'metadata contains large resources')
        if(abort){abort=false;const request=originalPut.call(this,value,...args);queueMicrotask(()=>this.transaction.abort());return request}
      }
      return originalPut.call(this,value,...args)
    }
    IDBObjectStore.prototype.get=function(...args){if(this.name==='session-resources')resourceReads++;return originalGet.apply(this,args)}
    await window.storage.saveRecentSession(session)
    await window.storage.saveRecentSession({...session,updatedAt:2,currentTimeMs:42})
    check(resourceWrites===1&&resourceReads===0,'unchanged save rewrites/reads resources')
    check((await window.storage.getRecentSession('legacy')).currentTimeMs===42,'metadata update')
    const changed={...session,updatedAt:3,waveform:[[[-.4,.4]]],mediaBlob:new Blob(['replacement'])}
    await window.storage.saveRecentSession(changed)
    check(resourceWrites===2,'changed resources not written')
    check(await (await window.storage.getRecentSession('legacy')).mediaBlob.text()==='replacement','resource roundtrip')
    abort=true
    try {await window.storage.saveRecentSession({...changed,outputBaseName:'must rollback'});throw new Error('abort resolved')}catch(e){check(e instanceof Error&&e.message!=='abort resolved','abort must reject with an error')}
    check((await window.storage.getRecentSession('legacy')).outputBaseName==='old','aborted save changed data')
    await Promise.all([window.storage.saveRecentSession({...changed,currentTimeMs:10}),window.storage.saveRecentSession({...changed,currentTimeMs:20})])
    check((await window.storage.getRecentSession('legacy')).currentTimeMs===20,'save ordering')
    for(let i=0;i<6;i++) await window.storage.saveRecentSession({...session,id:'s'+i,updatedAt:100+i})
    check((await window.storage.listRecentSessions()).length===5,'retention cap')
    check(await window.storage.getRecentSession('legacy')===undefined,'evicted resources or legacy resurrected')
    IDBObjectStore.prototype.put=originalPut;IDBObjectStore.prototype.get=originalGet
    return { resourceWritesForTwoUnchangedSaves:1, legacyMigration:true, rollback:true, orderedSaves:true, eviction:true }
  })
  report.checks.push({ storage })
  console.log('Storage checks passed')
  await page.evaluate(() => window.setTime(500))
  await page.waitForFunction(() => document.querySelector('.word-sung-fill').style.clipPath.includes('50%'))
  await page.evaluate(() => window.setTime(250))
  await page.waitForFunction(() => document.querySelector('.word-sung-fill').style.clipPath.includes('75%'))
  report.checks.push({ pausedKaraokeScrub: true })

  await page.getByRole('button', { name: 'AI 对齐', exact: true }).click()
  await page.waitForFunction(() => window.pending.length===1)
  await page.evaluate(() => { const p=window.pending[0],unit=p.request.lines[0].units[0];p.resolve({aligned:[],backend:'test',words:[{...unit,startMs:100,endMs:800,source:'ai',review:true}]}) })
  await page.waitForFunction(() => document.querySelector('output').textContent.includes('尚未应用'))
  assert.equal(await page.evaluate(() => window.applied.length), 0, 'single-line candidate must not auto-apply')
  await page.getByRole('button', { name: '重新生成', exact: true }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: '生成全部已定时行', exact: true }).click()
  await page.waitForFunction(() => window.pending.length===2)
  await page.evaluate(() => {
    const p=window.pending[1],line=p.request.lines[0]
    window.emit({requestId:p.request.requestId,progress:60,message:'done',wordResult:{id:line.id,words:[{...line.units[0],startMs:100,endMs:800,source:'ai',review:true}]}})
  })
  await page.waitForFunction(() => window.applied.length===1)
  await page.evaluate(() => window.setLines(old=>old.map(l=>l.id==='1'?{...l,text:'已修改'}:l)))
  await page.waitForTimeout(30)
  await page.evaluate(() => {
    const p=window.pending[1],line=p.request.lines[1]
    window.emit({requestId:p.request.requestId,progress:80,message:'done',wordResult:{id:line.id,words:[{...line.units[0],startMs:100,endMs:800,source:'ai',review:true}]}})
  })
  assert.equal(await page.evaluate(() => window.applied.length), 1, 'stale row must be skipped')
  await page.getByRole('button', { name: /^生成中/ }).click()
  await page.waitForFunction(() => window.cancelled.length===1)
  await page.waitForFunction(() => document.querySelector('output').textContent.includes('正在停止'))
  await page.evaluate(() => window.finishCancel())
  await page.waitForFunction(() => document.querySelector('output').textContent.includes('已停止'))
  assert.equal(await page.evaluate(() => window.applied.length), 1, 'cancel must retain completed rows')
  report.checks.push({ singleDraft:true, batchStreaming:true, staleResultRejected:true, cancellationPreservesCompleted:true })

  await page.evaluate(async () => {
    const rate=8000,seconds=30,buffer=new ArrayBuffer(44+rate*seconds*2),v=new DataView(buffer)
    const text=(at,s)=>[...s].forEach((c,i)=>v.setUint8(at+i,c.charCodeAt(0)))
    text(0,'RIFF');v.setUint32(4,buffer.byteLength-8,true);text(8,'WAVE');text(12,'fmt ');v.setUint32(16,16,true);v.setUint16(20,1,true);v.setUint16(22,1,true);v.setUint32(24,rate,true);v.setUint32(28,rate*2,true);v.setUint16(32,2,true);v.setUint16(34,16,true);text(36,'data');v.setUint32(40,buffer.byteLength-44,true)
    for(let i=0;i<rate*seconds;i++)v.setInt16(44+i*2,Math.sin(i/rate*440*Math.PI*2)*3000,true)
    const lines=Array.from({length:100},(_,i)=>({id:'row-'+i,text:'测试歌词第 '+i+' 行',startMs:i*250,endMs:i*250+240,source:'manual'}))
    await window.storage.saveRecentSession({id:'ui',updatedAt:Date.now(),outputBaseName:'Performance fixture',pasteText:'',lines,timedIds:lines.map(l=>l.id),selectedId:lines[0].id,currentTimeMs:0,durationMs:30000,playbackRate:1,mediaName:'fixture.wav',mediaKind:'audio',mediaBlob:new Blob([buffer],{type:'audio/wav'}),waveform:[Array.from({length:32768},()=>[-.1,.1])],spectrum:Array.from({length:6144},()=>Array(112).fill(.1)),waveformMode:'mix',globalOffsetMs:0,snapMs:10,precisionMode:'line'})
  })
  await page.goto(origin)
  await page.getByRole('button', { name: '最近编辑', exact:true }).click()
  await page.getByRole('button', { name: /Performance fixture/ }).click()
  await page.getByRole('button', { name: '精确编辑', exact:true }).click()
  await page.locator('.precision-lyrics .lyric-row').first().waitFor()
  await page.waitForTimeout(400)
  await page.getByRole('button', { name:'开始播放',exact:true }).filter({visible:true}).click()
  const playback = await page.evaluate(() => new Promise(resolve => {
    const started=performance.now(),samples=[],frames=[];let last=started,lastId=''
    const tick=()=>{
      const now=performance.now(),media=document.querySelector('audio'),active=document.querySelector('.precision-lyrics .lyric-row.is-active')
      frames.push(now-last);last=now
      if(active&&active.dataset.lineId!==lastId){lastId=active.dataset.lineId;const index=Number(lastId.split('-')[1]);samples.push(media.currentTime*1000-index*250)}
      if(now-started<3500)requestAnimationFrame(tick)
      else resolve({samples,frameP95:frames.sort((a,b)=>a-b)[Math.floor(frames.length*.95)],transition:getComputedStyle(active).transitionDuration})
    };requestAnimationFrame(tick)
  }))
  await page.getByRole('button', { name:'暂停播放',exact:true }).filter({visible:true}).click()
  assert.ok(playback.samples.length>=8,'not enough playback transitions')
  assert.equal(playback.transition,'0s')
  const ordered=playback.samples.slice(1).sort((a,b)=>a-b)
  playback.lineDelayP95=ordered[Math.floor(ordered.length*.95)]
  report.checks.push({ playback })
  console.log('Playback metrics', JSON.stringify(playback))
  assert.ok(playback.lineDelayP95<80,`line delay remains throttled: ${playback.lineDelayP95}`)
  for(const width of [375,768,1024,1440,1920]){
    await page.setViewportSize({width,height:1000})
    const overflow=await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1)
    assert.equal(overflow,false,`page overflow at ${width}`)
  }
  await page.setViewportSize({width:1440,height:1000})
  await page.getByLabel('检查导出',{exact:true}).click()
  await page.locator('.export-lyrics-preview button').first().waitFor()
  assert.equal(await page.locator('.export-lyrics-preview button').first().evaluate(node=>getComputedStyle(node).transitionDuration),'0s')
  await page.locator('.export-lyrics-preview button').nth(8).click()
  await page.waitForFunction(()=>document.querySelector('.export-lyrics-preview .is-active')?.getAttribute('data-line-id')==='row-8')
  report.checks.push({ exportPreviewSeek:true, exportHighlightTransition:'0s' })
  await page.getByRole('button',{name:'精确编辑',exact:true}).click()
  await page.locator('.precision-lyrics .lyric-row').first().waitFor()
  await page.waitForFunction(() => !document.documentElement.dataset.stepDirection)
  await page.screenshot({path:path.join(reportDir,'line-editor.png')})
  await checkProjects(page, origin)
  assert.deepEqual(errors,[])
  report.checks.push({ responsiveWidths:[375,768,1024,1440,1920], pageErrors:errors })
  console.log(JSON.stringify(report.checks,null,2))
} finally {
  await browser?.close()
  await browserServer?.close()
  await server?.close()
  await fs.rm(temp,{recursive:true})
  let browserAlive=false
  if(report.browserPid)try{process.kill(report.browserPid,0);browserAlive=true}catch{}
  report.browserExited=!browserAlive
  report.completedAt=new Date().toISOString()
  await fs.writeFile(path.join(reportDir,'report.json'),JSON.stringify(report,null,2))
  console.log(JSON.stringify({cleanup:true,browserExited:!browserAlive,serverClosed:!server?.httpServer?.listening,port:report.port}))
}
