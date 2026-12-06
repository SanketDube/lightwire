/* ---- Decimen-free single-file core: base45 + crc32 + LT fountain codes ---- */

var B45 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:";
var B45R = (function () { var m = {}; for (var i = 0; i < 45; i++) m[B45[i]] = i; return m; })();

function base45Encode(bytes) {
  var out = "";
  var i = 0, n = bytes.length;
  for (; i + 1 < n; i += 2) {
    var v = bytes[i] * 256 + bytes[i + 1];
    var c = v % 45; v = (v - c) / 45;
    var d = v % 45; v = (v - d) / 45;
    out += B45[c] + B45[d] + B45[v];
  }
  if (i < n) {
    var v2 = bytes[i];
    var c2 = v2 % 45; var d2 = (v2 - c2) / 45;
    out += B45[c2] + B45[d2];
  }
  return out;
}

function base45Decode(str) {
  var n = str.length;
  var full = Math.floor(n / 3), rem = n % 3;
  if (rem === 1) throw new Error("bad base45 length");
  var out = new Uint8Array(full * 2 + (rem === 2 ? 1 : 0));
  var o = 0;
  for (var i = 0; i < full; i++) {
    var a = B45R[str[i * 3]], b = B45R[str[i * 3 + 1]], c = B45R[str[i * 3 + 2]];
    if (a === undefined || b === undefined || c === undefined) throw new Error("bad base45 char");
    var v = a + b * 45 + c * 2025;
    if (v > 65535) throw new Error("base45 overflow");
    out[o++] = (v >> 8) & 255; out[o++] = v & 255;
  }
  if (rem === 2) {
    var a2 = B45R[str[full * 3]], b2 = B45R[str[full * 3 + 1]];
    if (a2 === undefined || b2 === undefined) throw new Error("bad base45 char");
    var v2 = a2 + b2 * 45;
    if (v2 > 255) throw new Error("base45 overflow");
    out[o++] = v2;
  }
  return out;
}

