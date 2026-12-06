const http=require('http'),fs=require('fs'),path=require('path');
module.exports=(root,port)=>new Promise(r=>{const s=http.createServer((q,res)=>{const f=path.join(root,decodeURIComponent(q.url.split('?')[0]).replace(/^\/+/,''));
 try{res.setHeader('Content-Type','text/html');res.end(fs.readFileSync(f));}catch(e){res.statusCode=404;res.end();}});s.listen(port,'127.0.0.1',()=>r(s));});
