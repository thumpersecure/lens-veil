(() => {
'use strict';
const $ = id => document.getElementById(id);

const MAX_EDGE = 2600;           // long edge of the output, px (a phone screenshot fits untouched)
const MAX_GLYPHS = 70000;
const GLYPHS = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz0123456789#$%&@<>/\\[]{}*+=?!;:~^|-_';
const FONT_STACK = 'ui-monospace, "SF Mono", Menlo, Consolas, "DejaVu Sans Mono", monospace';
const GROUND = [0, 7, 20];       // [leak, a, b]: nothing in the channels the filter passes

// A filter colour is the set of channels it lets through (R, G, B). The hidden image goes
// into those; clutter goes into the rest. `strength` is the starting signal level: tints
// that leave only dim channels for clutter start lower so the image does not outshine it.
const TINTS = {
  red:     { name: 'Red',     pass: [1, 0, 0], css: '#ff2a2a', strength: 88,  note: 'Strong hiding. The classic decoder filter, and what red glasses use.' },
  blue:    { name: 'Blue',    pass: [0, 0, 1], css: '#2f5bff', strength: 100, note: 'Strong hiding. Needs a deep blue filter.' },
  magenta: { name: 'Magenta', pass: [1, 0, 1], css: '#f032e6', strength: 78,  note: 'Good hiding. Works with pink and magenta gels.' },
  green:   { name: 'Green',   pass: [0, 1, 0], css: '#19e64a', strength: 46,  note: 'Fair hiding. Green is the brightest colour, so the image is dimmed to compensate.' },
  cyan:    { name: 'Cyan',    pass: [0, 1, 1], css: '#19d8e6', strength: 40,  note: 'Weak hiding. Only red is left over for clutter.' },
  amber:   { name: 'Amber',   pass: [1, 1, 0], css: '#ffc400', strength: 36,  note: 'Weak hiding. Only blue is left over for clutter, so expect the image to show.' },
};

const out = $('out'), filtered = $('filtered'), stage = $('stage'), lens = $('lens');
const outCtx = out.getContext('2d'), filtCtx = filtered.getContext('2d');
const srcCanvas = document.createElement('canvas');
const srcCtx = srcCanvas.getContext('2d', { willReadFrequently: true });
const clutterCanvas = document.createElement('canvas');
const clutterCtx = clutterCanvas.getContext('2d', { willReadFrequently: true });

const S = {
  w: 0, h: 0, ready: false,
  ink: null,                     // Uint8ClampedArray, one value per pixel: 0 = background, 255 = full ink
  clutter: null,                 // ImageData of the clutter layer (always built as Night; Day inverts it)
  seed: 4821,
  tint: 'red',
  mode: 'night',
  dirtyInk: true, dirtyClutter: true,
  view: 'lens',
  lens: { x: 0.5, y: 0.36 },     // lens centre, as a fraction of the stage
  shape: 'oval',                 // Portrait only: oval or circle lens
  blob: null, blobTimer: 0,      // cached PNG of the current output
};

/* ---------- small helpers ---------- */
function mulberry32(a) {
  return function () {
    a |= 0; a = a + 0x6D2B79F5 | 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
const clamp = (v, lo, hi) => v < lo ? lo : v > hi ? hi : v;
const kind = () => document.querySelector('input[name="kind"]:checked').value;   // text | photo | portrait | veiled

// sRGB <-> linear light. Brightness masking has to add and subtract real light, and
// stored pixel values are not proportional to it.
const LIN = new Float32Array(256);
for (let i = 0; i < 256; i++) { const v = i / 255; LIN[i] = v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }
const SRGB = new Uint8ClampedArray(4097);
for (let i = 0; i <= 4096; i++) { const v = i / 4096; SRGB[i] = Math.round(255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055)); }
const W0 = 0.2126, W1 = 0.7152, W2 = 0.0722;   // how much each channel contributes to brightness
const num = id => Number($(id).value);
function setStatus(msg) { $('status').textContent = msg || ''; }
function remember(key, value) { try { localStorage.setItem(key, value); } catch (e) { /* optional */ } }
function recall(key) { try { return localStorage.getItem(key); } catch (e) { return null; } }

/* ---------- clutter colours ---------- */
// The colour of one clutter glyph or dot, as [leak, a, b], each 0-255. `rand()` returns 0..1.
//   leak = how much goes into the channel(s) the filter PASSES. Anything above 0 stays
//          faintly visible through the lens.
//   a, b = the two channels the filter BLOCKS (green and blue for a red filter).
// Two families measured from the reference images: soft greens, about two glyphs in
// three, and blues. The measured red is kept at 40% so the pastel look survives but the
// ghosting through the lens stays faint.
function clutterColor(rand) {
  const greens = [[175, 241, 206], [171, 239, 180], [142, 213, 204], [148, 231, 209]];
  const blues = [[44, 79, 142], [21, 46, 120], [40, 110, 230]];
  const family = rand() < 0.66 ? greens : blues;
  const c = family[(rand() * family.length) | 0];
  const shade = 0.82 + rand() * 0.18;
  return [c[0] * 0.4 * shade, c[1] * shade, c[2] * shade];
}

// A decoy is clutter that deliberately leaks. Bare, most decoys are the same hue as the
// image itself, so "the red bits" stop being the secret. Through the filter they are
// only dimmer than the image, never as bright, so the image still reads on top.
function decoyColor(rand) {
  const leak = 95 + ((rand() * 85) | 0);
  const pick = rand();
  if (pick < 0.6) return [leak, 0, 0];
  if (pick < 0.8) return [leak, 200, 60];
  return [leak, 40, 220];
}

// Map a [leak, a, b] colour onto real R, G, B for the chosen filter.
function toTint(c, pass) {
  const o = [c[0], c[0], c[0]];
  const blocked = [0, 1, 2].filter(i => !pass[i]);
  if (blocked.length === 2) { o[blocked[0]] = c[1]; o[blocked[1]] = c[2]; }
  else o[blocked[0]] = Math.max(c[1], c[2]);
  return o;
}

/* ---------- 1. ink map: which pixels of the upload carry the content ---------- */
function computeInk() {
  const { w, h } = S, n = w * h;
  const d = srcCtx.getImageData(0, 0, w, h).data;
  const ink = S.ink && S.ink.length === n ? S.ink : new Uint8ClampedArray(n);
  const cut = num('cutoff') / 100;
  const invert = $('invert').checked;

  if (kind() === 'photo' || kind() === 'portrait') {
    // Photo and Portrait: brightness becomes signal strength, tones kept. Day mode inverts the whole
    // output, so flip here too and the filtered view stays a positive.
    const flip = invert !== (S.mode === 'day');
    const c = Math.max(0, cut - 0.25);
    for (let i = 0, p = 0; i < n; i++, p += 4) {
      let v = (0.2126 * d[p] + 0.7152 * d[p + 1] + 0.0722 * d[p + 2]) / 255;
      if (flip) v = 1 - v;
      ink[i] = 255 * clamp((v - c) / (1 - c), 0, 1);
    }
  } else {
    // Text: ink is "how far is this pixel from the background colour", so dark-on-light
    // and light-on-dark both work, and coloured text counts as much as white text.
    const hist = new Uint32Array(4096);
    const step = Math.max(1, Math.floor(n / 250000));
    for (let i = 0; i < n; i += step) {
      const p = i * 4;
      hist[(d[p] >> 4) << 8 | (d[p + 1] >> 4) << 4 | d[p + 2] >> 4]++;
    }
    let best = 0;
    for (let k = 1; k < 4096; k++) if (hist[k] > hist[best]) best = k;
    let sr = 0, sg = 0, sb = 0, sc = 0;
    for (let i = 0; i < n; i += step) {
      const p = i * 4;
      if (((d[p] >> 4) << 8 | (d[p + 1] >> 4) << 4 | d[p + 2] >> 4) === best) {
        sr += d[p]; sg += d[p + 1]; sb += d[p + 2]; sc++;
      }
    }
    const br = sr / sc, bg = sg / sc, bb = sb / sc;

    const dh = new Uint32Array(256);
    let far = 0;
    for (let i = 0, p = 0; i < n; i++, p += 4) {
      const v = Math.max(Math.abs(d[p] - br), Math.abs(d[p + 1] - bg), Math.abs(d[p + 2] - bb)) | 0;
      ink[i] = v;
      if (v > 20) { dh[v]++; far++; }
    }
    // Normalise by the 90th percentile of the non-background distances.
    let norm = 255;
    if (far > 0) {
      let acc = 0;
      for (let v = 21; v < 256; v++) { acc += dh[v]; if (acc >= far * 0.9) { norm = v; break; } }
    }
    norm = Math.max(40, norm);
    const lo = cut - 0.15, span = 0.30;
    for (let i = 0; i < n; i++) {
      let t = clamp((ink[i] / norm - lo) / span, 0, 1);
      t = t * t * (3 - 2 * t);
      ink[i] = 255 * (invert ? 1 - t : t);
    }
  }
  S.ink = ink;
}

// Median height of the text lines in the ink map, used to size the clutter glyphs.
function estimateTextHeight() {
  const { w, h, ink } = S;
  const need = Math.max(2, w * 0.002);
  const runs = [];
  let run = 0;
  for (let y = 0; y < h; y++) {
    let c = 0;
    for (let x = 0, o = y * w; x < w; x += 2) if (ink[o + x] > 128) c++;
    if (c > need) run++;
    else { if (run >= 5 && run < h * 0.2) runs.push(run); run = 0; }
  }
  if (!runs.length) return 0;
  runs.sort((a, b) => a - b);
  return runs[runs.length >> 1];
}

/* ---------- 2. clutter layer: glyphs and dots in the blocked channels ---------- */
function renderClutter() {
  const { w, h } = S;
  const ctx = clutterCtx;
  const pass = TINTS[S.tint].pass;
  const css = c => { const o = toTint(c, pass); return `rgb(${o[0] | 0},${o[1] | 0},${o[2] | 0})`; };
  ctx.fillStyle = css(GROUND);
  ctx.fillRect(0, 0, w, h);
  const rand = mulberry32(S.seed);
  const s = num('glyph'), density = num('density') / 10, decoy = num('decoy') / 100;
  const count = Math.min(MAX_GLYPHS, Math.round(density * w * h / (s * s * 0.42)));
  const fonts = [0.6, 0.8, 1, 1.2, 1.45, 1.8].map(k => `700 ${Math.max(6, Math.round(s * k))}px ${FONT_STACK}`);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (let i = 0; i < count; i++) {
    ctx.fillStyle = css(rand() < decoy ? decoyColor(rand) : clutterColor(rand));
    const x = rand() * w, y = rand() * h;
    if (rand() < 0.2) {
      ctx.beginPath();
      ctx.arc(x, y, s * (0.07 + rand() * 0.2), 0, 6.2832);
      ctx.fill();
    } else {
      ctx.font = fonts[(rand() * fonts.length) | 0];
      ctx.fillText(GLYPHS[(rand() * GLYPHS.length) | 0], x, y);
    }
  }
  S.clutter = ctx.getImageData(0, 0, w, h);
}

/* ---------- 3. compose: passed channels = your image, blocked channels = clutter ---------- */
function compose() {
  const { w, h } = S, n = w * h;
  const [P0, P1, P2] = TINTS[S.tint].pass;
  const a = outCtx.createImageData(w, h), b = filtCtx.createImageData(w, h);
  const o = a.data, f = b.data;

  if (kind() === 'veiled') {
    // Viewing only: show the image untouched and let the lens keep the passed channels.
    const d = srcCtx.getImageData(0, 0, w, h).data;
    for (let p = 0; p < d.length; p += 4) {
      o[p] = d[p]; o[p + 1] = d[p + 1]; o[p + 2] = d[p + 2]; o[p + 3] = 255;
      f[p] = P0 ? d[p] : 0; f[p + 1] = P1 ? d[p + 1] : 0; f[p + 2] = P2 ? d[p + 2] : 0; f[p + 3] = 255;
    }
    outCtx.putImageData(a, 0, 0);
    filtCtx.putImageData(b, 0, 0);
    return;
  }

  const ink = S.ink, c = S.clutter.data;
  const k = num('strength') / 100;
  const day = S.mode === 'day';
  const mask = $('mask').checked;
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const sig = (ink[i] * k) | 0;
    let r0 = c[p], g0 = c[p + 1], b0 = c[p + 2];          // clutter alone
    let r = r0, g = g0, bl = b0;
    if (P0 && sig > r) r = sig;                           // the image goes in the passed channels
    if (P1 && sig > g) g = sig;
    if (P2 && sig > bl) bl = sig;
    if (day) {                                            // Day is the exact inverse of Night
      r = 255 - r; g = 255 - g; bl = 255 - bl;
      r0 = 255 - r0; g0 = 255 - g0; b0 = 255 - b0;
    }
    if (mask && (r !== r0 || g !== g0 || bl !== b0)) {
      // Brightness masking: the image changed this pixel's brightness by dL. Take the
      // same amount back out of the blocked channels, so only the colour differs.
      const dL = W0 * (LIN[r] - LIN[r0]) + W1 * (LIN[g] - LIN[g0]) + W2 * (LIN[bl] - LIN[b0]);
      let have = 0, room = 0;                             // blocked light present / still addable
      if (!P0) { have += W0 * LIN[r]; room += W0 * (1 - LIN[r]); }
      if (!P1) { have += W1 * LIN[g]; room += W1 * (1 - LIN[g]); }
      if (!P2) { have += W2 * LIN[bl]; room += W2 * (1 - LIN[bl]); }
      if (dL > 0) {
        const keep = have > dL ? (have - dL) / have : 0;
        if (!P0) r = SRGB[(LIN[r] * keep * 4096) | 0];
        if (!P1) g = SRGB[(LIN[g] * keep * 4096) | 0];
        if (!P2) bl = SRGB[(LIN[bl] * keep * 4096) | 0];
      } else if (dL < 0 && room > 0) {
        const t = Math.min(1, -dL / room);
        if (!P0) r = SRGB[((LIN[r] + (1 - LIN[r]) * t) * 4096) | 0];
        if (!P1) g = SRGB[((LIN[g] + (1 - LIN[g]) * t) * 4096) | 0];
        if (!P2) bl = SRGB[((LIN[bl] + (1 - LIN[bl]) * t) * 4096) | 0];
      }
    }
    o[p] = r; o[p + 1] = g; o[p + 2] = bl; o[p + 3] = 255;
    // What the filter lets through: the passed channels alone.
    f[p] = P0 ? r : 0; f[p + 1] = P1 ? g : 0; f[p + 2] = P2 ? bl : 0; f[p + 3] = 255;
  }
  outCtx.putImageData(a, 0, 0);
  filtCtx.putImageData(b, 0, 0);
}

let raf = 0;
function schedule() {
  if (!raf) raf = requestAnimationFrame(() => { raf = 0; render(); });
}
function render() {
  if (!S.ready) return;
  const veiled = kind() === 'veiled';
  if (!veiled) {
    if (S.dirtyInk) computeInk();
    if (S.dirtyClutter) renderClutter();
    S.dirtyInk = S.dirtyClutter = false;
  }
  compose();
  const tintName = TINTS[S.tint].name.toLowerCase();
  $('info').textContent = veiled
    ? `${S.w} × ${S.h} px · viewing through ${tintName}`
    : `${S.w} × ${S.h} px · ${tintName} filter · pattern #${S.seed}`;
  // Encode the PNG once things settle, so Save and Share can run straight from the tap.
  S.blob = null;
  clearTimeout(S.blobTimer);
  if (!veiled) S.blobTimer = setTimeout(encode, 500);
}
function encode() {
  return new Promise(res => out.toBlob(b => { S.blob = b; res(b); }, 'image/png'));
}

/* ---------- source handling ---------- */
// Build the ink map and match the clutter glyph size to the text in it.
function autoGlyph() {
  computeInk();
  const th = kind() === 'text' ? estimateTextHeight() : 0;
  $('glyph').value = Math.round(clamp(th ? th * 0.95 : S.w * 0.022, 8, 160));
  S.dirtyInk = false; S.dirtyClutter = true; S.sized = true;
}
function setSource(drawable, sw, sh, label) {
  const scale = Math.min(1, MAX_EDGE / Math.max(sw, sh));
  const w = Math.max(1, Math.round(sw * scale)), h = Math.max(1, Math.round(sh * scale));
  S.w = w; S.h = h;
  for (const cv of [srcCanvas, clutterCanvas, out, filtered]) { cv.width = w; cv.height = h; }
  srcCtx.drawImage(drawable, 0, 0, w, h);
  S.ink = null; S.ready = true; S.sized = false;
  S.dirtyInk = S.dirtyClutter = true;
  if (kind() !== 'veiled') autoGlyph();
  stage.style.width = `min(100%, calc(82vh * ${(w / h).toFixed(4)}))`;
  stage.style.aspectRatio = `${w} / ${h}`;
  if (label) {
    const b = document.createElement('b');
    b.textContent = label;
    $('fname').replaceChildren(b, ` · ${sw} × ${sh} px`);
  }
  syncOutputs();
  layoutLens();
  render();
}

async function loadFile(file) {
  if (!file) return;
  setStatus('');
  try {
    let bmp = null;
    if (window.createImageBitmap) {
      try { bmp = await createImageBitmap(file); } catch (e) { bmp = null; }
    }
    if (bmp) { setSource(bmp, bmp.width, bmp.height, file.name || 'Pasted image'); return; }
    const url = URL.createObjectURL(file);
    const img = new Image();
    await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = url; });
    setSource(img, img.naturalWidth, img.naturalHeight, file.name || 'Pasted image');
    URL.revokeObjectURL(url);
  } catch (e) {
    setStatus('That file could not be read as an image. Try a PNG or JPEG.');
  }
}

