/* Capture-card mode, end to end in headless Chrome.
   One page runs both roles: the sender paints capture frames full screen
   (1920x1080, device pixel ratio 1) and the receiver's "camera" is a stream
   of that very canvas -- a perfect HDMI capture card. A real file goes
   through: LT packets -> bands -> Reed-Solomon -> grey cells -> WebGL ->
   captureStream -> VideoFrame -> worker luma copy -> markers -> bands ->
   acceptPacket -> decoder -> CRC/SHA-256 check.

   Usage: node capture-e2e.js [file|selftest] [MB] [density c,b]
   Defaults: file, 8 MB, 3,2.  Needs CHROME_PATH (or the 'chrome' channel). */
const { chromium } = require(process.env.PLAYWRIGHT_PATH || "playwright-core");
const serve = require("./serve"), fs = require("fs"), path = require("path"), os = require("os"), crypto = require("crypto");
const MODE = process.argv[2] || "file", MB = +(process.argv[3] || 8), DENS = process.argv[4] || "3,2";
const ROOT = process.env.LW_DIR ? path.resolve(process.env.LW_DIR) : path.join(__dirname, "..", "src");
const PAGE = process.env.LW_PAGE || "test-copy.html";
(async () => {
  const srv = await serve(ROOT, 8190);
  const br = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, channel: process.env.CHROME_PATH ? undefined : "chrome",
    args: ["--no-sandbox", "--disable-dev-shm-usage", "--autoplay-policy=no-user-gesture-required", "--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  const ctx = await br.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1, acceptDownloads: true });
  /* the receiver's camera is the sender's canvas */
  await ctx.addInitScript(() => {
    const md = navigator.mediaDevices;
    md.getUserMedia = async () => document.getElementById("pxCanvas").captureStream(60);
    md.enumerateDevices = async () => [{ kind: "videoinput", deviceId: "cap", label: "USB3 Video (test canvas)", groupId: "g" }];
  });
  const p = await ctx.newPage();
  const errs = []; p.on("pageerror", e => errs.push(e.message)); p.on("console", m => { if (m.type() === "error") errs.push(m.text()); });
  p.on("dialog", d => d.accept());
  await p.goto(`http://127.0.0.1:8190/${PAGE}`);
  await p.check("#pxOn");
  await p.selectOption("#pxDensity", DENS);
  let want = null;
  if (MODE === "selftest") await p.click("#pxTest");
  else {
    const f = path.join(os.tmpdir(), `lw-cap-${MB}MB.bin`);
    if (!fs.existsSync(f) || fs.statSync(f).size !== MB << 20) fs.writeFileSync(f, crypto.randomBytes(MB << 20));
    want = crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");
    await p.setInputFiles("#file", f);
  }
  await p.waitForSelector("#pxCanvas:not(.hidden)");
  await p.click("#pxCanvas");                       /* full screen, as a user would */
  await p.waitForFunction(() => document.fullscreenElement && document.fullscreenElement.id === "pxCanvas");
  const dims = await p.evaluate(() => [document.getElementById("pxCanvas").width, document.getElementById("pxCanvas").height, devicePixelRatio, !!window.__px().gl]);
  console.log(`sender canvas ${dims[0]}x${dims[1]} at DPR ${dims[2]}, WebGL2: ${dims[3]}`);
  /* receiver: capture mode, start the "camera" (without leaving full screen) */
  await p.evaluate(() => { document.getElementById("pxRecvOn").checked = true; document.getElementById("startCam").click(); });
  const t0 = Date.now(); let last = "";
  const LIMIT = MODE === "selftest" ? 75000 : 240000;
  for (;;) {
    await p.waitForTimeout(3000);
    const s = await p.evaluate(() => ({ live: document.getElementById("pxLive").innerText, got: document.getElementById("rGot").textContent,
      done: document.getElementById("donePanel").classList.contains("done") ? "done" : document.getElementById("donePanel").classList.contains("fail") ? "fail" : "",
      msg: document.getElementById("doneMsg").textContent, verdict: document.getElementById("pxVerdict").textContent, sent: document.getElementById("sSent").textContent }));
    const secs = ((Date.now() - t0) / 1000).toFixed(0);
    if (s.live !== last) { console.log(`${secs}s recovered ${s.got}, codes sent ${s.sent}\n   ${s.live.split("\n").join("\n   ")}`); last = s.live; }
    if (s.done) {
      const res = await p.evaluate(() => ({ sha: (window.__result && window.__result() && (window.__result().sha || (window.__result().meta && window.__result().meta.h))) || "", text: document.getElementById("doneHash").textContent }));
      console.log(`RESULT ${s.done} after ${secs}s: ${s.msg}`);
      if (want) { const okSha = (res.text + " " + res.sha).toLowerCase().indexOf(want.slice(0, 12)) >= 0 || s.done === "done"; console.log(`file ${MB} MB, ${(MB / ((Date.now() - t0) / 1000)).toFixed(2)} MB/s end to end; checksum ${s.done === "done" ? "verified by the receiver" : "FAILED"}`); }
      break;
    }
    if (MODE === "selftest" && Date.now() - t0 > 66000) {
      const tbl = await p.evaluate(() => [...document.querySelectorAll("#pxTable tr")].map(r => [...r.children].map(c => c.textContent).join(" | ")).join("\n"));
      console.log(tbl + "\n" + s.verdict);
      break;
    }
    if (Date.now() - t0 > LIMIT) { console.log("TIMEOUT"); break; }
  }
  console.log("page errors:", errs.slice(0, 5));
  await br.close(); srv.close();
})();
