# Lightwire: size-limit, long-run and memory tests

These tests back the 2 GB transfer limit and the receiver/sender fixes in build
2026.12.06.2. They run against the assembled build.

## Setup

    cd ../src && python3 assemble.py && cd ../tests   # writes src/test-copy.html (hooks included)
    npm i playwright-core                             # no browser download needed
    set CHROME_PATH=C:\Program Files\Google\Chrome\Application\chrome.exe   (optional; Linux: /usr/bin/google-chrome)

The browser tests serve `src/` and open `test-copy.html` by default; set
`LW_DIR` (and pass a file name) to test another build. `PLAYWRIGHT_PATH`
points at playwright-core if it is not resolvable from here.

## The tests

| File | What it checks | Typical run |
|---|---|---|
| `cap.js` | Fountain code at 1 GB and 2 GB (2700 B codes) and 512 MB (300 B codes), 30% codes lost; every block and the CRC-32 checked; decoder memory and longest single push reported | `node --max-old-space-size=7000 cap.js lightwire.html` (needs ~5 GB free RAM; add `quick` for 64 MB cases) |
| `soak-send.js` | Real sender page, real file, Ludicrous preset, for N minutes; fails if the code stream stops for 60 s | `node soak-send.js lightwire-test.html 300 30` (300 MB file, 30 min) |
| `soak-recv.js` | Real receiver page fed by a fake camera (`fakecam.js`) showing real Lightwire codes; the real camera loop, ZXing workers, decoder and resume store run; fails if reading stops for 60 s | `node soak-recv.js lightwire-test.html 100 30 1000` (100 MB, 30 min, 1000 B codes) |
| `hang.js` | Hangs workers mid-transfer and checks the stream recovers. `spin` = endless loop, `mute` = worker alive but silent | `node hang.js send lightwire-test.html mute` / `node hang.js recv lightwire-test.html mute` |
| `stall.js` | Makes one stage of the receiver's read loop stop answering after 20 s of good reading: `track` = the copied camera track stops delivering frames, `bitmap` = turning a camera frame into an image never finishes. Prints codes/s every 5 s and the receiver's read-loop status line | `node stall.js lightwire-test.html track` / `... bitmap` |
| `oom.js` | Recreates the field failure: the page is refused every ArrayBuffer of LIMIT bytes or more for UNTIL ms, then memory comes back. Checks reading carries on, errors are shown, and the decoder recovers | `node oom.js lightwire-test.html 8388608` / `node oom.js lightwire-test.html 524288 30000` |
| `churn.js` | Receiver memory with a fake 1080p camera at 30 frames/s: total Chrome RSS (mean, peak) and the read-loop status line over SECS seconds. Run it on two builds (`LW_DIR=`) to compare | `node churn.js test-copy.html 40` |
| `oom-worker.js` | Memory refused inside the decode workers (every full-frame buffer) for UNTIL ms: the receiver must name the memory problem, not blame the optics, and read again once memory returns; then checks the bitmap fallback route still reads | `node oom-worker.js test-copy.html 20000` |
| `px.js` | Capture-card codec in Node: Reed–Solomon limits; frames with real LT packets through limited range, noise, MS2130-like sharpening, shift, scale, blur and a torn frame | `node px.js` |
| `capture-e2e.js` | Capture-card mode end to end in one page: the receiver's camera is a stream of the sender's full-screen canvas. `file` sends a real file and checks the receiver verified it; `selftest` prints the self-test table and recommendation | `node capture-e2e.js file 16 2,2` / `node capture-e2e.js selftest` |
| `memtest.js` | Set `MEM_LIMIT=1048576` to refuse the page every buffer of 1 MB or more for the whole run (the field state); 2026.12.06.3 completes a 427 MB receive that way. A whole transfer pushed into the real receiver (decoder, IndexedDB resume log, final CRC/SHA-256 check, file assembly) while measuring Chrome's total memory; the sender is simulated in Node and never holds the file | `node memtest.js lightwire-test.html 1024 2700` |

`memtest.js` reads process memory from `/proc`, so its memory figures need
Linux (WSL works). The transfer and verification part runs anywhere.

The fixes they cover (now in `src/`):

- 2026.12.06.1: sender and receiver workers that die or go silent are replaced;
  the receiver's read loop is supervised and restarted when a stage stalls,
  with a status line naming the stage.
- 2026.12.06.2: the field freeze on Windows/Edge 158. The receiver tab reached a
  state where every ArrayBuffer of 8 MB or more was refused while 1 MB still
  worked. The decoder's 16 MB slabs then failed, the read loop discarded the
  errors silently, and a failed slab allocation advanced the slot counter so the
  decoder stayed broken even after memory came back. Now slabs are under 1 MB,
  the resume log writes 512 KB batches, a refused allocation leaves the decoder
  unchanged, and read errors are counted and shown on screen.
- 2026.12.06.3: the decoder's bookkeeping lists grew by copying into one array
  1.5x the size: at K=165,000 that asked for 6 MB at 42% of the codes and 9 MB at
  56%, where the field receiver froze twice. They now live in 256 KB pages, so no
  request reaches 1 MB at any file size.

