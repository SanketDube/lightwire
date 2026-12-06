# Capture-card mode (experimental)

An opt-in alternative to QR codes for when the sending computer's HDMI output
goes into a capture card plugged into the receiving computer. The sender
paints full-screen frames of grey cells; the receiver reads them pixel by
pixel from the card's luma plane. Webcam and QR stay the default and are
unchanged.

Only the bottom layer changes. Each band of a frame carries one ordinary LT
packet, byte for byte what a QR code carries, and the receiver feeds it
through the same `acceptPacket()` door. Container, fountain code, CRC-32,
SHA-256, gzip and resume are shared with the QR path.

## Using it

Sender: tick **Capture card** in the Capture card panel, pick a density,
choose a file, drag the window onto the capture card's display and click the
grey box for full screen. Frames are painted only in full screen.

Receiver: tick **Capture card** under Start camera, start the camera and pick
the capture card in the device list (a device whose name looks like a capture
card is chosen automatically).

Run **Run capture self-test** on the sender first. It cycles through every
density with known test frames (about 10 s each); the receiver's Capture link
panel scores each one and recommends a density and error-correction level. A
**Download report** button saves the measurements as JSON (no file data).

Setup that matters (from the research behind this mode):

- Extend the desktop to the capture display (not Duplicate), 1920×1080, 100%
  scaling, 60 Hz. Anything else scales the cells.
- RGB, full range if offered; HDR, Night light, vibrance and sharpening off.
  Limited range still works: every band measures its own levels.
- USB 3 port. On USB 2 an MS2130 falls back to MJPEG and fine cells break.
- No splitter. Browsers cannot choose the card's pixel format, so the
  self-test is the only way to see what this card, cable and screen deliver.

## Frame format (version 1)

All measures in device pixels; the frame is the full screen (W×H).

| Region | Content |
|---|---|
| Corner markers | 48 px, inset 8 px: black square in a white ring in a black ring. Found by correlation, then refined from edge crossings to a fraction of a pixel. The four offsets give a bilinear offset field (absorbs a shift, flags a scale). |
| Header strip | y 20–44, 21 bytes as 1-bit blocks `floor((W-128)/168)` px wide: `'L' 'P' 1, W(2) H(2) c b nsym nb mode rung seq(4)` + CRC-32. mode 0 = data, 1 = self-test. |
| Ramp | Test frames only: 16 grey steps along the bottom. |
| Data area | x 16 … W-16, y 64 … H-64, in cells of c×c px, split into `nb` horizontal bands of R cell rows. |
| Pilots | The first and last 2·L columns of every band: 2 cells of each grey level, each side. The receiver thresholds each cell from the band's own levels, interpolated left to right. |
| Cells | 1 bit (levels 0, 255) or 2 bits (0, 85, 170, 255, Gray-coded), MSB first, row by row. |

Band payload, before coding: `frameSeq(4) band(2) len(2) <LT packet> CRC-32(4)`,
zero-padded to `ncw·k` bytes. It is cut into Reed–Solomon (255, 255−nsym)
codewords over GF(256) (polynomial 0x11d, first root α⁰), interleaved byte by
byte (byte j of codeword i at j·ncw+i) and XORed with an xorshift32 sequence
seeded from the band number. Cells after the coded bytes carry scrambler
noise.

There is deliberately **no whole-frame check**. A 2×2 frame has about a million
cells; at a cell error rate of 1e-5 a whole-frame CRC would fail every frame. A
band that fails Reed–Solomon or its CRC is one lost fountain symbol. A torn
capture (top of one frame, bottom of the next) loses only the bands across the
tear; each band carries its own frame number.

Block size: the sender aims for `clamp(fileSize/40000, 2 KB, 32 KB)` and picks
the fewest bands whose capacity fits, so K stays near the decoder's measured
sweet spot and every symbol fits inside one band. The receiver accepts blocks up
to 65,535 B from capture bands; QR codes keep their 2,953 B cap.

## Implementation

- `src/core.js` `PX`: Reed–Solomon, layout, band coding, frame painting,
  marker search, header and band reading. Pure functions; tested in Node.
- Sender (`template.html`, CAPTURE-CARD SENDER): frames are built in workers
  and returned as one recycled W×H luma buffer each; the page uploads it to a
  WebGL2 R8 texture and draws it with `texelFetch` one texel per device pixel.
  The canvas follows its `device-pixel-content-box`. 2D fallback draws in
  32-row strips (never an 8 MB ImageData).
- Receiver (CAPTURE-CARD RECEIVER): camera VideoFrames are transferred to 2–3
  workers. NV12/I420 frames are copied once into a buffer the worker keeps and
  read from the Y plane; RGB frames are copied in strips under 1 MB and
  converted to luma. Results come back as packets (transferred) and scores.

## Measured

| Where | What |
|---|---|
| Node, `tests/px.js` | All densities decode every band under limited range, noise σ2–3, an MS2130-like sharpening kernel, all three combined, and a 3,-2 px shift. 3×3 also survives 0.2% scaling and a [1 2 1] blur; 2×2 does not (it needs a true 1:1 link). Torn frame: 6 of 7 bands. RS corrects every pattern within t. |
| Headless Chrome, `tests/capture-e2e.js` | 4 MB at 3×3·2 bits and 16 MB at 2×2·2 bits verified end to end through WebGL, captureStream and the workers; 100% bands good, offsets 0,0. About 10 frames/s on a 2-core VM with software GL, so 0.3–0.9 MB/s there. |
| Not yet | A real MS2130 + GPU + Edge. The self-test exists to measure exactly that. |

Not done, by design: 1×1 cells, more than 2 bits per cell, colour, MS2130
register writes or firmware changes, Android receivers.

## Responsible use

The mode is for transfers the user is authorised to make. Organisations can
treat screen capture as a way data leaves a machine, so on a managed computer it
may break an acceptable-use policy; the app says so in the panel and never
presents the mode as a way around DLP or USB controls. It is not a one-way link
(HDMI carries EDID, CEC and HDCP back to the sender). Frames are full-screen
flicker, shown only on the capture display, with a photosensitivity note.