var CRC_TABLE = (function () {
  var t = new Uint32Array(256);
  for (var n = 0; n < 256; n++) {
    var c = n;
    for (var k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();

/* Slicing-by-8 tables: same CRC-32 as before, several times faster on big files. */
var CRC8 = (function () {
  var t = new Int32Array(8 * 256);
  for (var n = 0; n < 256; n++) t[n] = CRC_TABLE[n];
  for (var k = 1; k < 8; k++) for (var m = 0; m < 256; m++) {
    var v = t[(k - 1) * 256 + m]; t[k * 256 + m] = CRC_TABLE[v & 0xFF] ^ (v >>> 8);
  }
  return t;
})();
/* state in: c (pre-inverted, start with 0xFFFFFFFF); returns new state */
function crc32Update(c, bytes) {
  var i = 0, n = bytes.length, T = CRC8;
  c = c | 0;
  for (; i + 8 <= n; i += 8) {
    var a = c ^ (bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16) | (bytes[i + 3] << 24));
    c = T[1792 + (a & 255)] ^ T[1536 + ((a >>> 8) & 255)] ^ T[1280 + ((a >>> 16) & 255)] ^ T[1024 + (a >>> 24)]
      ^ T[768 + bytes[i + 4]] ^ T[512 + bytes[i + 5]] ^ T[256 + bytes[i + 6]] ^ T[bytes[i + 7]];
  }
  for (; i < n; i++) c = T[(c ^ bytes[i]) & 255] ^ (c >>> 8);
  return c;
}
function crc32(bytes) { return (crc32Update(0xFFFFFFFF, bytes) ^ 0xFFFFFFFF) >>> 0; }
/* yield to the event loop without setTimeout's 4 ms clamp */
function yieldTask() {
  return new Promise(function (res) { var ch = new MessageChannel(); ch.port1.onmessage = function () { ch.port1.close(); res(); }; ch.port2.postMessage(0); });
}
/* Same CRC in 8 MB slices, so a 500 MB file never freezes the page. */
async function crc32Async(bytes, onProgress) {
  var c = 0xFFFFFFFF, STEP = 8 << 20;
  for (var i = 0; i < bytes.length; i += STEP) {
    c = crc32Update(c, bytes.subarray(i, Math.min(bytes.length, i + STEP)));
    if (onProgress) onProgress(Math.min(1, (i + STEP) / bytes.length));
    if (i + STEP < bytes.length) await yieldTask();
  }
  return (c ^ 0xFFFFFFFF) >>> 0;
}

/* deterministic PRNG (mulberry32) — identical on both sides */
function rng(seed) {
  var a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) >>> 0;
    var t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* robust soliton distribution -> cumulative table, computed once per K */
function solitonTable(K) {
  if (K <= 1) return [1];
  var c = 0.03, delta = 0.5;
  var R = c * Math.log(K / delta) * Math.sqrt(K);
  var pivot = Math.max(1, Math.round(K / R));
  var p = new Array(K + 1).fill(0);
  p[1] = 1 / K;
  for (var d = 2; d <= K; d++) p[d] = 1 / (d * (d - 1));
  for (var d2 = 1; d2 < pivot; d2++) p[d2] += R / (d2 * K);
  if (pivot <= K) p[pivot] += R * Math.log(R / delta) / K;
  var sum = 0;
  for (var i = 1; i <= K; i++) sum += p[i];
  var cum = new Array(K + 1);
  var acc = 0;
  for (var j = 1; j <= K; j++) { acc += p[j] / sum; cum[j] = acc; }
  cum[K] = 1;
  return cum;
}

/* pick the source-block indices for a given seed */
function pickIndices(seed, K, cum) {
  var r = rng(seed);
  var d;
  if (K <= 1) d = 1;
  else {
    var x = r(), lo = 1, hi = K;
    while (lo < hi) { var mid = (lo + hi) >> 1; if (cum[mid] < x) lo = mid + 1; else hi = mid; }
    d = lo;
  }
  if (d > K) d = K;
  var idx = [];
  var seen = new Set();
  while (idx.length < d) {
    var v = Math.floor(r() * K);
    if (v >= K) v = K - 1;
    if (!seen.has(v)) { seen.add(v); idx.push(v); }
  }
  return idx;
}

var HEADER = 16; /* ver(1) session(4) len(4) blockSize(2) seed(4) flags(1) */

var FLAG_ENC = 1, FLAG_GZ = 2;

/* Flags byte: bit0 FLAG_ENC, bit1 FLAG_GZ, bits2-3 ECC level index,
   bits 4-7 the calibration rung number (0 = an ordinary transfer).
   The rung nibble is diagnostic only -- no decoder reads it -- which is why
   adding it did not need a version bump. See docs/DECISIONS.md #16. */
function rungOf(flags) { return (flags >> 4) & 15; }
function withRung(flags, rung) { return ((flags & 0x0F) | ((rung & 15) << 4)) & 255; }

/* XOR src into dst, four bytes at a time where alignment allows. Used by the
   ENCODER only, and deliberately not by the decoder: this helper builds two
   typed-array views per call, which pays for itself over an encoder frame's
   dozen large XORs (below 64 bytes the byte loop wins even there) but was
   measured a NET LOSS in the decoder, whose cascade
   makes millions of tiny calls (6.9s -> 9.2s at K=120,000). The decoder keeps
   its plain byte loops. Measure before moving this boundary. */
function xorInto(dst, src, len) {
  var n = len;
  if (n >= 64 && (n & 3) === 0 && (dst.byteOffset & 3) === 0 && (src.byteOffset & 3) === 0) {
    var d = new Uint32Array(dst.buffer, dst.byteOffset, n >> 2);
    var s = new Uint32Array(src.buffer, src.byteOffset, n >> 2);
    for (var i = 0; i < d.length; i++) d[i] ^= s[i];
    return;
  }
  for (var k = 0; k < n; k++) dst[k] ^= src[k];
}

/* fmt: stream format byte. 2 = one file; 3 = a bundle of files (meta.f), so
   an older receiver says "different version" instead of saving the bundle
   as one meaningless file. */
function makeEncoder(container, blockSize, sessionId, flags, fmt) {
  flags = flags || 0; fmt = fmt || 2;
  var K = Math.max(1, Math.ceil(container.length / blockSize));
  /* Blocks are VIEWS into the container, not copies -- an encoder used to cost
     a second full copy of the file, in the main thread and again in every
     render worker. Only the final partial block needs real storage, for its
     zero padding. Measured on a 32 MB payload: 58 MB extra then, ~0 now. */
  /* Views are made on demand, a few per code: an array of K views costs
     ~100 bytes each, about 1 GB for a 2 GB file at 200 B per code. */
  var last = new Uint8Array(blockSize);
  last.set(container.subarray((K - 1) * blockSize));
  function blk(i) { return i === K - 1 ? last : container.subarray(i * blockSize, (i + 1) * blockSize); }
  var cum = solitonTable(K);
  return {
    K: K,
    frame: function (seed) {
      var idx = pickIndices(seed, K, cum);
      var out = new Uint8Array(HEADER + blockSize);
      out[0] = fmt;
      out[1] = (sessionId >>> 24) & 255; out[2] = (sessionId >>> 16) & 255;
      out[3] = (sessionId >>> 8) & 255; out[4] = sessionId & 255;
      var L = container.length;
      out[5] = (L >>> 24) & 255; out[6] = (L >>> 16) & 255;
      out[7] = (L >>> 8) & 255; out[8] = L & 255;
      out[9] = (blockSize >>> 8) & 255; out[10] = blockSize & 255;
      out[11] = (seed >>> 24) & 255; out[12] = (seed >>> 16) & 255;
      out[13] = (seed >>> 8) & 255; out[14] = seed & 255;
      out[15] = flags & 255;
      var p = out.subarray(HEADER);
      p.set(blk(idx[0]));
      for (var j = 1; j < idx.length; j++) xorInto(p, blk(idx[j]), blockSize);
      return out;
    }
  };
}

function parseHeader(bytes) {
  if (bytes.length < HEADER + 1 || (bytes[0] !== 2 && bytes[0] !== 3)) return null;
  return {
    session: ((bytes[1] << 24) | (bytes[2] << 16) | (bytes[3] << 8) | bytes[4]) >>> 0,
    length: ((bytes[5] << 24) | (bytes[6] << 16) | (bytes[7] << 8) | bytes[8]) >>> 0,
    blockSize: (bytes[9] << 8) | bytes[10],
    seed: ((bytes[11] << 24) | (bytes[12] << 16) | (bytes[13] << 8) | bytes[14]) >>> 0,
    flags: bytes[15]
  };
}

function makeDecoder(session, length, blockSize) {
  var K = Math.max(1, Math.ceil(length / blockSize));
  var cum = solitonTable(K);
  var bs = blockSize, words = bs % 4 === 0, W4 = bs >> 2;
  /* Memory. The receiver used to peak at ~4.2x the file (200 MB test): a typed
     array, a Set, an object and several small arrays per block cost about as
     much again as the data. Now:
     - every block (pending mix or solved) lives in a slot of a few 16 MB slabs,
       and slots of used-up mixes are recycled;
     - the bookkeeping is packed Int32 arrays: degree, slot and index range per
       pending mix, and one linked list of mixes per block index;
     - the result is read out block by block (partAt), so no second full-size
       buffer is ever built. */
  /* Slabs stay under 1 MB. A field run on Windows/Edge reached a state where the
     tab could not get ANY ArrayBuffer of 8 MB or more while 1 MB still worked;
     every 16 MB slab then failed and reading stopped. Small slabs come from the
     allocator's ordinary buckets and keep working there. */
  var SB = Math.max(1, Math.floor((768 << 10) / bs));
  var slabs = [], slabs32 = [], nextSlot = 0, freeSlots = [];
  function allocSlot() {
    if (freeSlots.length) return freeSlots.pop();
    var s = nextSlot, k = (s / SB) | 0;
    if (k === slabs.length) {   /* allocate first: a refusal leaves the decoder unchanged */
      var sl = new Uint8Array(SB * bs), w32 = words ? new Uint32Array(sl.buffer) : null;
      slabs.push(sl); slabs32.push(w32);
    }
    nextSlot++;
    return s;
  }
  function view(s) { var o = (s % SB) * bs; return slabs[(s / SB) | 0].subarray(o, o + bs); }
  function xorSlot(d, s) {   /* slot d ^= slot s */
    var kd = (d / SB) | 0, ks = (s / SB) | 0, i;
    if (words) { var A = slabs32[kd], B = slabs32[ks], od = (d % SB) * W4, os = (s % SB) * W4;
      for (i = 0; i < W4; i++) A[od + i] ^= B[os + i]; }
    else { var A8 = slabs[kd], B8 = slabs[ks], od8 = (d % SB) * bs, os8 = (s % SB) * bs;
      for (i = 0; i < bs; i++) A8[od8 + i] ^= B8[os8 + i]; }
  }
  /* Bookkeeping lists live in fixed 256 KB pages, never in one growing array.
     They used to grow by copying into an array 1.5x the size; at K=165,000 that
     asked for one 6 MB block at 42% of the codes and 9 MB at 56% -- exactly where
     a Windows/Edge receiver that could no longer get 8 MB blocks froze. Pages
     keep every request at 256 KB however large the file. */
  var PG = 16, PM = 65535;
  function I32(n) { return { p: [], n: 0 }; }
  function G(g, i) { return g.p[i >>> PG][i & PM]; }
  function S(g, i, v) { g.p[i >>> PG][i & PM] = v; }
  /* grows by 1.5x, not 2x: less slack on arrays that reach millions of entries */
  function put(g, v) { var k = g.n >>> PG; if (k === g.p.length) g.p.push(new Int32Array(PM + 1)); g.p[k][g.n & PM] = v; return g.n++; }

  var slotOf = new Int32Array(K).fill(-1);
  var done = new Uint8Array(K);
  var solvedCount = 0;
  /* pXor holds the XOR of a mix's not-yet-reduced indices, so when its degree
     reaches 1 the remaining index is pXor itself. The full index list is only
     kept for the small-file elimination step (K <= 3000). */
  var keepIds = K <= 3000;
  var pSlot = I32(1024), pDeg = I32(1024), pXor = I32(1024);
  var pStart = keepIds ? I32(1024) : null, pEnd = keepIds ? I32(1024) : null, ids = keepIds ? I32(8192) : null;
  var head = new Int32Array(K).fill(-1), incB = I32(8192), incN = I32(8192);
  var seenSeeds = new Set();
  var useful = 0, geNext = 0;

  function solve(i, s) {
    if (done[i]) { freeSlots.push(s); return; }
    done[i] = 1; slotOf[i] = s; solvedCount++;
    var e = head[i]; head[i] = -1;
    for (; e >= 0; e = G(incN, e)) {
      var b = G(incB, e), ps = G(pSlot, b);
      if (ps < 0) continue;
      xorSlot(ps, s);
      var dg = G(pDeg, b) - 1; S(pDeg, b, dg);
      var rest = G(pXor, b) ^ i; S(pXor, b, rest);
      if (dg === 1) {
        /* rest is the one index this mix has not been reduced by yet; if that
           block is already solved (we are inside its own cascade), the mix is
           redundant */
        S(pSlot, b, -1);
        if (!done[rest]) solve(rest, ps); else freeSlots.push(ps);
      } else if (dg <= 0) { S(pSlot, b, -1); freeSlots.push(ps); }
    }
  }

  /* ---- finishing step: Gaussian elimination over GF(2) ----
     Peeling alone stalls until it has 10-25% more codes than blocks on small
     and medium files (measured: K=100..2000). Once there are at least as many
     live mixes as unsolved blocks, the unsolved blocks are just a linear system,
     and solving it directly usually finishes within a few codes of K. Only run
     while the system is small. Even so, the code that triggers it can hold the
     main thread for a few hundred ms (measured 220-510 ms at K 2000-3000,
     2000 B blocks), once or twice per transfer. Works on copies, so a failed
     attempt leaves the peeling state untouched. */
  var GE_MAX = 3000;
  function xorRow(x8, y8) {
    if (words) { var x = new Uint32Array(x8.buffer, x8.byteOffset, W4), y = new Uint32Array(y8.buffer, y8.byteOffset, W4);
      for (var i = 0; i < W4; i++) x[i] ^= y[i]; }
    else for (var j = 0; j < bs; j++) x8[j] ^= y8[j];
  }
  function tryEliminate() {
    var live = [];
    for (var pb = 0; pb < pSlot.n; pb++) if (G(pSlot, pb) >= 0) live.push(pb);
    var u = K - solvedCount;
    if (u === 0 || u > GE_MAX || live.length < u) return false;
    var cols = [], colOf = new Int32Array(K).fill(-1);
    for (var i = 0; i < K; i++) if (!done[i]) { colOf[i] = cols.length; cols.push(i); }
    var W = (u + 31) >> 5, m = live.length;
    var bits = new Array(m), data = new Array(m);
    for (var r = 0; r < m; r++) {
      var bv = new Uint32Array(W), b0 = live[r];
      for (var t = G(pStart, b0), tEnd = G(pEnd, b0); t < tEnd; t++) { var ix = G(ids, t); if (!done[ix]) { var c0 = colOf[ix]; bv[c0 >> 5] |= 1 << (c0 & 31); } }
      bits[r] = bv; data[r] = new Uint8Array(view(G(pSlot, b0)));
    }
    var piv = new Int32Array(u);
    for (var c = 0, row = 0; c < u; c++, row++) {
      var w = c >> 5, mask = 1 << (c & 31), f = -1;
      for (var q = row; q < m; q++) if (bits[q][w] & mask) { f = q; break; }
      if (f < 0) return false;                     /* not enough independent mixes yet */
      if (f !== row) { var tb = bits[f]; bits[f] = bits[row]; bits[row] = tb; var td = data[f]; data[f] = data[row]; data[row] = td; }
      var pbits = bits[row], pd = data[row];
      for (var q2 = row + 1; q2 < m; q2++) if (bits[q2][w] & mask) {
        var qb = bits[q2]; for (var k = w; k < W; k++) qb[k] ^= pbits[k];
        xorRow(data[q2], pd);
      }
      piv[c] = row;
    }
    for (var c2 = u - 1; c2 >= 0; c2--) {            /* back-substitute */
      var w2 = c2 >> 5, mask2 = 1 << (c2 & 31), pr = piv[c2], prd = data[pr];
      for (var q3 = 0; q3 < pr; q3++) if (bits[q3][w2] & mask2) { bits[q3][w2] ^= mask2; xorRow(data[q3], prd); }
    }
    for (var c3 = 0; c3 < u; c3++) {
      var sl = allocSlot(); view(sl).set(data[piv[c3]]);
      done[cols[c3]] = 1; slotOf[cols[c3]] = sl; solvedCount++;
    }
    for (var z = 0; z < live.length; z++) { freeSlots.push(G(pSlot, live[z])); S(pSlot, live[z], -1); }
    head.fill(-1);
    return true;
  }
  function maybeEliminate() {
    /* Past ~3,000 blocks peeling already finishes within 3-4% of K and the
       pending pile is too big to copy cheaply, so large files skip this. */
    if (K > 3000 || solvedCount === K || useful < geNext) return;
    var u = K - solvedCount;
    if (u > GE_MAX || useful < solvedCount + u) { geNext = useful + 1; return; }
    if (!tryEliminate()) geNext = useful + Math.max(2, Math.ceil(u / 50));
  }

  function partAt(i) {
    var v = view(slotOf[i]);
    return i === K - 1 ? v.subarray(0, length - (K - 1) * bs) : v;
  }
  return {
    K: K,
    get solvedCount() { return solvedCount; },
    solvedMap: done,
    isDone: function () { return solvedCount === K; },
    push: function (bytes) {
      if (!slabs) return false;
      if (bytes.length < HEADER + bs) return false;
      var h = parseHeader(bytes);
      if (!h || h.session !== session || h.length !== length || h.blockSize !== blockSize) return false;
      if (seenSeeds.has(h.seed)) return false;
      var s = allocSlot();          /* may throw when memory is short: nothing changed yet */
      seenSeeds.add(h.seed);
      var idxArr = pickIndices(h.seed, K, cum);
      view(s).set(bytes.subarray(HEADER, HEADER + bs));
      var un = [];
      for (var j = 0; j < idxArr.length; j++) {
        var i = idxArr[j];
        if (done[i]) xorSlot(s, slotOf[i]); else un.push(i);
      }
      useful++;
      if (!un.length) { freeSlots.push(s); return true; }
      if (un.length === 1) solve(un[0], s);
      else {
        var b = put(pSlot, s), x = 0; put(pDeg, un.length);
        if (keepIds) put(pStart, ids.n);
        for (var k = 0; k < un.length; k++) {
          var e = put(incB, b); put(incN, head[un[k]]); head[un[k]] = e; x ^= un[k];
          if (keepIds) put(ids, un[k]);
        }
        put(pXor, x);
        if (keepIds) put(pEnd, ids.n);
      }
      maybeEliminate();
      return true;
    },
    /* block i of the file as a view, the last one trimmed; no copy */
    partAt: partAt,
    parts: function () { var o = []; for (var i = 0; i < K; i++) o.push(partAt(i)); return o; },
    /* one contiguous copy, for small payloads and tests */
    assemble: function () {
      var out = new Uint8Array(K * bs);
      for (var i = 0; i < K; i++) out.set(view(slotOf[i]), i * bs);
      return out.subarray(0, length);
    },
    /* drop the data, keep the counters (the progress code still reads them) */
    /* bytes this decoder holds: block slabs plus bookkeeping pages (diagnostics) */
    memBytes: function () {
      if (!slabs) return 0;
      var b = slabs.length * SB * bs + K * 13, lists = [pSlot, pDeg, pXor, pStart, pEnd, ids, incB, incN];
      for (var i = 0; i < lists.length; i++) if (lists[i]) b += lists[i].p.length * (PM + 1) * 4;
      return b;
    },
    release: function () {
      slabs = null; slabs32 = null; freeSlots = []; seenSeeds = new Set();
      pSlot = pDeg = pXor = pStart = pEnd = ids = incB = incN = null; head = null; slotOf = null;
    }
  };
}

/* meta: n name, t type, s size, c CRC-32, h SHA-256 hex (lets the receiver
   confirm the file matches the sender's without anyone comparing by eye) */
function buildContainer(nameStr, typeStr, fileBytes, shaHex) {
  var mo = { n: nameStr, t: typeStr, s: fileBytes.length, c: crc32(fileBytes) };
  if (shaHex) mo.h = shaHex;
  var meta = JSON.stringify(mo);
  var metaBytes = new TextEncoder().encode(meta);
  var out = new Uint8Array(4 + metaBytes.length + fileBytes.length);
  out[0] = (metaBytes.length >>> 24) & 255; out[1] = (metaBytes.length >>> 16) & 255;
  out[2] = (metaBytes.length >>> 8) & 255; out[3] = metaBytes.length & 255;
  out.set(metaBytes, 4); out.set(fileBytes, 4 + metaBytes.length);
  return out;
}

/* Bytes to reserve in front of the file data so the header can be written in
   place once the CRC is known: 4-byte length + the longest possible meta. */
function containerReserve(nameStr, typeStr, size, extra) {
  var mo = { n: nameStr, t: typeStr, s: size, c: 4294967295, h: new Array(65).join("0") };
  if (extra) for (var k in extra) mo[k] = extra[k];
  return 4 + new TextEncoder().encode(JSON.stringify(mo)).length;
}
/* buf holds the file at offset reserve; writes the header just before it and
   returns the container as a view (no copy of the file). */
function sealContainer(buf, reserve, nameStr, typeStr, size, crc, shaHex, extra) {
  var mo = { n: nameStr, t: typeStr, s: size, c: crc };
  if (shaHex) mo.h = shaHex;
  if (extra) for (var k in extra) mo[k] = extra[k];
  var metaBytes = new TextEncoder().encode(JSON.stringify(mo));
  var start = reserve - 4 - metaBytes.length;
  buf[start] = (metaBytes.length >>> 24) & 255; buf[start + 1] = (metaBytes.length >>> 16) & 255;
  buf[start + 2] = (metaBytes.length >>> 8) & 255; buf[start + 3] = metaBytes.length & 255;
  buf.set(metaBytes, start + 4);
  return buf.subarray(start, reserve + size);
}
function partsLength(parts) { var n = 0; for (var i = 0; i < parts.length; i++) n += parts[i].length; return n; }
/* n bytes starting at off, gathered across pieces */
function partsRead(parts, off, n) {
  var out = new Uint8Array(n), got = 0, pos = 0;
  for (var i = 0; i < parts.length && got < n; i++) {
    var p = parts[i], end = pos + p.length;
    if (end > off) {
      var st = Math.max(0, off + got - pos), take = Math.min(p.length - st, n - got);
      out.set(p.subarray(st, st + take), got); got += take;
    }
    pos = end;
  }
  if (got < n) throw new Error("short read");
  return out;
}
/* views of everything from off onwards */
function partsFrom(parts, off) {
  var out = [], pos = 0;
  for (var i = 0; i < parts.length; i++) {
    var p = parts[i], end = pos + p.length;
    if (end > off) out.push(pos >= off ? p : p.subarray(off - pos));
    pos = end;
  }
  return out;
}
async function crc32Parts(parts, onProgress) {
  var c = 0xFFFFFFFF, total = partsLength(parts), doneB = 0, since = 0, STEP = 8 << 20;
  for (var i = 0; i < parts.length; i++) {
    var p = parts[i];
    for (var k = 0; k < p.length; k += STEP) {
      var v = p.subarray(k, Math.min(p.length, k + STEP));
      c = crc32Update(c, v); doneB += v.length; since += v.length;
      if (since >= STEP) { since = 0; if (onProgress) onProgress(doneB / total); await yieldTask(); }
    }
  }
  return (c ^ 0xFFFFFFFF) >>> 0;
}
/* Opens a container held as pieces: header parsed, CRC checked piece by piece. */
async function openContainerParts(parts, onProgress) {
  var h = partsRead(parts, 0, 4);
  var ml = ((h[0] << 24) | (h[1] << 16) | (h[2] << 8) | h[3]) >>> 0;
  if (ml > (1 << 20)) throw new Error("bad header");
  var meta = JSON.parse(new TextDecoder().decode(partsRead(parts, 4, ml)));
  var dataParts = partsFrom(parts, 4 + ml), size = partsLength(dataParts);
  var ok = size === meta.s && (await crc32Parts(dataParts, onProgress)) === meta.c;
  return { meta: meta, dataParts: dataParts, size: size, ok: ok };
}
function openContainer(container) {
  var ml = ((container[0] << 24) | (container[1] << 16) | (container[2] << 8) | container[3]) >>> 0;
  var meta = JSON.parse(new TextDecoder().decode(container.subarray(4, 4 + ml)));
  var data = container.subarray(4 + ml);
  return { meta: meta, data: data, ok: crc32(data) === meta.c && data.length === meta.s };
}


/* ---------- optional transform: gzip (feature-detected) ---------- */
function concatBytes(list) {
  var n = 0; for (var i = 0; i < list.length; i++) n += list[i].length;
  var o = new Uint8Array(n), p = 0;
  for (var j = 0; j < list.length; j++) { o.set(list[j], p); p += list[j].length; }
  return o;
}
function subtleOK() {
  return typeof crypto !== "undefined" && crypto.subtle && typeof crypto.subtle.importKey === "function";
}
async function gzipBytes(b) {
  if (typeof CompressionStream === "undefined") return null;
  var ab = await new Response(new Blob([b]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer();
  return new Uint8Array(ab);
}
async function gunzipBytes(b) {
  if (typeof DecompressionStream === "undefined") return null;
  var ab = await new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
  return new Uint8Array(ab);
}
var SHA_K = new Int32Array([0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2]);
function shaBlocks(H, W, b, off, nBlocks) {
  for (var blk = 0; blk < nBlocks; blk++, off += 64) {
    for (var t = 0; t < 16; t++) { var o = off + t * 4; W[t] = (b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]; }
    for (t = 16; t < 64; t++) {
      var w15 = W[t - 15], w2 = W[t - 2];
      var s0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3);
      var s1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10);
      W[t] = (W[t - 16] + s0 + W[t - 7] + s1) | 0;
    }
    var a = H[0], bb = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
    for (t = 0; t < 64; t++) {
      var S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      var t1 = (h + S1 + ((e & f) ^ (~e & g)) + SHA_K[t] + W[t]) | 0;
      var S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      var t2 = (S0 + ((a & bb) ^ (a & c) ^ (bb & c))) | 0;
      h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = bb; bb = a; a = (t1 + t2) | 0;
    }
    H[0] = (H[0] + a) | 0; H[1] = (H[1] + bb) | 0; H[2] = (H[2] + c) | 0; H[3] = (H[3] + d) | 0;
    H[4] = (H[4] + e) | 0; H[5] = (H[5] + f) | 0; H[6] = (H[6] + g) | 0; H[7] = (H[7] + h) | 0;
  }
}
/* Incremental SHA-256: no copy of the data (WebCrypto's digest copies its
   input, one more file-sized buffer). */
function sha256Init() {
  return { H: new Int32Array([0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19]),
    W: new Int32Array(64), buf: new Uint8Array(64), bl: 0, len: 0 };
}
function sha256Update(st, b) {
  var i = 0, n = b.length; st.len += n;
  if (st.bl) {
    var take = Math.min(64 - st.bl, n);
    st.buf.set(b.subarray(0, take), st.bl); st.bl += take; i = take;
    if (st.bl < 64) return;
    shaBlocks(st.H, st.W, st.buf, 0, 1); st.bl = 0;
  }
  var full = Math.floor((n - i) / 64);
  if (full) { shaBlocks(st.H, st.W, b, i, full); i += full * 64; }
  if (i < n) { st.buf.set(b.subarray(i), 0); st.bl = n - i; }
}
function sha256Final(st) {
  var bl = st.bl, tail = new Uint8Array(bl < 56 ? 64 : 128), L = tail.length;
  tail.set(st.buf.subarray(0, bl)); tail[bl] = 0x80;
  var bits = st.len * 8, hi = Math.floor(bits / 4294967296), lo = bits >>> 0;
  tail[L - 8] = hi >>> 24; tail[L - 7] = hi >>> 16; tail[L - 6] = hi >>> 8; tail[L - 5] = hi;
  tail[L - 4] = lo >>> 24; tail[L - 3] = lo >>> 16; tail[L - 2] = lo >>> 8; tail[L - 1] = lo;
  shaBlocks(st.H, st.W, tail, 0, L / 64);
  var s = "";
  for (var k = 0; k < 8; k++) s += ("00000000" + (st.H[k] >>> 0).toString(16)).slice(-8);
  return s;
}
async function sha256Parts(parts) {
  var st = sha256Init(), since = 0, STEP = 1 << 20;
  for (var i = 0; i < parts.length; i++) {
    var p = parts[i];
    for (var k = 0; k < p.length; k += STEP) {
      var v = p.subarray(k, Math.min(p.length, k + STEP));
      sha256Update(st, v); since += v.length;
      if (since >= STEP) { since = 0; await yieldTask(); }
    }
  }
  return sha256Final(st);
}
/* hash a Blob by streaming it back: nothing file-sized lives in the page */
async function sha256Blob(blob) {
  var st = sha256Init(), r = blob.stream().getReader(), since = 0;
  for (;;) {
    var x = await r.read(); if (x.done) break;
    sha256Update(st, x.value); since += x.value.length;
    if (since >= (8 << 20)) { since = 0; await yieldTask(); }
  }
  return sha256Final(st);
}
async function sha256Hex(b) {
  if (b.length > (32 << 20)) return sha256Parts([b]);
  if (!subtleOK()) return null;
  var d = new Uint8Array(await crypto.subtle.digest("SHA-256", b));
  var s = "";
  for (var i = 0; i < d.length; i++) s += ("0" + d[i].toString(16)).slice(-2);
  return s;
}


/* ================= capture-card pixel frames =================
   For an HDMI capture card the QR layer is replaced by a grid of grey cells,
   read straight from the luma plane. Everything above it -- the container,
   the LT fountain code, CRC-32, SHA-256, resume -- is unchanged: each band of
   a frame carries one ordinary LT packet, byte for byte what a QR code holds.

   Frame (W x H device pixels, luma only; the capture path halves colour, so
   colour carries nothing):
   - four corner markers, 48 px, inset 8 px: a black square inside a white
     ring inside a black ring. The receiver finds each by correlation, then
     measures its edges to a fraction of a pixel; the four offsets give an
     offset field, so a small shift or scale is absorbed.
   - a header strip along the top: 21 bytes as 1-bit blocks (magic, version,
     frame size, cell size, bits per cell, parity, bands, mode, rung, frame
     number, CRC-32).
   - in test frames, a 16-step grey ramp along the bottom.
   - the data area: horizontal bands. Each band starts and ends with pilot
     patches of every grey level, so the receiver measures that band's own
     levels (limited range, sharpening, gradients across the screen). The
     other cells carry 1 or 2 bits each, Gray-coded.
   Band payload: [frame 4][band 2][len 2][one LT packet][CRC-32 4], padded,
   cut into Reed-Solomon (255, 255-nsym) codewords, interleaved byte by byte
   so damage along a row spreads over every codeword, then scrambled so no
   band is a flat run. A damaged band is one lost fountain symbol and nothing
   more: there is deliberately no whole-frame check, because at a million
   cells a frame a handful of wrong cells would fail every frame.
   See docs/CAPTURE.md. */
var PX = (function () {
  var EXP = new Uint8Array(512), LOG = new Uint8Array(256);
  (function () {
    var x = 1;
    for (var i = 0; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 256) x ^= 0x11d; }
    for (i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
  })();
  function gmul(a, b) { return (a && b) ? EXP[LOG[a] + LOG[b]] : 0; }
  function ginv(a) { return EXP[255 - LOG[a]]; }

  /* ---- Reed-Solomon over GF(256), first consecutive root alpha^0 ---- */
  var GENS = {};
  function genPoly(nsym) {               /* highest degree first, g[0] = 1 */
    if (GENS[nsym]) return GENS[nsym];
    var g = [1];
    for (var i = 0; i < nsym; i++) {
      var ng = new Array(g.length + 1).fill(0);
      for (var j = 0; j < g.length; j++) { ng[j] ^= g[j]; ng[j + 1] ^= gmul(g[j], EXP[i]); }
      g = ng;
    }
    return (GENS[nsym] = Uint8Array.from(g));
  }
  /* Systematic encode: parity of buf[off..off+k) written to buf[off+k..off+k+nsym). */
  function rsEncode(buf, off, k, nsym) {
    var g = genPoly(nsym), rem = new Uint8Array(nsym);
    for (var i = 0; i < k; i++) {
      var f = buf[off + i] ^ rem[0];
      for (var j = 0; j < nsym - 1; j++) rem[j] = rem[j + 1] ^ (f ? gmul(g[j + 1], f) : 0);
      rem[nsym - 1] = f ? gmul(g[nsym], f) : 0;
    }
    buf.set(rem, off + k);
  }
  /* Decode one codeword of n bytes in place (errors only). Returns the number
     of bytes corrected, or -1 if it cannot be corrected. */
  var SYN = new Uint8Array(64);
  function rsDecode(buf, off, n, nsym) {
    var S = SYN, any = 0, i, j;
    for (i = 0; i < nsym; i++) {
      var y = 0, a = i;                   /* evaluate at alpha^i, Horner */
      if (a === 0) { for (j = 0; j < n; j++) y ^= buf[off + j]; }
      else for (j = 0; j < n; j++) y = (y ? EXP[LOG[y] + a] : 0) ^ buf[off + j];
      S[i] = y; any |= y;
    }
    if (!any) return 0;
    /* Berlekamp-Massey, lowest degree first */
    var C = [1], B = [1], L = 0, m = 1, bb = 1;
    for (var r = 0; r < nsym; r++) {
      var d = S[r];
      for (i = 1; i <= L; i++) if (C[i] && S[r - i]) d ^= gmul(C[i], S[r - i]);
      if (d === 0) { m++; continue; }
      var coef = gmul(d, ginv(bb));
      var T = C.slice();
      while (C.length < B.length + m) C.push(0);
      for (i = 0; i < B.length; i++) if (B[i]) C[i + m] ^= gmul(coef, B[i]);
      if (2 * L <= r) { L = r + 1 - L; B = T; bb = d; m = 1; } else m++;
    }
    while (C.length > 1 && C[C.length - 1] === 0) C.pop();
    if (C.length - 1 !== L || 2 * L > nsym) return -1;
    /* Chien search: position p has power e = n-1-p; root at alpha^-e */
    var pos = [], X = [];
    for (var p = 0; p < n; p++) {
      var e = n - 1 - p, inv = (255 - e) % 255, v = 0;
      for (i = C.length - 1; i >= 0; i--) v = (v ? EXP[LOG[v] + inv] : 0) ^ C[i];
      if (v === 0) { pos.push(p); X.push(e); }
    }
    if (pos.length !== L) return -1;
    /* Omega = S(x) C(x) mod x^nsym; Forney (first root alpha^0): e = X * Omega(1/X) / C'(1/X) */
    var Om = new Uint8Array(nsym);
    for (i = 0; i < C.length; i++) if (C[i]) for (j = 0; i + j < nsym; j++) if (S[j]) Om[i + j] ^= gmul(C[i], S[j]);
    for (var t = 0; t < pos.length; t++) {
      var xi = X[t], xinv = (255 - xi) % 255;
      var om = 0;
      for (i = nsym - 1; i >= 0; i--) om = (om ? EXP[LOG[om] + xinv] : 0) ^ Om[i];
      var dp = 0;                          /* formal derivative: odd terms */
      for (i = 1; i < C.length; i += 2) if (C[i]) dp ^= EXP[(LOG[C[i]] + xinv * (i - 1)) % 255];
      if (!dp) return -1;
      var mag = om ? EXP[(LOG[om] + xi + 255 - LOG[dp]) % 255] : 0;
      buf[off + pos[t]] ^= mag;
    }
    /* confirm */
    for (i = 0; i < nsym; i++) {
      var y2 = 0;
      if (i === 0) { for (j = 0; j < n; j++) y2 ^= buf[off + j]; }
      else for (j = 0; j < n; j++) y2 = (y2 ? EXP[LOG[y2] + i] : 0) ^ buf[off + j];
      if (y2) return -1;
    }
    return pos.length;
  }

  /* ---- frame geometry ---- */
  var HDR_LEN = 21, MARK = 48, INSET = 8, STRIP = 64, SIDE = 16, PILOT = 2, ENV = 12;
  var GRAY2 = [0, 1, 3, 2];               /* 2-bit value -> level index */
  var UNGRAY2 = [0, 1, 3, 2];             /* level index -> 2-bit value */
  function levelsFor(b) { return b === 1 ? [0, 255] : [0, 85, 170, 255]; }
  /* Everything the sender and receiver must agree on, from the frame size and
     the four knobs (cell size, bits per cell, parity bytes per codeword, bands). */
  function layout(W, H, c, b, nsym, nb) {
    var Lv = 1 << b, pil = Lv * PILOT;
    var x0 = SIDE, y0 = STRIP;
    var cols = Math.floor((W - 2 * SIDE) / c), rows = Math.floor((H - 2 * STRIP) / c);
    var R = Math.floor(rows / nb), dcols = cols - 2 * pil;
    var cap = Math.floor(dcols * R * b / 8), ncw = Math.floor(cap / 255), k = 255 - nsym;
    var msgMax = ncw * k, bsMax = msgMax - ENV - 16;
    return { W: W, H: H, c: c, b: b, L: Lv, nsym: nsym, nb: nb, x0: x0, y0: y0, cols: cols, rows: rows, R: R,
      pil: pil, dcols: dcols, cap: cap, ncw: ncw, k: k, coded: ncw * 255, msgMax: msgMax, bsMax: bsMax,
      levels: levelsFor(b), cellsUsed: Math.ceil(ncw * 255 * 8 / b) };
  }
  /* bands for a frame: aim for symbols near `want` bytes, within what fits */
  function bandsFor(W, H, c, b, nsym, want) {
    var best = 1;
    for (var nb = 1; nb <= 64; nb++) {
      var l = layout(W, H, c, b, nsym, nb);
      if (l.bsMax < 256 || l.R < 2) break;
      best = nb;
      if (l.bsMax <= want) break;
    }
    return best;
  }

  function scramSeed(band) { return ((0x9E3779B9 ^ Math.imul(band + 1, 0x85EBCA6B)) >>> 0) || 1; }
  function scramble(buf, n, band) {
    var s = scramSeed(band);
    for (var i = 0; i < n; i += 4) {
      s ^= s << 13; s ^= s >>> 17; s ^= s << 5;
      buf[i] ^= s & 255; if (i + 1 < n) buf[i + 1] ^= (s >>> 8) & 255;
      if (i + 2 < n) buf[i + 2] ^= (s >>> 16) & 255; if (i + 3 < n) buf[i + 3] ^= (s >>> 24) & 255;
    }
  }

  /* [frame 4][band 2][len 2][packet][CRC-32 4] */
  function buildMessage(seq, band, packet, out) {
    var n = packet.length;
    out.fill(0);
    out[0] = seq >>> 24; out[1] = (seq >>> 16) & 255; out[2] = (seq >>> 8) & 255; out[3] = seq & 255;
    out[4] = band >>> 8; out[5] = band & 255; out[6] = n >>> 8; out[7] = n & 255;
    out.set(packet, 8);
    var c = crc32(out.subarray(0, 8 + n));
    out[8 + n] = c >>> 24; out[9 + n] = (c >>> 16) & 255; out[10 + n] = (c >>> 8) & 255; out[11 + n] = c & 255;
    return out;
  }
  /* test frames: a known payload the receiver can rebuild to count raw errors */
  function testPacket(lay, seq, band) {
    var n = lay.msgMax - ENV, p = new Uint8Array(n), s = ((seq * 2654435761) ^ (band * 40503) ^ 0x5bd1e995) >>> 0 || 7;
    for (var i = 0; i < n; i++) { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; p[i] = s & 255; }
    return p;
  }
  /* message (msgMax bytes) -> coded band (ncw*255 bytes), interleaved and scrambled */
  function encodeBand(lay, msg, band, coded, cw) {
    var ncw = lay.ncw, k = lay.k;
    cw = cw || new Uint8Array(255);
    for (var i = 0; i < ncw; i++) {
      cw.set(msg.subarray(i * k, i * k + k), 0);
      rsEncode(cw, 0, k, lay.nsym);
      for (var j = 0; j < 255; j++) coded[j * ncw + i] = cw[j];
    }
    scramble(coded, lay.coded, band);
    return coded;
  }
  /* coded band (scrambled, in place) -> {ok, fixed, msg} ; msg is a view of `msg` */
  function decodeBand(lay, coded, band, msg, cw) {
    var ncw = lay.ncw, k = lay.k, fixed = 0, bad = 0;
    cw = cw || new Uint8Array(255);
    scramble(coded, lay.coded, band);
    for (var i = 0; i < ncw; i++) {
      for (var j = 0; j < 255; j++) cw[j] = coded[j * ncw + i];
      var r = rsDecode(cw, 0, 255, lay.nsym);
      if (r < 0) { bad++; } else fixed += r;
      msg.set(cw.subarray(0, k), i * k);
    }
    return { badCw: bad, fixed: fixed };
  }
  function parseMessage(msg) {
    var n = (msg[6] << 8) | msg[7];
    if (8 + n + 4 > msg.length) return null;
    var c = crc32(msg.subarray(0, 8 + n));
    var g = ((msg[8 + n] << 24) | (msg[9 + n] << 16) | (msg[10 + n] << 8) | msg[11 + n]) >>> 0;
    if (c !== g) return null;
    return { seq: ((msg[0] << 24) | (msg[1] << 16) | (msg[2] << 8) | msg[3]) >>> 0, band: (msg[4] << 8) | msg[5], packet: msg.subarray(8, 8 + n) };
  }

  /* ---- header: 21 bytes as 1-bit blocks in the top strip ---- */
  function headerBlock(w) { return Math.max(4, Math.floor((w - 2 * STRIP) / (HDR_LEN * 8))); }
  function headerBytes(h) {
    var o = new Uint8Array(HDR_LEN);
    o[0] = 0x4C; o[1] = 0x50; o[2] = 1;
    o[3] = h.W >>> 8; o[4] = h.W & 255; o[5] = h.H >>> 8; o[6] = h.H & 255;
    o[7] = h.c; o[8] = h.b; o[9] = h.nsym; o[10] = h.nb; o[11] = h.mode; o[12] = h.rung || 0;
    o[13] = h.seq >>> 24; o[14] = (h.seq >>> 16) & 255; o[15] = (h.seq >>> 8) & 255; o[16] = h.seq & 255;
    var c = crc32(o.subarray(0, 17));
    o[17] = c >>> 24; o[18] = (c >>> 16) & 255; o[19] = (c >>> 8) & 255; o[20] = c & 255;
    return o;
  }
  function parseHeaderBytes(o) {
    if (o[0] !== 0x4C || o[1] !== 0x50 || o[2] !== 1) return null;
    var c = crc32(o.subarray(0, 17)), g = ((o[17] << 24) | (o[18] << 16) | (o[19] << 8) | o[20]) >>> 0;
    if (c !== g) return null;
    return { W: (o[3] << 8) | o[4], H: (o[5] << 8) | o[6], c: o[7], b: o[8], nsym: o[9], nb: o[10], mode: o[11], rung: o[12],
      seq: ((o[13] << 24) | (o[14] << 16) | (o[15] << 8) | o[16]) >>> 0 };
  }

  /* ---- sender: paint a frame into a W*H luma buffer ---- */
  function markerPx(u, v) { var d = Math.max(Math.abs(u - 23.5), Math.abs(v - 23.5)); return (d >= 8 && d < 16) ? 255 : 0; }
  function markerOrigins(W, H) { return [[INSET, INSET], [W - INSET - MARK, INSET], [INSET, H - INSET - MARK], [W - INSET - MARK, H - INSET - MARK]]; }
  /* the parts that never change for a given layout: background, markers, ramp, pilots */
  function makeTemplate(lay, ramp) {
    var W = lay.W, H = lay.H, Y = new Uint8Array(W * H).fill(128), o = markerOrigins(W, H), i, u, v;
    for (i = 0; i < 4; i++) for (v = 0; v < MARK; v++) for (u = 0; u < MARK; u++) Y[(o[i][1] + v) * W + o[i][0] + u] = markerPx(u, v);
    if (ramp) {
      var rw = Math.floor((W - 2 * STRIP) / 16);
      for (v = H - 44; v < H - 20; v++) for (u = 0; u < 16 * rw; u++) Y[v * W + STRIP + u] = Math.floor(u / rw) * 17;
    }
    var c = lay.c, lv = lay.levels;
    for (var bnd = 0; bnd < lay.nb; bnd++) {
      for (var r = 0; r < lay.R; r++) {
        var py = lay.y0 + (bnd * lay.R + r) * c;
        for (var l = 0; l < lay.L; l++) for (var p = 0; p < PILOT; p++) {
          var cl = l * PILOT + p, cr = lay.pil + lay.dcols + l * PILOT + p;
          for (v = 0; v < c; v++) for (u = 0; u < c; u++) {
            Y[(py + v) * W + lay.x0 + cl * c + u] = lv[l];
            Y[(py + v) * W + lay.x0 + cr * c + u] = lv[l];
          }
        }
      }
    }
    return Y;
  }
  function paintHeader(Y, W, hdr) {
    var hb = headerBlock(W), x0 = STRIP + Math.floor(((W - 2 * STRIP) - HDR_LEN * 8 * hb) / 2);
    for (var i = 0; i < HDR_LEN * 8; i++) {
      var bit = (hdr[i >> 3] >> (7 - (i & 7))) & 1, val = bit ? 255 : 0;
      for (var v = 20; v < 44; v++) Y.fill(val, v * W + x0 + i * hb, v * W + x0 + (i + 1) * hb);
    }
  }
  /* paint one band's coded bytes (padding cells get scrambler noise) */
  var PADBUF = null;
  function paintBand(Y, lay, band, coded) {
    var W = lay.W, c = lay.c, b = lay.b, lv = lay.levels, dcols = lay.dcols, R = lay.R;
    var total = dcols * R, perByte = 8 / b, mask = (1 << b) - 1;
    var bytesNeeded = Math.ceil(total / perByte);
    if (!PADBUF || PADBUF.length < bytesNeeded) PADBUF = new Uint8Array(bytesNeeded);
    var src = coded;
    if (coded.length < bytesNeeded) { PADBUF.fill(0, 0, bytesNeeded); PADBUF.set(coded); scramble(PADBUF.subarray(coded.length, bytesNeeded), bytesNeeded - coded.length, band + 4096); src = PADBUF; }
    var cell = 0, xs = lay.x0 + lay.pil * c;
    for (var r = 0; r < R; r++) {
      var rowBase = (lay.y0 + (band * R + r) * c) * W;
      for (var col = 0; col < dcols; col++, cell++) {
        var byte = src[(cell / perByte) | 0], sh = 8 - b - (cell % perByte) * b;
        var sym = (byte >> sh) & mask, val = lv[b === 1 ? sym : GRAY2[sym]];
        var px = rowBase + xs + col * c;
        if (c === 2) { Y[px] = val; Y[px + 1] = val; Y[px + W] = val; Y[px + W + 1] = val; }
        else for (var v = 0; v < c; v++) for (var u = 0; u < c; u++) Y[px + v * W + u] = val;
      }
    }
  }

  /* ---- receiver: find the markers ---- */
  function lumaAt(Y, w, h, stride, x, y) {
    x = x < 0 ? 0 : x >= w ? w - 1 : x; y = y < 0 ? 0 : y >= h ? h - 1 : y;
    return Y[y * stride + x];
  }
  var RING_W = [], RING_B = [];
  (function () {
    for (var t = -12; t <= 12; t += 4) { RING_W.push([t, -12], [t, 12], [-12, t], [12, t]); RING_B.push([t * 1.6 | 0, -20], [t * 1.6 | 0, 20], [-20, t * 1.6 | 0], [20, t * 1.6 | 0]); }
    for (var a = -5; a <= 5; a += 5) for (var b2 = -5; b2 <= 5; b2 += 5) RING_B.push([a, b2]);
  })();
  function markerScore(Y, w, h, stride, cx, cy) {
    var sw = 0, sb = 0, i;
    for (i = 0; i < RING_W.length; i++) sw += lumaAt(Y, w, h, stride, cx + RING_W[i][0], cy + RING_W[i][1]);
    for (i = 0; i < RING_B.length; i++) sb += lumaAt(Y, w, h, stride, cx + RING_B[i][0], cy + RING_B[i][1]);
    return { s: sw / RING_W.length - sb / RING_B.length, w: sw / RING_W.length, b: sb / RING_B.length };
  }
  /* edge crossings along a line through the marker centre, to a fraction of a pixel */
  function refine(Y, w, h, stride, cx, cy, mid, horiz) {
    var acc = 0, n = 0;
    for (var line = -3; line <= 3; line++) {
      var prof = [];
      for (var t = -24; t <= 24; t++) prof.push(horiz ? lumaAt(Y, w, h, stride, cx + t, cy + line) : lumaAt(Y, w, h, stride, cx + line, cy + t));
      var want = [-16.5, -8.5, 7.5, 15.5], found = 0, sum = 0;   /* crossings relative to cx, in pixel-index space */
      for (var q = 0; q < 4; q++) {
        var best = null, bd = 99;
        for (var i = 0; i < prof.length - 1; i++) {
          var a = prof[i] - mid, b = prof[i + 1] - mid;
          if ((a < 0) !== (b < 0)) { var pos = (i - 24) + a / (a - b), dd = Math.abs(pos - want[q]); if (dd < bd) { bd = dd; best = pos; } }
        }
        if (best !== null && bd < 4) { sum += best - want[q]; found++; }
      }
      if (found >= 3) { acc += sum / found; n++; }
    }
    return n ? acc / n : null;
  }
  /* Finds the four markers; returns per-corner offsets (pixels) from where a
     1:1 frame of the capture's own size would put them. */
  function locate(Y, w, h, stride, R) {
    R = R || 24;
    var o = markerOrigins(w, h), offs = [], blk = 0, wht = 0;
    for (var i = 0; i < 4; i++) {
      var ex = o[i][0] + 24, ey = o[i][1] + 24, best = null, all = [];
      for (var dy = -R; dy <= R; dy++) for (var dx = -R; dx <= R; dx++) {
        var sc = markerScore(Y, w, h, stride, ex + dx, ey + dy);
        sc.dx = dx; sc.dy = dy; all.push(sc);
        if (!best || sc.s > best.s) best = sc;
      }
      if (!best || best.s < 40) return null;
      /* the 8 px ring scores the same over a small plateau of positions:
         take the plateau's centre, then measure the edges */
      var px = 0, py = 0, pn = 0;
      for (var a = 0; a < all.length; a++) if (all[a].s >= best.s - 3 && Math.abs(all[a].dx - best.dx) <= 8 && Math.abs(all[a].dy - best.dy) <= 8) { px += all[a].dx; py += all[a].dy; pn++; }
      best.dx = Math.round(px / pn); best.dy = Math.round(py / pn);
      var mid = (best.w + best.b) / 2;
      var fx = refine(Y, w, h, stride, ex + best.dx, ey + best.dy, mid, true);
      var fy = refine(Y, w, h, stride, ex + best.dx, ey + best.dy, mid, false);
      offs.push([best.dx + (fx === null ? 0 : fx), best.dy + (fy === null ? 0 : fy)]);
      blk += best.b; wht += best.w;
    }
    return { off: offs, black: blk / 4, white: wht / 4, w: w, h: h };
  }
  function offsetAt(geo, x, y) {
    var fx = x / geo.w, fy = y / geo.h, o = geo.off;
    return [ (o[0][0] * (1 - fx) + o[1][0] * fx) * (1 - fy) + (o[2][0] * (1 - fx) + o[3][0] * fx) * fy,
             (o[0][1] * (1 - fx) + o[1][1] * fx) * (1 - fy) + (o[2][1] * (1 - fx) + o[3][1] * fx) * fy ];
  }
  function readHeader(Y, w, h, stride, geo) {
    var hb = headerBlock(w), x0 = STRIP + Math.floor(((w - 2 * STRIP) - HDR_LEN * 8 * hb) / 2), mid = (geo.black + geo.white) / 2;
    var o = new Uint8Array(HDR_LEN);
    for (var i = 0; i < HDR_LEN * 8; i++) {
      var x = x0 + i * hb + (hb >> 1), y = 32, off = offsetAt(geo, x, y), s = 0, n = 0;
      for (var dy = -3; dy <= 3; dy += 3) for (var dx = -1; dx <= 1; dx++) { s += lumaAt(Y, w, h, stride, Math.round(x + off[0]) + dx, Math.round(y + off[1]) + dy); n++; }
      if (s / n > mid) o[i >> 3] |= 1 << (7 - (i & 7));
    }
    return parseHeaderBytes(o);
  }
  /* sample one cell: whole 2x2 cell, or the inside of larger cells (the
     capture card sharpens edges, so their outer pixels overshoot) */
  function sampleCell(Y, stride, sx, sy, c) {
    if (c === 2) return (Y[sy * stride + sx] + Y[sy * stride + sx + 1] + Y[(sy + 1) * stride + sx] + Y[(sy + 1) * stride + sx + 1]) >> 2;
    if (c === 3) return Y[(sy + 1) * stride + sx + 1];
    var s = 0, n = 0;
    for (var v = 1; v < c - 1; v++) for (var u = 1; u < c - 1; u++) { s += Y[(sy + v) * stride + sx + u]; n++; }
    return (s / n) | 0;
  }
  /* Read one band's cells into coded bytes. Returns the band's level means
     (left and right pilots) and their spread, for the self-test. */
  function readBand(Y, w, h, stride, geo, lay, band, coded, stats) {
    var c = lay.c, b = lay.b, Lv = lay.L, R = lay.R, dcols = lay.dcols, pil = lay.pil;
    var mL = new Float64Array(Lv), mR = new Float64Array(Lv), qL = new Float64Array(Lv), qR = new Float64Array(Lv), nP = 0;
    var yMid = lay.y0 + (band * R + (R >> 1)) * c;
    var oL = offsetAt(geo, lay.x0, yMid), oR = offsetAt(geo, lay.x0 + lay.cols * c, yMid);
    for (var r = 0; r < R; r++) {
      var py = lay.y0 + (band * R + r) * c;
      for (var l = 0; l < Lv; l++) for (var p = 0; p < PILOT; p++) {
        var cl = l * 2 + p, cr = pil + dcols + l * 2 + p;
        var sxl = Math.round(lay.x0 + cl * c + oL[0]), syl = Math.round(py + oL[1]);
        var sxr = Math.round(lay.x0 + cr * c + oR[0]), syr = Math.round(py + oR[1]);
        if (sxl < 0 || syl < 0 || sxr + c > w || syr + c > h || syl + c > h) return null;
        var vl = sampleCell(Y, stride, sxl, syl, c), vr = sampleCell(Y, stride, sxr, syr, c);
        mL[l] += vl; mR[l] += vr; qL[l] += vl * vl; qR[l] += vr * vr;
      }
      nP += PILOT;
    }
    for (l = 0; l < Lv; l++) { mL[l] /= nP; mR[l] /= nP; qL[l] = Math.sqrt(Math.max(0, qL[l] / nP - mL[l] * mL[l])); qR[l] = Math.sqrt(Math.max(0, qR[l] / nP - mR[l] * mR[l])); }
    if (stats) { stats.mL = Array.from(mL); stats.mR = Array.from(mR); stats.sL = Array.from(qL); stats.sR = Array.from(qR); }
    /* thresholds at the left and right edges, lerped across */
    var tl = [], tr = [];
    for (l = 0; l < Lv - 1; l++) { tl.push((mL[l] + mL[l + 1]) / 2); tr.push((mR[l] + mR[l + 1]) / 2); }
    var perByte = 8 / b, nCells = lay.cellsUsed, cell = 0, acc = 0, nb = 0, outI = 0;
    var xs = lay.x0 + pil * c;
    coded.fill(0, 0, lay.coded);
    for (r = 0; r < R && cell < nCells; r++) {
      var py2 = lay.y0 + (band * R + r) * c, fy = r / Math.max(1, R - 1);
      var oy = (oL[1] + oR[1]) / 2;
      for (var col = 0; col < dcols && cell < nCells; col++, cell++) {
        var f = col / dcols, ox = oL[0] + (oR[0] - oL[0]) * f;
        var sx = Math.round(xs + col * c + ox), sy = Math.round(py2 + oy);
        if (sx < 0 || sy < 0 || sx + c > w || sy + c > h) return null;
        var v = sampleCell(Y, stride, sx, sy, c), sym;
        if (b === 1) sym = v > tl[0] + (tr[0] - tl[0]) * f ? 1 : 0;
        else {
          var t0 = tl[0] + (tr[0] - tl[0]) * f, t1 = tl[1] + (tr[1] - tl[1]) * f, t2 = tl[2] + (tr[2] - tl[2]) * f;
          sym = UNGRAY2[v < t1 ? (v < t0 ? 0 : 1) : (v < t2 ? 2 : 3)];
        }
        acc = (acc << b) | sym; nb += b;
        if (nb === 8) { coded[outI++] = acc; acc = 0; nb = 0; }
      }
    }
    return { mL: mL, mR: mR };
  }

  /* Receiver: one captured frame -> header and band results. `st` keeps
     the geometry and scratch buffers between frames. */
  function decodeFrame(Y, w, h, stride, st, opts) {
    opts = opts || {};
    st.frames = (st.frames || 0) + 1;
    if (!st.geo || st.relock) { st.geo = locate(Y, w, h, stride); st.relock = false; st.locks = (st.locks || 0) + 1; if (!st.geo) return { ok: false, why: "markers" }; }
    var hdr = readHeader(Y, w, h, stride, st.geo);
    if (!hdr) { st.geo = locate(Y, w, h, stride); st.locks++; if (!st.geo) return { ok: false, why: "markers" }; hdr = readHeader(Y, w, h, stride, st.geo); if (!hdr) return { ok: false, why: "header" }; }
    var key = [hdr.W, hdr.H, hdr.c, hdr.b, hdr.nsym, hdr.nb].join(",");
    if (st.key !== key) {
      st.key = key; st.lay = layout(hdr.W, hdr.H, hdr.c, hdr.b, hdr.nsym, hdr.nb);
      st.coded = new Uint8Array(st.lay.coded); st.msg = new Uint8Array(st.lay.msgMax); st.cw = new Uint8Array(255);
      st.exp = new Uint8Array(st.lay.coded);
    }
    var lay = st.lay, res = { ok: true, hdr: hdr, bands: [], geo: st.geo };
    var failed = 0;
    for (var band = 0; band < lay.nb; band++) {
      var bs = opts.stats ? {} : null;
      var rb = readBand(Y, w, h, stride, st.geo, lay, band, st.coded, bs);
      var br = { band: band, ok: false };
      if (!rb) { br.why = "edge"; res.bands.push(br); failed++; continue; }
      if (hdr.mode === 1 && opts.stats) {
        /* test frame: rebuild what was sent and count raw errors before RS */
        var tm = buildMessage(hdr.seq, band, testPacket(lay, hdr.seq, band), new Uint8Array(lay.msgMax));
        encodeBand(lay, tm, band, st.exp, st.cw);
        var be = 0, bits = 0;
        for (var i = 0; i < lay.coded; i++) { var x = st.coded[i] ^ st.exp[i]; if (x) { be++; while (x) { bits += x & 1; x >>>= 1; } } }
        br.byteErr = be; br.bitErr = bits; br.bytes = lay.coded;
      }
      if (bs) br.levels = bs;
      var dr = decodeBand(lay, st.coded, band, st.msg, st.cw);
      br.fixed = dr.fixed; br.badCw = dr.badCw;
      var pm = dr.badCw ? null : parseMessage(st.msg);
      if (pm && pm.band === band) { br.ok = true; br.seq = pm.seq; br.torn = pm.seq !== hdr.seq; if (hdr.mode === 0) br.packet = pm.packet.slice(); }
      else failed++;
      res.bands.push(br);
    }
    if (failed > lay.nb / 2) st.relock = true;
    return res;
  }

  return { layout: layout, bandsFor: bandsFor, rsEncode: rsEncode, rsDecode: rsDecode, buildMessage: buildMessage,
    testPacket: testPacket, encodeBand: encodeBand, decodeBand: decodeBand, parseMessage: parseMessage,
    headerBytes: headerBytes, parseHeaderBytes: parseHeaderBytes, makeTemplate: makeTemplate, paintHeader: paintHeader,
    paintBand: paintBand, locate: locate, readHeader: readHeader, decodeFrame: decodeFrame, ENV: ENV, HDR_LEN: HDR_LEN };
})();


function sha256Sync(b) { var st = sha256Init(); sha256Update(st, b); return sha256Final(st); }

if (typeof module !== "undefined") module.exports = {
  xorInto, HEADER, concatBytes, pickIndices, solitonTable,
  sha256Init, sha256Update, sha256Final, sha256Sync, crc32Update, crc32Async, yieldTask, containerReserve, sealContainer, openContainerParts, partsLength, sha256Parts, sha256Blob, base45Encode, base45Decode, crc32, makeEncoder, makeDecoder, parseHeader, buildContainer, openContainer, FLAG_ENC, FLAG_GZ, rungOf, withRung, gzipBytes, gunzipBytes, sha256Hex, subtleOK, PX
};
