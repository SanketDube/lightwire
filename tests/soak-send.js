// Sender long-run: real file, real sender page, Ludicrous preset. Fails if the code stream stops.
const {chromium}=require(process.env.PLAYWRIGHT_PATH||'playwright-core');
const serve=require('./serve'),fs=require('fs');
const [page_,MB,MIN]=[process.argv[2]||'test-copy.html',+(process.argv[3]||300),+(process.argv[4]||10)];
(async()=>{
 const f=require('path').join(require('os').tmpdir(),'lw-soak-'+MB+'MB.bin');
 if(!fs.existsSync(f)||fs.statSync(f).size!==MB*1048576){const fd=fs.openSync(f,'w');const b=Buffer.alloc(1<<20);for(let i=0;i<MB;i++){require('crypto').randomFillSync(b);fs.writeSync(fd,b);}fs.closeSync(fd);}
 const srv=await serve(process.env.LW_DIR?require('path').resolve(process.env.LW_DIR):require('path').join(__dirname,'..','src'),8131);
 const br=await chromium.launch({executablePath:process.env.CHROME_PATH||undefined,channel:process.env.CHROME_PATH?undefined:'chrome',args:['--no-sandbox','--disable-dev-shm-usage','--autoplay-policy=no-user-gesture-required']});
 const p=await br.newPage({viewport:{width:1280,height:900}});
 const errs=[];p.on('pageerror',e=>errs.push(e.message));p.on('console',m=>{if(m.type()==='error')errs.push(m.text())});
 p.on('dialog',d=>{console.log('DIALOG',d.message().slice(0,120));d.accept();});
 await p.goto('http://127.0.0.1:8131/'+page_);
 await p.click('#pLudicrous').catch(()=>{});
 await p.setInputFiles('#file',f);
 const t0=Date.now();let last=-1,lastMove=Date.now(),stalls=0,maxStall=0;
 while(Date.now()-t0<MIN*60000){
   await p.waitForTimeout(5000);
   const s=await p.evaluate(()=>({...window.__st(),q:window.__q(),w:window.__workers(),k:document.getElementById('sK')?.textContent,note:(document.getElementById('dropStatus')||{}).textContent}));
   const nw=p.workers().length;
   if(s.sent!==last){ if(last>=0){const st=(Date.now()-lastMove)/1000; if(st>maxStall)maxStall=st;} last=s.sent; lastMove=Date.now(); }
   const stuck=(Date.now()-lastMove)/1000;
   if(stuck>=15&&!s._r){stalls++;}
   console.log(`${((Date.now()-t0)/60000).toFixed(1)}m sent=${s.sent} q=${s.q} pending=${s.pend} hold=${s.hold} active=${s.active} workers=${s.w} liveWorkers=${nw} stuckFor=${stuck.toFixed(0)}s`);
   if(stuck>=60){console.log('STALL: code stream has not moved for 60 s');break;}
 }
 console.log('errors:',errs.slice(0,5));
 await br.close();srv.close();
})();