function drawSample() {
  const c = document.createElement('canvas');
  c.width = 1400; c.height = 860;
  const x = c.getContext('2d');
  x.fillStyle = '#10131c'; x.fillRect(0, 0, c.width, c.height);
  x.textBaseline = 'alphabetic';
  x.fillStyle = '#f2f4f8'; x.font = `700 60px ${FONT_STACK}`;
  x.fillText('[sample@note]', 70, 120);
  x.fillStyle = '#9aa3b5'; x.font = `500 34px ${FONT_STACK}`;
  x.fillText('$ not for the next seat on the train', 70, 180);
  x.fillStyle = '#f2f4f8'; x.fillRect(70, 215, 1260, 4);
  const rows = [
    ['DOOR CODE', '4 7 1 9 #'],
    ['WIFI', 'harbor-lights'],
    ['PASSWORD', 'tide&moon-88'],
    ['LOCKER', 'B-212, top shelf'],
    ['CALL BACK', 'after 21:30'],
  ];
  rows.forEach((r, i) => {
    const y = 320 + i * 104;
    x.fillStyle = '#ffd166'; x.font = `700 46px ${FONT_STACK}`; x.fillText(r[0], 70, y);
    x.fillStyle = '#7be38a'; x.font = `500 46px ${FONT_STACK}`; x.fillText(r[1], 520, y);
  });
  return c;
}

