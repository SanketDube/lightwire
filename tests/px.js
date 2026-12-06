/* Capture-card pixel frames: codec tests (Node, no browser).
   1. Reed-Solomon: every pattern of up to t byte errors is corrected; beyond
      t the decoder reports failure (or, rarely, miscorrects -- the band CRC
      catches those).
   2. Frames: real LT packets painted into a 1920x1080 luma frame, put through
      what a GPU + capture card can do to it, then located, read and decoded.
      Every band that decodes must carry exactly the packet that was sent.
   Usage: node px.js */
const LW = require("../src/core.js");
const PX = LW.PX;
let fails = 0;
const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL " + m); } };
let rs = 12345;
const rnd = () => { rs ^= rs << 13; rs ^= rs >>> 17; rs ^= rs << 5; return (rs >>> 0) / 4294967296; };

/* ---- 1. Reed-Solomon ---- */
for (const nsym of [8, 16, 32]) {
  const t = nsym / 2, k = 255 - nsym;
  let corrected = 0, detected = 0, miscorrected = 0, trials = 0;
  for (let trial = 0; trial < 300; trial++) {
    const cw = new Uint8Array(255);
    for (let i = 0; i < k; i++) cw[i] = (rnd() * 256) | 0;
    PX.rsEncode(cw, 0, k, nsym);
    ok(PX.rsDecode(cw.slice(), 0, 255, nsym) === 0, "clean codeword reports errors (nsym " + nsym + ")");
    const ne = (trial % (t + 4)) + 1, bad = cw.slice(), where = new Set();
    while (where.size < ne) where.add((rnd() * 255) | 0);
    for (const p of where) bad[p] ^= 1 + ((rnd() * 255) | 0);
    const r = PX.rsDecode(bad, 0, 255, nsym), same = bad.every((v, i) => v === cw[i]);
    trials++;
    if (ne <= t) { ok(r === ne && same, `nsym ${nsym}: ${ne} errors not corrected (r=${r})`); if (r === ne && same) corrected++; }
    else if (r < 0) detected++; else if (!same) miscorrected++;
  }
  console.log(`RS(255,${k}) t=${t}: ${corrected} corrected within t; beyond t ${detected} detected, ${miscorrected} miscorrected (caught by the band CRC)`);
}

