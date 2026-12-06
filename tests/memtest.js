/* Receiver memory test: a full transfer of N MB pushed into the REAL receiver page
   (decoder, resume store in IndexedDB, final CRC/SHA-256 check and file assembly),
   measuring Chrome's total memory (all its processes) throughout.
   The sender side is simulated in Node and never holds the file: blocks are
   generated on demand from their position, so only Chrome's memory is measured. */
const {chromium}=require(process.env.PLAYWRIGHT_PATH||'playwright-core');
const serve=require('./serve'),fs=require('fs'),crypto=require('crypto');
const [page_,MB,BS]=[process.argv[2]||'test-copy.html',+process.argv[3],+(process.argv[4]||2700)];
let core=fs.readFileSync(require('path').join(process.env.LW_DIR?require('path').resolve(process.env.LW_DIR):require('path').join(__dirname,'..','src'),page_),'utf8').match(/<script type="text\/plain" id="libsrc">([\s\S]*?)<\/script>/)[1].replace('return {sha256Init:','return {pickIndices:pickIndices,solitonTable:solitonTable,sha256Init:');
const LW=new Function(core+';return LW;')();
const N=MB*1048576, PG=4096;
function page(i){ const b=new Uint8Array(PG); let x=(i*2654435761+1)>>>0||1; for(let k=0;k<PG;k+=4){x^=x<<13;x^=x>>>17;x^=x<<5;b[k]=x;b[k+1]=x>>8;b[k+2]=x>>16;b[k+3]=x>>24;} return b; }
function fileRange(o,n,out,at){ while(n>0){ const p=Math.floor(o/PG),off=o%PG,t=Math.min(PG-off,n); out.set(page(p).subarray(off,off+t),at); o+=t;at+=t;n-=t; } }
// container header (as buildContainer): 4-byte meta length + meta JSON, then the file
let crc=0xFFFFFFFF; const sha=crypto.createHash('sha256');
for(let o=0;o<N;o+=1<<20){ const n=Math.min(1<<20,N-o),b=new Uint8Array(n); fileRange(o,n,b,0); crc=LW.crc32Update(crc,b); sha.update(b); }
const meta0={n:'memtest.bin',t:'application/octet-stream',s:N,c:(crc^0xFFFFFFFF)>>>0,h:sha.digest('hex')};
const meta=new TextEncoder().encode(JSON.stringify(meta0));
const H=4+meta.length, hdr=new Uint8Array(H); hdr[0]=meta.length>>>24;hdr[1]=meta.length>>>16;hdr[2]=meta.length>>>8;hdr[3]=meta.length; hdr.set(meta,4);
const L=H+N, K=Math.ceil(L/BS), cum=LW.solitonTable(K), SID=0x7E57AB1E;
function block(i,out){ out.fill(0); let o=i*BS,n=Math.min(BS,L-o),at=0;
  if(o<H){ const t=Math.min(H-o,n); out.set(hdr.subarray(o,o+t),0); at=t; o+=t; n-=t; }
  if(n>0) fileRange(o-H,n,out,at); }
const tmp=new Uint8Array(BS);
function frame(seed){ const idx=LW.pickIndices(seed,K,cum), f=new Uint8Array(16+BS);
  f[0]=2; f[1]=SID>>>24;f[2]=SID>>>16;f[3]=SID>>>8;f[4]=SID; f[5]=L>>>24;f[6]=L>>>16;f[7]=L>>>8;f[8]=L; f[9]=BS>>8;f[10]=BS&255;
  f[11]=seed>>>24;f[12]=seed>>>16;f[13]=seed>>>8;f[14]=seed; f[15]=0; const p=f.subarray(16);
  for(const i of idx){ block(i,tmp); for(let j=0;j<BS;j++) p[j]^=tmp[j]; } return LW.base45Encode(f); }
