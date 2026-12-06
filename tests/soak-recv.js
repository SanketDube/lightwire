// Receiver long-run: real receiver page, fake camera showing real codes. Fails if reading stops.
const {chromium}=require(process.env.PLAYWRIGHT_PATH||'playwright-core');
const serve=require('./serve'),fs=require('fs');
const [page_,MB,MIN,BS]=[process.argv[2]||'test-copy.html',+(process.argv[3]||200),+(process.argv[4]||10),+(process.argv[5]||1000)];
(async()=>{
 const srv=await serve(process.env.LW_DIR?require('path').resolve(process.env.LW_DIR):require('path').join(__dirname,'..','src'),8132);
 const br=await chromium.launch({executablePath:process.env.CHROME_PATH||undefined,channel:process.env.CHROME_PATH?undefined:'chrome',args:['--no-sandbox','--disable-dev-shm-usage','--enable-precise-memory-info']});
 const ctx=await br.newContext({viewport:{width:1100,height:900}});
 await ctx.addInitScript(`window.__FAKECAM={mb:${MB},bs:${BS},grid:3,fps:8,mod:3};`);
 await ctx.addInitScript({path:require('path').join(__dirname,'fakecam.js')});
 const p=await ctx.newPage();
 const errs=[];p.on('pageerror',e=>errs.push(e.message));p.on('console',m=>{if(m.type()==='error')errs.push(m.text())});
 p.on('dialog',d=>d.accept());
 await p.goto('http://127.0.0.1:8132/'+page_);
 await p.click('#tabRecv'); await p.click('#startCam');
 const cdp=await ctx.newCDPSession(p); await cdp.send('Performance.enable');
 const t0=Date.now();let last=-1,lastMove=Date.now(),maxStall=0,result='ran full time';
 while(Date.now()-t0<MIN*60000){
   await p.waitForTimeout(10000);
   const a=Date.now();
   const s=await p.evaluate(()=>({read:+document.getElementById('rRead').textContent||0,got:document.getElementById('rGot').textContent,pct:document.getElementById('covPct').textContent,
     eng:document.getElementById('rEng').textContent,fake:window.__fake,rx:{dec:Math.round(window.__rx().decMs||0),skip:window.__rx().skip},scan:window.__st().scanning,store:document.getElementById('storeNote').textContent.slice(0,60)}));
   const lag=Date.now()-a;
   const m=(await cdp.send('Performance.getMetrics')).metrics.reduce((o,x)=>(o[x.name]=x.value,o),{});
   const nw=p.workers().length;
   if(s.read!==last){last=s.read;lastMove=Date.now();} const stuck=(Date.now()-lastMove)/1000; maxStall=Math.max(maxStall,stuck);
   console.log(`${((Date.now()-t0)/60000).toFixed(1)}m read=${s.read} solved=${s.got} cov=${s.pct} workers=${nw} eng="${s.eng}" camFrames=${s.fake&&s.fake.frames} heap=${(m.JSHeapUsedSize/1048576|0)}MB evalLag=${lag}ms stuck=${stuck|0}s`);
   if(s.got&&/\/\s*\d+/.test(s.got)){const [a2,b2]=s.got.split('/').map(v=>+v.trim()); if(a2===b2){result='file complete';break;}}
   if(stuck>=60){result='STALL: no new codes read for 60 s';break;}
 }
 console.log('RESULT:',result,'| longest pause',maxStall|0,'s | errors:',errs.slice(0,5));
 await br.close();srv.close();
})();