// Turn typed text into a source image: white monospace on dark, wrapped at 30 characters.
function wrapText(text, max) {
  const out = [];
  for (const raw of text.replace(/\r/g, '').split('\n')) {
    let line = '';
    for (let word of raw.split(/\s+/)) {
      while (word.length > max) {
        if (line) { out.push(line); line = ''; }
        out.push(word.slice(0, max));
        word = word.slice(max);
      }
      if (!line) line = word;
      else if ((line + ' ' + word).length <= max) line += ' ' + word;
      else { out.push(line); line = word; }
    }
    out.push(line);
  }
  while (out.length && !out[out.length - 1]) out.pop();
  return out.slice(0, 60);
}
function drawNote(text) {
  const lines = wrapText(text, 30);
  const size = 52, lineHeight = 78, pad = 70;
  const c = document.createElement('canvas');
  c.width = 1100; c.height = pad * 2 + Math.max(1, lines.length) * lineHeight - (lineHeight - size);
  const x = c.getContext('2d');
  x.fillStyle = '#10131c'; x.fillRect(0, 0, c.width, c.height);
  x.fillStyle = '#f2f4f8'; x.font = `700 ${size}px ${FONT_STACK}`; x.textBaseline = 'top';
  lines.forEach((line, i) => x.fillText(line, pad, pad + i * lineHeight));
  return c;
}
let noteTimer = 0;
$('note').addEventListener('input', () => {
  clearTimeout(noteTimer);
  noteTimer = setTimeout(() => {
    const text = $('note').value;
    if (!text.trim()) return;
    $('kind-text').checked = true;
    syncKind();
    const c = drawNote(text);
    setSource(c, c.width, c.height, 'Typed note');
  }, 250);
});