(async()=>{
  const srv=await serve(process.env.LW_DIR?require('path').resolve(process.env.LW_DIR):require('path').join(__dirname,'..','src'),8140);
  const br=await chromium.launch({downloadsPath:require('os').tmpdir(),executablePath:process.env.CHROME_PATH||undefined,channel:process.env.CHROME_PATH?undefined:'chrome',args:['--no-sandbox','--disable-dev-shm-usage']});
  const bcdp=await br.newBrowserCDPSession();
  const byType={};
  async function chromeMB(){ const {processInfo}=await bcdp.send('SystemInfo.getProcessInfo'); let kb=0; const now={};
    for(const pi of processInfo){ try{ const m=fs.readFileSync('/proc/'+pi.id+'/status','utf8').match(/VmRSS:\s+(\d+)/); if(m){ kb+=+m[1]; now[pi.type]=(now[pi.type]||0)+ +m[1]/1024; } }catch(e){} }
    for(const t in now) byType[t]=Math.max(byType[t]||0,now[t]|0); return kb/1024; }
  const p=await br.newPage({acceptDownloads:true}); const errs=[]; p.on('pageerror',e=>errs.push(e.message)); p.on('dialog',d=>d.accept());
  await p.goto('http://127.0.0.1:8140/'+page_); await p.click('#tabRecv');
  if(process.env.MEM_LIMIT) await p.evaluate(LIM=>{ for(const n of ['Uint8Array','Uint32Array','Int32Array','Uint8ClampedArray','ArrayBuffer']){ const T=window[n];
      window[n]=new Proxy(T,{construct(t,a,nt){ const b=typeof a[0]==='number'?a[0]*(t.BYTES_PER_ELEMENT||1):0; if(b>=LIM){ window.__refused=(window.__refused||0)+1; window.__refusedMax=Math.max(window.__refusedMax||0,b); throw new RangeError('Array buffer allocation failed'); } return Reflect.construct(t,a,nt); }}); } },+process.env.MEM_LIMIT);
  if(process.env.NO_RESUME) await p.evaluate(()=>{ window.__rs().ok=false; });
  const pcdp=await p.context().newCDPSession(p); await pcdp.send('Performance.enable'); let heapPeak=0;
  const base=await chromeMB(); let peak=base, seed=1, t0=Date.now(), lastS=0;
  for(;;){
    const batch=[]; for(let i=0;i<400;i++) batch.push(frame(seed++));
    const done=await p.evaluate(b=>{ for(const t of b) window.__feed(t,0); const d=window.__dec(); return d&&d.isDone(); },batch);
    if(Date.now()-lastS>3000){ lastS=Date.now(); if(process.env.GC_EVERY){ await pcdp.send('HeapProfiler.collectGarbage').catch(async()=>{await pcdp.send('HeapProfiler.enable');}); } peak=Math.max(peak,await chromeMB()); const mm=(await pcdp.send('Performance.getMetrics')).metrics.find(x=>x.name==='JSHeapUsedSize'); heapPeak=Math.max(heapPeak,mm.value/1048576|0); }
    if(done) break;
    if(seed>K*1.6){ console.log('decoder did not finish'); break; }
  }
  const tDec=(Date.now()-t0)/1000;
  if(process.env.GC_CHECK){ const hb=(await pcdp.send('Performance.getMetrics')).metrics.find(x=>x.name==='JSHeapUsedSize').value/1048576|0; const rb=await chromeMB();
    await pcdp.send('HeapProfiler.enable'); await pcdp.send('HeapProfiler.collectGarbage'); await p.waitForTimeout(1500);
    const ha=(await pcdp.send('Performance.getMetrics')).metrics.find(x=>x.name==='JSHeapUsedSize').value/1048576|0; const ra=await chromeMB();
    console.log('  at decode end: JS heap',hb,'MB -> after forced GC',ha,'MB; Chrome total',rb|0,'->',ra|0,'MB'); } let peakCheck=peak;
  const t1=Date.now(); let state='';
  while(Date.now()-t1<20*60000){ await p.waitForTimeout(2000); peakCheck=Math.max(peakCheck,await chromeMB());
    state=await p.evaluate(()=>{ const c=document.getElementById('donePanel').classList; return c.contains('done')?'done':c.contains('fail')?'fail':''; }); if(state) break; }
  const msg=await p.evaluate(()=>document.getElementById('doneMsg').textContent.slice(0,140));
  console.log(`${MB} MB @ ${BS} B/code (K=${K}): Chrome baseline ${base|0} MB, peak while receiving ${peak|0} MB, peak during check/assembly ${peakCheck|0} MB` +
    ` -> ${(((peakCheck-base))/MB).toFixed(2)}x the file | codes ${seed-1} (${((seed-1)/K).toFixed(3)}x K) | receive ${tDec|0}s check ${((Date.now()-t1)/1000)|0}s | result: ${state||'TIMEOUT'} "${msg}"`);
  if(process.env.MEM_LIMIT) console.log('  refused allocations:',await p.evaluate(()=>window.__refused||0),'largest refused',await p.evaluate(()=>((window.__refusedMax||0)/1048576).toFixed(1)),'MB; status:',await p.evaluate(()=>((document.getElementById('rDiag')||{}).textContent||'').slice(-110)));
  console.log('  peak by process type (MB):',JSON.stringify(byType),'page JS heap peak',heapPeak,'MB',process.env.NO_RESUME?'(resume store OFF)':'');
  if(process.env.SAVE&&state==='done'){
    /* press Save like a user; the download must arrive whole, named, and the link must stay usable */
    const dlP=p.waitForEvent('download',{timeout:120000});
    await p.click('#save');
    const dl=await dlP;
    await p.waitForTimeout(5000);
    const alive=await p.evaluate(async()=>{ const r=window.__result&&window.__result(); const u=r&&r.url; if(!u) return 'no link kept (released)'; try{ const b=await (await fetch(u)).blob(); return 'still usable after 5 s ('+b.size+' bytes)'; }catch(e){ return 'released: '+e.message; } });
    const out=require('path').join(require('os').tmpdir(),'lw-saved-'+Date.now()); await dl.saveAs(out);
    const st=fs.statSync(out), h=crypto.createHash('sha256').update(fs.readFileSync(out)).digest('hex');
    console.log('  save: name "'+dl.suggestedFilename()+'", '+st.size+' bytes, sha256 '+(h===meta0.h?'matches':'DIFFERS')+'; link '+alive+(await dl.failure()?' FAILURE '+(await dl.failure()):''));
    fs.unlinkSync(out);
  }
  if(errs.length) console.log('page errors:',errs.slice(0,3));
  await br.close(); srv.close();
})();
