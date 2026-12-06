/* Lightwire size-limit test: the fountain code at the sizes the app accepts.

   The app lets a transfer go up to 2 GB (SIZE_CAP). This sends 1 GB and 2 GB
   through the shipped encoder and decoder with 30% of codes dropped at random,
   then checks every block and the CRC-32 of the whole payload. A small-code case
   (300 B per code, ~1.8 million blocks) checks the decoder's bookkeeping, which
   grows with the number of blocks, not the bytes.

   It also records what the receiver will need: decoder memory, decode time,
   and the longest single push (how long one code can hold the page).

   Usage:   node --max-old-space-size=7000 cap.js [lightwire.html] [quick]   (default ../dist/lightwire.html)
   Needs ~5 GB of free RAM for the 2 GB case. "quick" runs 64 MB cases only. */
const loadCore = require("./lwcore");
const LW = loadCore(process.argv[2] || require("path").join(__dirname, "..", "dist", "lightwire.html"));
const QUICK = process.argv[3] === "quick";
const MB = 1048576;

const CASES = QUICK
  ? [[64 * MB, 2700], [64 * MB, 300]]
  : [[1024 * MB, 2700], [2048 * MB, 2700], [512 * MB, 300]];

let failures = 0;
function check(cond, msg) { if (!cond) { failures++; console.log("  FAIL " + msg); } }

for (const [L, bs] of CASES) {
  /* incompressible pseudo-random payload, generated in place */
  const cont = new Uint8Array(L);
  let x = 0x9E3779B9;
  for (let i = 0; i < L; i += 4) { x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
    cont[i] = x; cont[i + 1] = x >> 8; cont[i + 2] = x >> 16; cont[i + 3] = x >> 24; }
  const want = LW.crc32(cont);
  const rss0 = process.memoryUsage().rss;

  const session = 0xABCD1234;
  const enc = LW.makeEncoder(cont, bs, session, 0);
  const dec = LW.makeDecoder(session, L, bs);
  let seed = 1 + Math.floor(Math.random() * 0x3FFFFFFF), got = 0, worst = 0, peak = rss0, r = 7;
  const lost = () => { r ^= r << 13; r ^= r >>> 17; r ^= r << 5; return (r >>> 0) / 4294967296 < 0.3; };
  const t0 = Date.now();
  while (!dec.isDone() && got < enc.K * 2) {
    const f = enc.frame(seed++);
    if (lost()) continue;
    const a = performance.now(); dec.push(f); const dt = performance.now() - a;
    if (dt > worst) worst = dt;
    if (++got % 25000 === 0) peak = Math.max(peak, process.memoryUsage().rss);
  }
  const secs = (Date.now() - t0) / 1000;
  peak = Math.max(peak, process.memoryUsage().rss);

  const label = (L / MB) + " MB, " + bs + " B codes, K=" + enc.K;
  check(dec.isDone(), label + ": decoder never finished");
  if (dec.isDone()) {
    let c = 0xFFFFFFFF, bad = 0;
    for (let i = 0; i < enc.K; i++) {
      const p = dec.partAt(i), o = i * bs;
      for (let j = 0; j < p.length; j += 61) if (p[j] !== cont[o + j]) { bad++; break; }
      c = LW.crc32Update(c, p);
    }
    check(bad === 0, label + ": " + bad + " blocks differ");
    check(((c ^ 0xFFFFFFFF) >>> 0) === want, label + ": CRC-32 differs");
    check(got / enc.K < 1.15, label + ": needed " + (got / enc.K).toFixed(3) + "x K codes (expected < 1.15x)");
  }
  const decMem = (peak - rss0) / MB;
  console.log(label + ": " + (got / enc.K).toFixed(3) + "x K codes, decode " + secs.toFixed(0) +
    " s, longest push " + worst.toFixed(0) + " ms, decoder memory ~" + decMem.toFixed(0) +
    " MB (" + (decMem / (L / MB)).toFixed(2) + "x the file)");
  dec.release();
}
console.log(failures ? failures + " FAILURE(S)" : "ALL PASS");
process.exit(failures ? 1 : 0);
