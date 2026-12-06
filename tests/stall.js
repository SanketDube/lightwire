// Read-loop stall test: after 20 s of good reading, make one stage of the receiver's
// read loop stop answering (as a camera driver can), and check whether reading resumes.
//   track  : the cloned camera track's reader stops delivering frames (preview keeps going)
//   bitmap : createImageBitmap on camera frames never settles (two calls)
//            (since 2026.12.06.4 camera frames go to the decode workers as they are, so
//            this only exercises browsers without that route; a worker whose frame copy
//            never settles is the same as a silent worker: see hang.js recv mute)
const {chromium}=require(process.env.PLAYWRIGHT_PATH||'playwright-core');
const serve=require('./serve');
const [page_,MODE]=[process.argv[2]||'test-copy.html',process.argv[3]||'track'];
const inject=`(()=>{ const MODE='${MODE}', T0=Date.now();
 if(MODE==='track'){ const Orig=window.MediaStreamTrackProcessor; let n=0;
   window.MediaStreamTrackProcessor=function(o){ const p=new Orig(o), first=(n++===0), rd=p.readable.getReader();
     const fake={read(){ if(first&&Date.now()-T0>20000) return new Promise(()=>{}); return rd.read(); }, cancel(){ return rd.cancel(); }, releaseLock(){}};
     return {readable:{getReader(){ return fake; }}}; }; }
 if(MODE==='bitmap'){ const Orig=window.createImageBitmap; let hung=0;
   window.createImageBitmap=function(src){ if(typeof VideoFrame!=='undefined'&&src instanceof VideoFrame&&Date.now()-T0>20000&&hung<2){ hung++; return new Promise(()=>{}); } return Orig.apply(this,arguments); }; }
})();`;
(async()=>{
 const srv=await serve(process.env.LW_DIR?require('path').resolve(process.env.LW_DIR):require('path').join(__dirname,'..','src'),8160);
 const br=await chromium.launch({executablePath:process.env.CHROME_PATH||undefined,channel:process.env.CHROME_PATH?undefined:'chrome',args:['--no-sandbox','--disable-dev-shm-usage']});
 const ctx=await br.newContext({viewport:{width:1100,height:900}});
 await ctx.addInitScript('window.__FAKECAM={mb:20,bs:1000,grid:3,fps:8,mod:3};'); await ctx.addInitScript({path:require('path').join(__dirname,'fakecam.js')}); await ctx.addInitScript(inject);
 const p=await ctx.newPage(); p.on('dialog',d=>d.accept());
 await p.goto('http://127.0.0.1:8160/'+page_); await p.click('#tabRecv'); await p.click('#startCam');
 let last=0, row=[];
 for(let i=0;i<12;i++){ await p.waitForTimeout(5000);
   const s=await p.evaluate(()=>({read:+document.getElementById('rRead').textContent||0,diag:(document.getElementById('rDiag')||{}).textContent||''}));
   row.push(((s.read-last)/5).toFixed(0)); last=s.read;
   if(i===11) console.log(`${page_} [${MODE}] codes/s every 5 s: ${row.join(' ')}\n   diag: ${s.diag}`); }
 await br.close(); srv.close();
})();