/* ---------- lens ---------- */
function layoutLens() {
  if (!S.w) return;
  const ratio = S.w / S.h;                         // stage width / height
  let rx = ratio < 0.8 ? 0.38 : 0.28;              // lens half-width, fraction of stage width
  let ry = rx * ratio / 1.45;                      // half-height, fraction of stage height
  if (ry > 0.42) { ry = 0.42; rx = ry * 1.45 / ratio; }
  if (kind() === 'portrait' && S.shape === 'circle') {
    // Same edge, round glass: radius a quarter larger than the oval's short half-axis.
    const r = Math.min(ry * S.h * 1.25, Math.min(S.w, S.h) * 0.45);
    rx = r / S.w; ry = r / S.h;
  }
  const cx = clamp(S.lens.x, 0, 1), cy = clamp(S.lens.y, 0, 1);
  lens.style.left = `${(cx - rx) * 100}%`;
  lens.style.top = `${(cy - ry) * 100}%`;
  lens.style.width = `${rx * 200}%`;
  lens.style.height = `${ry * 200}%`;
  const v = S.view;
  lens.hidden = v !== 'lens';
  filtered.hidden = v === 'bare';
  filtered.style.clipPath = v === 'lens'
    ? `ellipse(${rx * 100}% ${ry * 100}% at ${cx * 100}% ${cy * 100}%)`
    : 'none';
}
function moveLensTo(clientX, clientY) {
  const r = stage.getBoundingClientRect();
  S.lens.x = clamp((clientX - r.left) / r.width, 0, 1);
  S.lens.y = clamp((clientY - r.top) / r.height, 0, 1);
  layoutLens();
}
let drag = null, justDragged = false;
lens.addEventListener('pointerdown', e => {
  const r = stage.getBoundingClientRect();
  drag = { dx: e.clientX - (r.left + S.lens.x * r.width), dy: e.clientY - (r.top + S.lens.y * r.height) };
  lens.setPointerCapture(e.pointerId);
  e.preventDefault();
});
lens.addEventListener('pointermove', e => {
  if (!drag) return;
  justDragged = true;
  moveLensTo(e.clientX - drag.dx, e.clientY - drag.dy);
});
const endDrag = () => { drag = null; setTimeout(() => { justDragged = false; }, 0); };
lens.addEventListener('pointerup', endDrag);
lens.addEventListener('pointercancel', endDrag);
lens.addEventListener('keydown', e => {
  const stepBy = { ArrowLeft: [-0.03, 0], ArrowRight: [0.03, 0], ArrowUp: [0, -0.03], ArrowDown: [0, 0.03] }[e.key];
  if (!stepBy) return;
  e.preventDefault();
  S.lens.x = clamp(S.lens.x + stepBy[0], 0, 1);
  S.lens.y = clamp(S.lens.y + stepBy[1], 0, 1);
  layoutLens();
});
stage.addEventListener('click', e => {
  if (S.view !== 'lens' || justDragged || e.target === lens) return;
  moveLensTo(e.clientX, e.clientY);
});

