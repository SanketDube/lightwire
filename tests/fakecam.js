// Injected before the page loads: replaces the camera with a canvas stream of real Lightwire codes.
(()=>{
 const CFG=window.__FAKECAM||{mb:200,bs:1000,grid:3,fps:8,mod:3};
 let canvas=null, started=false;
 function start(){
  if(started) return; started=true;
  canvas=document.createElement('canvas'); canvas.width=CFG.w||1280; canvas.height=CFG.h||720;
  const g=canvas.getContext('2d'); g.fillStyle='#fff'; g.fillRect(0,0,canvas.width,canvas.height);
  const lib=document.getElementById('libsrc').textContent;
  const tail=`
   var L=${Math.round(CFG.mb*1048576)},BS=${CFG.bs},GC=${CFG.cols||CFG.grid},GR=${CFG.rows||CFG.grid},MOD=${CFG.mod},FPS=${CFG.fps},W=${CFG.w||1280},H=${CFG.h||720};
   var cont=new Uint8Array(L); var x=12345; for(var i=0;i<L;i+=4){x^=x<<13;x^=x>>>17;x^=x<<5;cont[i]=x;cont[i+1]=x>>8;cont[i+2]=x>>16;cont[i+3]=x>>24;}
   var enc=LW.makeEncoder(cont,BS,0x5EED0001,0,2), seed=1000, oc=new OffscreenCanvas(W,H), cx=oc.getContext('2d');
   postMessage({K:enc.K});
   function frame(){ var t0=Date.now(); cx.fillStyle='#fff'; cx.fillRect(0,0,W,H);
     var cw=Math.floor(W/GC), ch=Math.floor(H/GR);
     for(var r=0;r<GR;r++)for(var c=0;c<GC;c++){
       var q=qrcode(0,'L'); q.addData(LW.base45Encode(enc.frame(seed++)),'Alphanumeric'); q.make();
       var n=q.getModuleCount(), m=Math.max(1,Math.min(MOD,Math.floor(Math.min(cw,ch)/(n+8)))), ox=c*cw+(cw-n*m)/2|0, oy=r*ch+(ch-n*m)/2|0;
       cx.fillStyle='#000'; for(var y=0;y<n;y++)for(var xx=0;xx<n;xx++) if(q.isDark(y,xx)) cx.fillRect(ox+xx*m,oy+y*m,m,m);
     }
     var bm=oc.transferToImageBitmap(); postMessage({bm:bm,seed:seed},[bm]);
     setTimeout(frame,Math.max(0,1000/FPS-(Date.now()-t0)));
   }
   frame();`;
  const w=new Worker(URL.createObjectURL(new Blob([lib+'\n'+tail],{type:'text/javascript'})));
  window.__fake={K:0,frames:0,seed:0};
  /* a real camera delivers frames at its own rate whether the picture changed or not */
  if(CFG.camfps) setInterval(()=>{ const d=g.getImageData(0,0,1,1); g.putImageData(d,0,0); },1000/CFG.camfps);
  w.onmessage=e=>{ if(e.data.K){window.__fake.K=e.data.K;return;} g.drawImage(e.data.bm,0,0); e.data.bm.close(); window.__fake.frames++; window.__fake.seed=e.data.seed; };
 }
 const md=navigator.mediaDevices||(navigator.mediaDevices={});
 md.getUserMedia=async()=>{ start(); return canvas.captureStream(30); };
 md.enumerateDevices=async()=>[{kind:'videoinput',deviceId:'fake',label:'Fake camera',groupId:'f'}];
})();
