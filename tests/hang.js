// Hang test: freeze workers mid-transfer (an endless loop inside them, as a stuck or
// starved worker behaves) and check the transfer carries on.
const {chromium}=require(process.env.PLAYWRIGHT_PATH||'playwright-core');
const serve=require('./serve'),fs=require('fs');
const [which,page_]=[process.argv[2],process.argv[3]||'test-copy.html'];
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const MODE=process.argv[4]||'spin';
const hangIn=w=>{ w.evaluate(MODE==='mute'?'onmessage=function(){};self.addEventListener("message",function(e){e.stopImmediatePropagation()},true);1':'for(;;){}').catch(()=>{}); };
(async()=>{
 const srv=await serve(process.env.LW_DIR?require('path').resolve(process.env.LW_DIR):require('path').join(__dirname,'..','src'),8133+(which==='recv'?1:0));
 const br=await chromium.launch({executablePath:process.env.CHROME_PATH||undefined,channel:process.env.CHROME_PATH?undefined:'chrome',args:['--no-sandbox','--disable-dev-shm-usage']});
 const ctx=await br.newContext({viewport:{width:1280,height:900}});
 if(which==='recv'){ await ctx.addInitScript('window.__FAKECAM={mb:20,bs:1000,grid:3,fps:8,mod:3};'); await ctx.addInitScript({path:require('path').join(__dirname,'fakecam.js')}); }
 const p=await ctx.newPage(); p.on('dialog',d=>d.accept());
 await p.goto(`http://127.0.0.1:${8133+(which==='recv'?1:0)}/${page_}`);
 const count=which==='send'?()=>p.evaluate(()=>window.__st().sent):()=>p.evaluate(()=>+document.getElementById('rRead').textContent||0);
 if(which==='send'){ const f=require('path').join(require('os').tmpdir(),'lw-soak-20MB.bin'); if(!fs.existsSync(f))fs.writeFileSync(f,require('crypto').randomBytes(20<<20));
   await p.click('#pLudicrous').catch(()=>{}); await p.setInputFiles('#file',f); }
 else { await p.click('#tabRecv'); await p.click('#startCam'); }
 await sleep(12000);
 const a0=await count(); await sleep(10000); const a1=await count();
 const before=(a1-a0)/10;
 // pick the workers to hang
 const targets=[];
 for(const w of p.workers()){ const isZx=await w.evaluate('typeof ZXingWASM!=="undefined"').catch(()=>false);
   const isFake=await w.evaluate('typeof FPS!=="undefined"').catch(()=>false);
   if(which==='recv'?isZx:!isFake) targets.push(w); }
 console.log(`${page_} ${which}: ${before.toFixed(1)} codes/s before; hanging ${targets.length} worker(s)`);
 targets.forEach(hangIn);
 const t0=Date.now(); let lastN=a1, series=[];
 for(let i=0;i<9;i++){ await sleep(5000); const t=Date.now(); const n=await count(); const lag=Date.now()-t;
   series.push(`${((t-t0)/1000)|0}s:${((n-lastN)/5).toFixed(0)}/s${lag>200?'(page lag '+lag+'ms)':''}`); lastN=n; }
 const r=await p.evaluate(()=>window.__restarts());
 console.log('  after hang:',series.join(' '));
 console.log('  restarts:',JSON.stringify(r));
 await br.close(); srv.close();
})();