/* ---- 2. frames ---- */
const W = 1920, H = 1080;
function makeFrame(lay, seq, packets, mode) {
  const Y = PX.makeTemplate(lay, mode === 1);
  PX.paintHeader(Y, W, PX.headerBytes({ W, H, c: lay.c, b: lay.b, nsym: lay.nsym, nb: lay.nb, mode: mode || 0, rung: 0, seq }));
  const coded = new Uint8Array(lay.coded), msg = new Uint8Array(lay.msgMax);
  for (let band = 0; band < lay.nb; band++) {
    const pk = mode === 1 ? PX.testPacket(lay, seq, band) : packets[band];
    PX.encodeBand(lay, PX.buildMessage(seq, band, pk, msg), band, coded);
    PX.paintBand(Y, lay, band, coded);
  }
  return Y;
}
const clamp = v => v < 0 ? 0 : v > 255 ? 255 : v;
const D = {
  limited: Y => Y.map(v => Math.round(16 + v * 219 / 255)),
  noise: s => Y => { const o = new Uint8Array(Y.length); for (let i = 0; i < Y.length; i++) { const g = (rnd() + rnd() + rnd() - 1.5) * 2 * s; o[i] = clamp(Math.round(Y[i] + g)); } return o; },
  sharpen: Y => { const o = new Uint8Array(Y.length); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = y * W + x, l = Y[i - (x > 0)], r = Y[i + (x < W - 1)]; o[i] = clamp(Math.round(1.445 * Y[i] - 0.224 * l - 0.224 * r)); } return o; },
  shift: (dx, dy) => Y => { const o = new Uint8Array(Y.length).fill(16); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const sx = x - dx, sy = y - dy; if (sx >= 0 && sy >= 0 && sx < W && sy < H) o[y * W + x] = Y[sy * W + sx]; } return o; },
  scale: f => Y => { const o = new Uint8Array(Y.length); const cx = W / 2, cy = H / 2; for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const sx = Math.round(cx + (x - cx) / f), sy = Math.round(cy + (y - cy) / f); o[y * W + x] = (sx >= 0 && sy >= 0 && sx < W && sy < H) ? Y[sy * W + sx] : 16; } return o; },
  blur: Y => { const o = new Uint8Array(Y.length); for (let i = 0; i < Y.length; i++) { const x = i % W; o[i] = (Y[i - (x > 0)] + 2 * Y[i] + Y[i + (x < W - 1)]) >> 2; } return o; },
};
function run(name, c, b, nsym, chain, want) {
  const nb = PX.bandsFor(W, H, c, b, nsym, 16384), lay = PX.layout(W, H, c, b, nsym, nb);
  const container = new Uint8Array(4 << 20); for (let i = 0; i < container.length; i++) container[i] = (i * 2654435761) >>> 24;
  const bs = Math.min(lay.bsMax, 65535), enc = LW.makeEncoder(container, bs, 0x1234, 0, 2);
  const packets = []; for (let i = 0; i < nb; i++) packets.push(enc.frame(100 + i));
  let Y = makeFrame(lay, 7, packets, 0);
  for (const f of chain) Y = f(Y);
  const st = {}, t0 = Date.now(), res = PX.decodeFrame(Y, W, H, W, st, { stats: true }), ms = Date.now() - t0;
  let good = 0, wrong = 0, fixed = 0;
  if (res.ok) for (const br of res.bands) { fixed += br.fixed || 0; if (br.ok) { if (Buffer.from(br.packet).equals(Buffer.from(packets[br.band]))) good++; else wrong++; } }
  const off = res.geo ? res.geo.off.map(o => o.map(v => v.toFixed(2)).join(",")).join(" ") : "-";
  console.log(`${c}x${c} ${b}b RS${nsym} ${name.padEnd(28)} bands ${good}/${nb} (bs ${bs}, ${(nb * bs / 1024).toFixed(0)} KB/frame) RS-fixed ${fixed} bytes, ${ms} ms, offsets ${off}${res.ok ? "" : " why=" + res.why}`);
  ok(wrong === 0, name + ": a band decoded to the wrong packet");
  if (want === "all") ok(good === nb, `${c}x${c}/${b}b ${name}: expected every band`);
  return good / nb;
}
for (const [c, b] of [[2, 2], [2, 1], [3, 2], [4, 2], [4, 1]]) {
  run("clean", c, b, 16, [], "all");
  run("limited range", c, b, 16, [D.limited], "all");
  run("limited + noise 2", c, b, 16, [D.limited, D.noise(2)], "all");
  run("sharpen (MS2130-like)", c, b, 16, [D.sharpen], "all");
  run("limited+sharpen+noise 3", c, b, 16, [D.limited, D.sharpen, D.noise(3)], "all");
  run("shift +3,-2", c, b, 16, [D.shift(3, -2)], "all");
}
run("scale 1.002", 3, 2, 16, [D.scale(1.002)], "all");
run("scale 1.002", 2, 2, 16, [D.scale(1.002)]);
run("blur [1 2 1]", 2, 2, 16, [D.blur]);
run("blur [1 2 1]", 3, 2, 16, [D.blur]);
/* torn: top half of one frame, bottom of the next -- only the bands across the tear may be lost */
{
  const c = 2, b = 2, nsym = 16, nb = PX.bandsFor(W, H, c, b, nsym, 16384), lay = PX.layout(W, H, c, b, nsym, nb);
  const A = makeFrame(lay, 1, null, 1), B = makeFrame(lay, 2, null, 1), T = new Uint8Array(A.length);
  T.set(A.subarray(0, 540 * W)); T.set(B.subarray(540 * W), 540 * W);
  const res = PX.decodeFrame(T, W, H, W, {}, { stats: true });
  const okb = res.bands.filter(x => x.ok).length, torn = res.bands.filter(x => x.ok && x.torn).length;
  console.log(`torn frame (2x2 2b, test mode): ${okb}/${nb} bands decode, ${torn} of them from the second frame`);
  ok(okb >= nb - 1, "torn frame lost more than the band across the tear");
}
/* raw error count in test mode */
{
  const c = 2, b = 2, nb = PX.bandsFor(W, H, c, b, 16, 16384), lay = PX.layout(W, H, c, b, 16, nb);
  const Y = D.noise(40)(makeFrame(lay, 9, null, 1));
  const res = PX.decodeFrame(Y, W, H, W, {}, { stats: true });
  const be = res.bands.reduce((a, x) => a + (x.byteErr || 0), 0), by = res.bands.reduce((a, x) => a + (x.bytes || 0), 0);
  console.log(`test mode, heavy noise σ40: raw byte error rate ${(be / by * 100).toFixed(3)}%, ${res.bands.filter(x => x.ok).length}/${nb} bands still decode`);
  ok(be > 0, "test mode did not count raw errors under heavy noise");
}
console.log(fails ? fails + " FAILURE(S)" : "ALL PASS");
process.exit(fails ? 1 : 0);
