// Receiver memory churn: real receiver page, fake 1080p camera of real codes, for SECS seconds.
// Samples the total RSS of every Chrome process (Linux /proc) and reports peak and mean,
// plus the receiver's read-loop status line. Compare two builds:
//   node churn.js test-copy.html 60
//   LW_DIR=../old node churn.js test-copy.html 60
const {chromium}=require(process.env.PLAYWRIGHT_PATH||'playwright-core');
const serve=require('./serve'),fs=require('fs'),path=require('path');
const [page_,SECS,BS]=[process.argv[2]||'test-copy.html',+(process.argv[3]||60),+(process.argv[4]||1000)];
function chromeRss(){
  let kb=0;
  for(const d of fs.readdirSync('/proc')){ if(!/^\d+$/.test(d)) continue;
    try{ const c=fs.readFileSync('/proc/'+d+'/cmdline','utf8'); if(!/chrome/.test(c)) continue;
      const m=/VmRSS:\s+(\d+)/.exec(fs.readFileSync('/proc/'+d+'/status','utf8')); if(m) kb+=+m[1]; }catch(e){} }
  return kb/1024;
}
(async()=>{
 const srv=await serve(process.env.LW_DIR?path.resolve(process.env.LW_DIR):path.join(__dirname,'..','src'),8141);
 const br=await chromium.launch({executablePath:process.env.CHROME_PATH||undefined,channel:process.env.CHROME_PATH?undefined:'chrome',args:['--no-sandbox','--disable-dev-shm-usage']});
 const ctx=await br.newContext({viewport:{width:1100,height:900}});
 await ctx.addInitScript(`window.__FAKECAM={mb:20,bs:${BS},grid:3,fps:8,mod:3,w:1920,h:1080,camfps:30};`);
 await ctx.addInitScript({path:path.join(__dirname,'fakecam.js')});
 const p=await ctx.newPage(); const errs=[]; p.on('pageerror',e=>errs.push(e.message)); p.on('dialog',d=>d.accept());
 await p.goto('http://127.0.0.1:8141/'+page_);
 await p.click('#tabRecv'); await p.click('#startCam');
 await p.waitForTimeout(8000);
 const r0=await p.evaluate(()=>+document.getElementById('rRead').textContent||0), base=chromeRss();
 let peak=0,sum=0,n=0; const t0=Date.now();
 while(Date.now()-t0<SECS*1000){ await p.waitForTimeout(1000); const v=chromeRss(); peak=Math.max(peak,v); sum+=v; n++; }
 const s=await p.evaluate(()=>({read:+document.getElementById('rRead').textContent||0,diag:(document.getElementById('rDiag')||{}).textContent||'',eng:document.getElementById('rEng').textContent}));
 console.log(`${page_}: codes/s ${((s.read-r0)/SECS).toFixed(1)} | Chrome RSS start ${base|0} MB, mean ${(sum/n)|0} MB, peak ${peak|0} MB | ${s.eng}\n   status: ${s.diag}\n   errors: ${errs.slice(0,3).join(' / ')||'none'}`);
 await br.close(); srv.close();
})();
