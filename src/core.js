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


function sha256Sync(b) { var st = sha256Init(); sha256Update(st, b); return sha256Final(st); }

if (typeof module !== "undefined") module.exports = {
  xorInto, HEADER, concatBytes, pickIndices, solitonTable,
  sha256Init, sha256Update, sha256Final, sha256Sync, crc32Update, crc32Async, yieldTask, containerReserve, sealContainer, openContainerParts, partsLength, sha256Parts, sha256Blob, base45Encode, base45Decode, crc32, makeEncoder, makeDecoder, parseHeader, buildContainer, openContainer, FLAG_ENC, FLAG_GZ, rungOf, withRung, gzipBytes, gunzipBytes, sha256Hex, subtleOK
};