for (const v of ['bare', 'lens', 'full']) {
  $('view-' + v).addEventListener('click', () => {
    S.view = v;
    for (const u of ['bare', 'lens', 'full']) $('view-' + u).setAttribute('aria-pressed', String(u === v));
    layoutLens();
  });
}

/* ---------- filter colour and Night / Day ---------- */
function setTint(id, keepStrength) {
  if (!TINTS[id]) id = 'red';
  const changed = S.tint !== id;
  S.tint = id;
  const t = TINTS[id];
  document.documentElement.style.setProperty('--tint', t.css);
  $('tint-note').textContent = t.note;
  const radio = $('tint-' + id);
  if (radio) radio.checked = true;
  if (!keepStrength) $('strength').value = t.strength;
  remember('lv-tint', id);
  syncOutputs();
  if (changed) { S.dirtyClutter = true; schedule(); }
}
function buildTints() {
  const host = $('tints');
  for (const [id, t] of Object.entries(TINTS)) {
    const label = document.createElement('label');
    label.className = 'tint';
    const input = document.createElement('input');
    input.type = 'radio'; input.name = 'tint'; input.id = 'tint-' + id; input.value = id;
    input.addEventListener('change', () => { setTint(id); S.dirtyClutter = true; schedule(); });
    const span = document.createElement('span');
    const dot = document.createElement('i');
    dot.style.background = t.css;
    span.append(dot, t.name);
    label.append(input, span);
    host.append(label);
  }
}
function setMode(mode) {
  S.mode = mode === 'day' ? 'day' : 'night';
  document.documentElement.dataset.mode = S.mode;
  $('mode-night').setAttribute('aria-pressed', String(S.mode === 'night'));
  $('mode-day').setAttribute('aria-pressed', String(S.mode === 'day'));
  remember('lv-mode', S.mode);
  S.dirtyInk = true;             // photos flip with the mode
  schedule();
}
$('mode-night').addEventListener('click', () => setMode('night'));
$('mode-day').addEventListener('click', () => setMode('day'));