- 2026.12.06.4: field report on 2026.12.06.3: the memory warning came and went,
  and on a setup that had read well the advice said "the codes are too small
  for this camera (1.8 px/module)". Cause: each camera frame cost two fresh
  full-size buffers (an ImageBitmap on the page, then getImageData in a
  worker; 8 MB each at 1080p, 30-60 times a second). When memory was tight
  those failed inside the workers, which answered "nothing found" without a
  word; fewer codes were caught, and the advice's first matching rule was
  "too small" because 2700 B codes always measure under 3 px/module. The
  memory message was also overwritten by the advice every 2 s. Now the camera
  frame is handed to the worker as it is and copied into one pixel buffer the
  worker keeps (VideoFrame.copyTo, RGBA), with the old route as fallback;
  worker failures are counted on the status line; a worker whose decoder
  aborted is replaced; and while memory is being refused the advice says so
  and nothing else.

- 2026.12.06.5: field report on 2026.12.06.4: the transfer never started.
  The status line read "frames not read 11304 (last: memory access out of
  bounds)": every decoder worker had trapped. Cause: the bundled zxing-wasm
  glue never frees the vector of results each read returns; it waits for the
  JavaScript garbage collector, so the engine's memory grows with every frame.
  2026.12.06.4 removed the 8 MB of garbage per frame that had been making the
  collector run, so the engine memory filled faster and trapped. That same
  growth, inside the receiver's process, is the most likely source of the
  "memory refused" state in 2026.12.06.2 and .3. Fixes: the vector is freed
  after each read (`src/vendor/zx-reader.js`, noted in THIRD-PARTY-NOTICES);
  a worker whose engine trapped, or that fails five frames running, is
  replaced at once; the resume log's unsaved queue is capped at 24 MB (saving
  stops for that transfer instead of holding memory); and a Copy diagnostics
  button appears after any error.

## Results for 2026.12.06.5 (same machine and camera as below)

| Test | 2026.12.06.4 | 2026.12.06.5 |
|---|---|---|
| Engine memory per worker, 4x2 grid of 2700 B codes, 90 s | 26 -> 53 MB, still growing | 21 MB flat |
| `churn.js`, 40 s: Chrome RSS mean / peak | 1298 / 1390 MB | 1182 / 1194 MB |
| Every worker's engine made to trap | reading stops for good | both replaced, 43 codes/s again |
| `oom-worker.js` | as below | workers refused memory are replaced after 5 failures, so reading carries on (46 codes/s) |
| `oom.js` 8 MB, `hang.js recv mute`, `test.js` | pass | pass |

## Results for 2026.12.06.4 (same machine, fake 1080p camera at 30 frames/s, 3x3 grid)

| Test | 2026.12.06.3 | 2026.12.06.4 |
|---|---|---|
| `churn.js`, 40 s: Chrome RSS mean / peak | 1833 / 1939 MB | 1298 / 1390 MB |
| `churn.js`: camera frames decoded | 23 of 31 per s | 30 of 30 per s |
| `oom-worker.js`: workers refused 1 MB+ for 20 s | (codes lost silently) | 0 codes/s, advice names memory, status counts "frames not read" |
| `oom-worker.js`: memory back | | 45 codes/s, normal advice |
| `oom-worker.js`: bitmap fallback route | | 41 codes/s |
| `oom.js` 8 MB, `hang.js recv mute` | pass | pass (51 codes/s; 2 workers replaced) |

`smoke-playwright.mjs` fails its "file recovered through 25% loss" check on
2026.12.06.3 and 2026.12.06.4 alike; not caused by this change.

## Results on 6 December 2026 (Linux, 2 cores, 8 GB, Chrome headless)

| Test | 2026.12.05.4 | 2026.12.06.2 |
|---|---|---|
| Receiver refused every ArrayBuffer of 8 MB or more (`oom.js`, the field failure) | reads nothing, silently | reads normally, 42-50 codes/s |
| Receiver refused even 512 KB for 30 s, then memory returns (`oom.js ... 30000`) | decoder can be left broken for good | errors shown while refused, full speed once memory returns |
| Receiver: copied camera track stops delivering (`stall.js track`) | reading stops for good (0 codes/s) | recovers in ~10 s, status line names the stall |
| Receiver: frame-to-image never finishes (`stall.js bitmap`) | reading stops for good | recovers in ~10 s |
| Sender: one render worker goes silent (`hang.js send mute`) | stream stops for good | back to 137 codes/s in under 10 s |
| Receiver: both decode workers go silent (`hang.js recv mute`) | carries on, but decoding moves onto the page thread | both workers replaced, 2 of 2 live |
| Receiver 30 min, 100 MB (`soak-recv.js`) | no pause, memory flat | (2 min check) no pause |
| Core at 1 GB / 2 GB, 30% codes lost (`cap.js`) | every byte correct | every byte correct |

Receiver memory in Chrome (`memtest.js`, 2700 B codes, settled figures):

| File | Codes needed | Chrome peak (baseline ~720 MB) | Of which: page / browser process | Result |
|---|---|---|---|---|
| 256 MB | 1.05x K | ~1.5 GB after GC | ~1.4 GB / ~0.75 GB peak | verified |
| 1 GB | 1.05x K | 3.5 GB | 1.4 GB / 1.8 GB | verified |
| 2 GB | 1.05x K | 5.6 GB | 2.6 GB / 2.7 GB | verified |

The browser-process share is the resume store's IndexedDB writes and the
final file assembly; it grows with the file. With small codes (300 B) the
decoder's bookkeeping roughly doubles its share, so 2 GB at small code sizes
is not realistic in one tab.

