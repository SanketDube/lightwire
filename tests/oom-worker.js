// Memory refused inside the decode workers, not the page: every frame copy fails for UNTIL ms.
// Checks the receiver says so (advice + status line) instead of blaming the optics, and that
// reading comes back once memory does. Also checks the bitmap fallback route still reads.
//   node oom-worker.js test-copy.html 20000
const {chromium}=require(process.env.PLAYWRIGHT_PATH||'playwright-core'); const serve=require('./serve'),path=require('path');
const [page_,UNTIL]=[process.argv[2]||'test-copy.html',+(process.argv[3]||20000)];
(async()=>{ const srv=await serve(process.env.LW_DIR?path.resolve(process.env.LW_DIR):path.join(__dirname,'..','src'),8176);
 const br=await chromium.launch({executablePath:process.env.CHROME_PATH||undefined,channel:process.env.CHROME_PATH?undefined:'chrome',args:['--no-sandbox','--disable-dev-shm-usage']});
 const ctx=await br.newContext({viewport:{width:1100,height:900}});
 await ctx.addInitScript('window.__FAKECAM={mb:50,bs:1000,grid:3,fps:8,mod:3,w:1920,h:1080,camfps:30};'); await ctx.addInitScript({path:path.join(__dirname,'fakecam.js')});
 const p=await ctx.newPage(); const errs=[]; p.on('pageerror',e=>errs.push(e.message)); p.on('dialog',d=>d.accept());
 await p.goto('http://127.0.0.1:8176/'+page_); await p.click('#tabRecv'); await p.click('#startCam');
 const rate=async s=>{ const a=await p.evaluate(()=>+document.getElementById('rRead').textContent||0); await p.waitForTimeout(s*1000); const b=await p.evaluate(()=>+document.getElementById('rRead').textContent||0); return ((b-a)/s).toFixed(1); };
 const ui=()=>p.evaluate(()=>({advice:document.getElementById('rAdvice').textContent.slice(0,110),diag:document.getElementById('rDiag').textContent.replace(/^.*?(· frames not read.*)?$/,'$1').slice(0,110)}));
 await p.waitForTimeout(8000);
 const zx=()=>p.workers().filter(w=>/ZXingWASM|zxing/i.test(w.url())||true);
 const inWorkers=async js=>{ let n=0; for(const w of p.workers()){ try{ if(await w.evaluate('typeof fmt!=="undefined"')){ await w.evaluate(js); n++; } }catch(e){} } return n; };
 console.log('normal: codes/s',await rate(10));
 const n=await inWorkers(`px=null; self.__U=Uint8ClampedArray; self.Uint8ClampedArray=new Proxy(__U,{construct(t,a,nt){ if(typeof a[0]==='number'&&a[0]>=1048576) throw new RangeError('Array buffer allocation failed'); return Reflect.construct(t,a,nt);} }); setTimeout(function(){ self.Uint8ClampedArray=__U; },${UNTIL});`);
 await p.waitForTimeout(6000); const during=await ui();
 console.log(`refused in ${n} workers: codes/s`,await rate(6),'\n   advice:',during.advice,'\n   status:',during.diag);
 await p.waitForTimeout(UNTIL);
 console.log('memory back: codes/s',await rate(10));
 await p.waitForTimeout(9000); console.log('   advice:',(await ui()).advice);
 await inWorkers('fmt=false;');
 console.log('bitmap fallback route: codes/s',await rate(10));
 await p.click('#diagCopy').catch(()=>{}); console.log('--- diagnostics ---\n'+await p.evaluate(()=>document.getElementById('diagOut').textContent));
 console.log('page errors:',errs.slice(0,3).join(' / ')||'none');
 await br.close(); srv.close(); })();
