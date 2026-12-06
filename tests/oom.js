// Reproduces the field state: the page cannot get any ArrayBuffer of LIMIT bytes or more.
const {chromium}=require(process.env.PLAYWRIGHT_PATH||'playwright-core'); const serve=require('./serve');
const [page_,LIMIT,UNTIL]=[process.argv[2]||'test-copy.html',+process.argv[3],+(process.argv[4]||1e12)];
const inject=`(()=>{ const LIM=${LIMIT}, T0=Date.now(), UNTIL=${UNTIL};
  for(const n of ['Uint8Array','Uint32Array','Int32Array','Uint8ClampedArray','ArrayBuffer']){ const T=window[n];
    window[n]=new Proxy(T,{construct(t,a,nt){ const bytes=typeof a[0]==='number'?a[0]*(t.BYTES_PER_ELEMENT||1):0;
      if(bytes>=LIM&&Date.now()-T0<UNTIL) throw new RangeError('Array buffer allocation failed'); return Reflect.construct(t,a,nt); }}); } })();`;
(async()=>{ const srv=await serve(process.env.LW_DIR?require('path').resolve(process.env.LW_DIR):require('path').join(__dirname,'..','src'),8175); const br=await chromium.launch({executablePath:process.env.CHROME_PATH||undefined,channel:process.env.CHROME_PATH?undefined:'chrome',args:['--no-sandbox','--disable-dev-shm-usage']});
 const ctx=await br.newContext({viewport:{width:1100,height:900}});
 await ctx.addInitScript('window.__FAKECAM={mb:50,bs:1000,grid:3,fps:8,mod:3};'); await ctx.addInitScript({path:require('path').join(__dirname,'fakecam.js')});
 const p=await ctx.newPage(); p.on('dialog',d=>d.accept()); await p.goto('http://127.0.0.1:8175/'+page_);
 await p.evaluate(inject);   // after load: the fake camera's own buffers are already made
 await p.click('#tabRecv'); await p.click('#startCam');
 let last=0,row=[]; for(let i=0;i<8;i++){ await p.waitForTimeout(10000); const r=await p.evaluate(()=>+document.getElementById('rRead').textContent||0); row.push(((r-last)/10).toFixed(0)); last=r; }
 const s=await p.evaluate(()=>({advice:document.getElementById('rAdvice').textContent.slice(0,150),diag:((document.getElementById('rDiag')||{}).textContent||'').slice(-120),store:document.getElementById('storeNote').textContent.slice(0,70)}));
 console.log(`${page_} refuse>=${LIMIT>>10}KB for ${UNTIL<1e9?UNTIL/1000+' s':'ever'}: codes/s every 10 s: ${row.join(' ')} (total ${last})\n   advice: ${s.advice}\n   status: ${s.diag}\n   store: ${s.store}`);
 await br.close(); srv.close(); })();