/* ---------- controls ---------- */
function syncOutputs() {
  $('cutoff-v').textContent = num('cutoff') + '%';
  $('density-v').textContent = (num('density') / 10).toFixed(1) + '×';
  $('glyph-v').textContent = num('glyph') + ' px';
  $('decoy-v').textContent = num('decoy') + '%';
  $('strength-v').textContent = num('strength') + '%';
}
function bind(id, what) {
  $(id).addEventListener('input', () => {
    if (what === 'ink') S.dirtyInk = true;
    if (what === 'clutter') S.dirtyClutter = true;
    syncOutputs();
    schedule();
  });
}
bind('cutoff', 'ink'); bind('invert', 'ink');
for (const id of ['kind-text', 'kind-photo', 'kind-portrait', 'kind-veiled']) {
  $(id).addEventListener('change', () => {
    if (id === 'kind-portrait') setTint('blue');
    syncKind();
    if (kind() !== 'veiled') {
      if (S.ready && !S.sized) autoGlyph(); else S.dirtyInk = true;
    }
    syncOutputs();
    schedule();
  });
}
bind('mask', 'signal');
bind('density', 'clutter'); bind('glyph', 'clutter'); bind('decoy', 'clutter');
bind('strength', 'signal');

$('reseed').addEventListener('click', () => {
  S.seed = 1000 + Math.floor(Math.random() * 9000);
  S.dirtyClutter = true;
  schedule();
});

$('file').addEventListener('change', e => { loadFile(e.target.files[0]); e.target.value = ''; });
document.addEventListener('paste', e => {
  const item = [...(e.clipboardData ? e.clipboardData.files : [])].find(f => f.type.startsWith('image/'));
  if (item) loadFile(item);
});
const box = $('stagebox');
box.addEventListener('dragover', e => { e.preventDefault(); box.classList.add('drop'); });
box.addEventListener('dragleave', () => box.classList.remove('drop'));
box.addEventListener('drop', e => {
  e.preventDefault(); box.classList.remove('drop');
  const f = [...e.dataTransfer.files].find(x => x.type.startsWith('image/'));
  if (f) loadFile(f); else setStatus('Drop an image file.');
});

/* ---------- save and share ---------- */
const fileName = () => `lens-veil-${S.tint}-${S.mode}-${S.seed}.png`;

$('save').addEventListener('click', async () => {
  if (!S.ready) return;
  if (!S.blob) setStatus('Encoding PNG…');
  const blob = S.blob || await encode();
  if (!blob) { setStatus('The image could not be encoded.'); return; }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = fileName();
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 15000);
  setStatus('Saved ' + fileName());
});

// Phones: the share sheet is the way to get the PNG into Photos or a chat.
const canShareFiles = (() => {
  try {
    return !!navigator.canShare && navigator.canShare({ files: [new File([new Blob(['x'])], 'x.png', { type: 'image/png' })] });
  } catch (e) { return false; }
})();
// Viewing a veiled image makes nothing new, so the generator controls step aside.
function syncKind() {
  const veiled = kind() === 'veiled';
  $('save').hidden = veiled;
  $('reseed').hidden = veiled;
  $('share').hidden = veiled || !canShareFiles;
  $('tune').hidden = veiled;
  $('kind-note').hidden = !veiled;
  $('shape').hidden = kind() !== 'portrait';
  if (S.ready) layoutLens();
}
function setShape(shape) {
  S.shape = shape === 'circle' ? 'circle' : 'oval';
  $('shape-oval').setAttribute('aria-pressed', String(S.shape === 'oval'));
  $('shape-circle').setAttribute('aria-pressed', String(S.shape === 'circle'));
  remember('lv-shape', S.shape);
  layoutLens();
}
$('shape-oval').addEventListener('click', () => setShape('oval'));
$('shape-circle').addEventListener('click', () => setShape('circle'));
$('share').addEventListener('click', async () => {
  if (!S.ready) return;
  const hadBlob = !!S.blob;
  if (!hadBlob) setStatus('Encoding PNG…');
  const blob = S.blob || await encode();
  if (!blob) { setStatus('The image could not be encoded.'); return; }
  try {
    await navigator.share({ files: [new File([blob], fileName(), { type: 'image/png' })] });
    setStatus('');
  } catch (err) {
    if (err && err.name === 'AbortError') setStatus('');
    else setStatus(hadBlob ? 'Sharing is not available here. Use Save PNG.' : 'Ready. Tap Share again.');
  }
});

/* ---------- boot ---------- */
buildTints();
syncKind();
S.mode = document.documentElement.dataset.mode === 'day' ? 'day' : 'night';
$('mode-night').setAttribute('aria-pressed', String(S.mode === 'night'));
$('mode-day').setAttribute('aria-pressed', String(S.mode === 'day'));
setTint(recall('lv-tint') || 'red');
setShape(recall('lv-shape'));
syncOutputs();
const sample = drawSample();
setSource(sample, sample.width, sample.height, '');
window.addEventListener('resize', layoutLens);
})();
