/* =====================================================================
   Procedural silicon textures, built bottom-up so every zoom level is
   consistent:  cell tile (≈39 µm)  →  CPU block (4 × 3.5 mm)  →  die (10 mm)
   ===================================================================== */

export const DIE_MM = 20;
export const PITCH_MM = 20.7;          // die + scribe lane
export const WAFER_R = 150;            // 300 mm wafer

// Die floorplan in die-UV (0..1, y down)
export const BLOCKS = {
  CPU0: [0.07, 0.07, 0.47, 0.42],
  CPU1: [0.53, 0.07, 0.93, 0.42],
  GPU:  [0.07, 0.46, 0.40, 0.70],
  L2:   [0.44, 0.46, 0.93, 0.70],
  ANA:  [0.07, 0.74, 0.30, 0.93],
  PHY:  [0.34, 0.74, 0.93, 0.93],
};
export const BLOCK_W = 2048, BLOCK_H = 1792;      // CPU block texture (aspect matches CPU0 block)
export const BLOCK_PX_PER_MM = BLOCK_W / ((0.47 - 0.07) * DIE_MM);
export const TILE_PX_IN_BLOCK = 20;
export const CELL_MM = TILE_PX_IN_BLOCK / BLOCK_PX_PER_MM;   // 0.0390625 mm
// SRAM / regfile macros inside the CPU block (block-UV)
export const MACROS = [
  [0.70, 0.06, 0.96, 0.34],
  [0.70, 0.40, 0.96, 0.68],
  [0.44, 0.06, 0.62, 0.24],
  [0.70, 0.74, 0.96, 0.94],
];
export const STACK_BUV = [0.28, 0.55];   // where the 3D interconnect stack lives (inside logic)

export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function mk(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }
function downscale(src, w, h) {
  let c = src;
  while (c.width / 2 >= w && c.height / 2 >= h) {
    const n = mk(Math.round(c.width / 2), Math.round(c.height / 2));
    const x = n.getContext('2d'); x.imageSmoothingQuality = 'high';
    x.drawImage(c, 0, 0, n.width, n.height); c = n;
  }
  if (c.width !== w || c.height !== h) {
    const n = mk(w, h); const x = n.getContext('2d'); x.imageSmoothingQuality = 'high';
    x.drawImage(c, 0, 0, w, h); c = n;
  }
  return c;
}
function grain(ctx, w, h, amt, r) {
  const d = ctx.getImageData(0, 0, w, h), a = d.data;
  for (let i = 0; i < a.length; i += 4) { const n = (r() - 0.5) * amt; a[i] += n; a[i + 1] += n; a[i + 2] += n; }
  ctx.putImageData(d, 0, 0);
}

/* ---------------- standard-cell tile (seamless) ---------------- */
function genCellTile(S) {
  const c = mk(S, S), x = c.getContext('2d'), r = rng(42);
  const k = S / 2048;
  x.fillStyle = '#141a31'; x.fillRect(0, 0, S, S);
  const RH = 64 * k, ROWS = 32, PITCH = 16 * k;
  const widths = [32, 48, 48, 64, 64, 96, 128, 160].map((v) => v * k);
  for (let row = 0; row < ROWS; row++) {
    const y = row * RH; let cx = 0;
    while (cx < S - 0.5) {
      let w = widths[Math.floor(r() * widths.length)];
      if (cx + w > S) w = S - cx;
      const s = 17 + Math.floor(r() * 12);
      x.fillStyle = `rgb(${s},${s + 5},${s + 30})`; x.fillRect(cx + k, y + 5 * k, w - 2 * k, RH - 10 * k);
      x.fillStyle = 'rgba(58,128,112,.38)';
      x.fillRect(cx + 4 * k, y + 12 * k, w - 8 * k, 13 * k); x.fillRect(cx + 4 * k, y + RH - 25 * k, w - 8 * k, 12 * k);
      x.fillStyle = 'rgba(160,62,86,.6)';
      for (let px = cx + PITCH; px < cx + w - 4 * k; px += PITCH) x.fillRect(px - 2 * k, y + 8 * k, 4 * k, RH - 16 * k);
      x.fillStyle = 'rgba(225,225,235,.55)';
      for (let px = cx + 8 * k; px < cx + w; px += PITCH) {
        if (r() < 0.6) x.fillRect(px - 2 * k, y + 16 * k, 4 * k, 4 * k);
        if (r() < 0.6) x.fillRect(px - 2 * k, y + RH - 21 * k, 4 * k, 4 * k);
      }
      x.fillStyle = '#8c5434'; if (r() < 0.8) x.fillRect(cx + w - 10 * k, y + 14 * k, 5 * k, RH - 28 * k);
      cx += w;
    }
  }
  x.fillStyle = '#a9673e';
  for (let row = 0; row <= ROWS; row++) x.fillRect(0, row * RH - 4 * k, S, 8 * k);
  const segH = (y, x0, len, h, col) => { x.fillStyle = col; x.fillRect(x0, y - h / 2, len, h); if (x0 + len > S) x.fillRect(x0 - S, y - h / 2, len, h); };
  const segV = (xx, y0, len, w, col) => { x.fillStyle = col; x.fillRect(xx - w / 2, y0, w, len); if (y0 + len > S) x.fillRect(xx - w / 2, y0 - S, w, len); };
  const tracks = [16, 26, 38, 48].map((v) => v * k);
  for (let i = 0; i < 900; i++) segH(Math.floor(r() * ROWS) * RH + tracks[Math.floor(r() * 4)], r() * S, (40 + r() * r() * 500) * k, 5 * k, '#c27644');
  for (let i = 0; i < 520; i++) segV((Math.floor((r() * 2048) / 24) * 24 + 12) * k, r() * S, (60 + r() * r() * 700) * k, 7 * k, '#d38b52');
  x.fillStyle = '#f2cf9f';
  for (let i = 0; i < 700; i++) x.fillRect((Math.floor((r() * 2048) / 24) * 24 + 8) * k, Math.floor(r() * ROWS) * RH + tracks[Math.floor(r() * 4)] - 4 * k, 8 * k, 8 * k);
  // two M5 power straps
  x.fillStyle = 'rgba(190,120,70,.55)';
  x.fillRect(0, S * 0.25 - 12 * k, S, 24 * k); x.fillRect(0, S * 0.75 - 12 * k, S, 24 * k);
  grain(x, S, S, 10, r);
  return c;
}

/* ---------------- memory arrays ---------------- */
function sram(x, X, Y, W, H, r, o = {}) {
  const pitch = o.pitch || 3, bx = o.bx || 2, by = o.by || 2;
  const gap = o.gap || Math.max(4, Math.min(W, H) * 0.045);
  x.fillStyle = '#18132c'; x.fillRect(X, Y, W, H);
  const sw = (W - gap * (bx + 1)) / bx, sh = (H - gap * (by + 1)) / by;
  for (let i = 0; i < bx; i++) for (let j = 0; j < by; j++) {
    const ax = X + gap + i * (sw + gap), ay = Y + gap + j * (sh + gap);
    x.fillStyle = o.base || '#241d4c'; x.fillRect(ax, ay, sw, sh);
    x.fillStyle = o.l1 || 'rgba(132,112,232,.42)';
    for (let yy = ay; yy < ay + sh; yy += pitch) x.fillRect(ax, yy, sw, Math.max(1, pitch * 0.4));
    x.fillStyle = o.l2 || 'rgba(80,150,190,.3)';
    for (let xx = ax; xx < ax + sw; xx += pitch * 1.5) x.fillRect(xx, ay, Math.max(1, pitch * 0.35), sh);
  }
  // decoders / sense amps in the gaps
  x.fillStyle = 'rgba(196,124,72,.6)';
  for (let i = 0; i <= bx; i++) {
    const gx = X + i * (sw + gap);
    for (let yy = Y; yy < Y + H; yy += Math.max(2, pitch)) x.fillRect(gx + gap * 0.2, yy, gap * 0.6, Math.max(1, pitch * 0.3));
  }
  for (let j = 0; j <= by; j++) {
    const gy = Y + j * (sh + gap);
    for (let xx = X; xx < X + W; xx += Math.max(2, pitch)) x.fillRect(xx, gy + gap * 0.2, Math.max(1, pitch * 0.3), gap * 0.6);
  }
}

function squareSpiral(x, cx, cy, size, turns, lw, col) {
  const d = size / (2 * turns + 2); let rr = size / 2;
  x.beginPath(); x.moveTo(cx - rr - d, cy - rr);
  for (let t = 0; t < turns; t++) {
    x.lineTo(cx + rr, cy - rr); x.lineTo(cx + rr, cy + rr); x.lineTo(cx - rr, cy + rr); x.lineTo(cx - rr, cy - rr + d);
    rr -= d;
  }
  x.lineWidth = lw; x.strokeStyle = col; x.lineJoin = 'miter'; x.stroke();
}

/* ---------------- CPU block ---------------- */
function genBlock(tileSmall) {
  const c = mk(BLOCK_W, BLOCK_H), x = c.getContext('2d'), r = rng(9);
  x.fillStyle = x.createPattern(tileSmall, 'repeat'); x.fillRect(0, 0, BLOCK_W, BLOCK_H);
  MACROS.forEach((m, i) => sram(x, m[0] * BLOCK_W, m[1] * BLOCK_H, (m[2] - m[0]) * BLOCK_W, (m[3] - m[1]) * BLOCK_H, r,
    i === 2 ? { pitch: 2, bx: 2, by: 1, base: '#173040', l1: 'rgba(80,190,200,.35)' } : { pitch: 3 }));
  // functional-unit tint map (also applied to the cell tile in the shader, so all LODs match)
  const tint = mk(256, 224), tx = tint.getContext('2d');
  tx.fillStyle = '#fff'; tx.fillRect(0, 0, 256, 224);
  tx.filter = 'blur(3px)';
  const units = [
    [0.03, 0.05, 0.40, 0.30, '#ffd2b8'], [0.03, 0.34, 0.24, 0.92, '#c6d6ff'], [0.27, 0.34, 0.65, 0.66, '#d9f5dc'],
    [0.27, 0.70, 0.66, 0.95, '#f6e3a8'], [0.42, 0.28, 0.66, 0.34, '#e8cfff'], [0.03, 0.94, 0.66, 0.99, '#ffd2b8'],
  ];
  units.forEach(([x0, y0, x1, y1, col]) => { tx.fillStyle = col; tx.fillRect(x0 * 256, y0 * 224, (x1 - x0) * 256, (y1 - y0) * 224); });
  tx.filter = 'none';
  tx.fillStyle = '#fff';
  MACROS.forEach((m) => tx.fillRect(m[0] * 256, m[1] * 224, (m[2] - m[0]) * 256, (m[3] - m[1]) * 224));
  x.globalCompositeOperation = 'multiply'; x.drawImage(tint, 0, 0, BLOCK_W, BLOCK_H); x.globalCompositeOperation = 'source-over';
  x.strokeStyle = 'rgba(200,208,220,.6)'; x.lineWidth = 6; x.strokeRect(3, 3, BLOCK_W - 6, BLOCK_H - 6);

  const mask = mk(256, 224), mx = mask.getContext('2d');
  mx.fillStyle = '#fff'; mx.fillRect(0, 0, 256, 224);
  mx.fillStyle = '#000';
  MACROS.forEach((m) => mx.fillRect(m[0] * 256, m[1] * 224, (m[2] - m[0]) * 256, (m[3] - m[1]) * 224));
  return { block: c, mask, tint };
}

/* ---------------- full die ---------------- */
function genDie(DS, block, tile) {
  const c = mk(DS, DS), x = c.getContext('2d'), r = rng(5), u = DS, px = u / 4096;
  x.fillStyle = '#10142a'; x.fillRect(0, 0, u, u);
  // global routing in the channels
  x.fillStyle = 'rgba(176,108,62,.38)';
  for (let i = 0; i < 1400; i++) {
    if (r() < 0.5) x.fillRect(r() * u, r() * u, r() * u * 0.25, Math.max(1, 2 * px));
    else x.fillRect(r() * u, r() * u, Math.max(1, 2 * px), r() * u * 0.25);
  }
  const R = (b) => [b[0] * u, b[1] * u, (b[2] - b[0]) * u, (b[3] - b[1]) * u];
  let [X, Y, W, H] = R(BLOCKS.CPU0);
  x.imageSmoothingQuality = 'high';
  x.drawImage(block, X, Y, W, H);
  [X, Y, W, H] = R(BLOCKS.CPU1);
  x.save(); x.translate(X + W, Y); x.scale(-1, 1); x.drawImage(block, 0, 0, W, H); x.restore();

  // GPU: same cell fabric, different metal density/tint, plus shader-core SRAMs
  [X, Y, W, H] = R(BLOCKS.GPU);
  const gt = mk(16, 16), gx = gt.getContext('2d');
  gx.filter = 'hue-rotate(150deg) saturate(1.25) brightness(1.05)';
  gx.drawImage(downscale(tile, 16, 16), 0, 0);
  x.fillStyle = x.createPattern(gt, 'repeat'); x.fillRect(X, Y, W, H);
  for (let i = 0; i < 4; i++) for (let j = 0; j < 2; j++)
    sram(x, X + W * (0.04 + i * 0.24), Y + H * (0.08 + j * 0.48), W * 0.17, H * 0.32, r, { pitch: Math.max(2, 2 * px), bx: 1, by: 2, base: '#202a52' });

  [X, Y, W, H] = R(BLOCKS.L2);
  sram(x, X, Y, W, H, r, { pitch: Math.max(2, 2 * px), bx: 4, by: 2, base: '#271f55' });

  // analog: inductors + MIM caps
  [X, Y, W, H] = R(BLOCKS.ANA);
  x.fillStyle = '#122220'; x.fillRect(X, Y, W, H);
  for (let k = 0; k < 2; k++) squareSpiral(x, X + W * (0.27 + k * 0.46), Y + H * 0.38, Math.min(W * 0.38, H * 0.58), 6, Math.max(2, W * 0.012), '#cf8a4c');
  x.fillStyle = '#334a70';
  for (let i = 0; i < 14; i++) for (let j = 0; j < 4; j++) x.fillRect(X + W * (0.05 + i * 0.065), Y + H * (0.74 + j * 0.055), W * 0.05, H * 0.04);
  x.strokeStyle = 'rgba(120,200,170,.45)'; x.lineWidth = Math.max(2, 4 * px); x.strokeRect(X + 6 * px, Y + 6 * px, W - 12 * px, H - 12 * px);

  // DDR PHY slices
  [X, Y, W, H] = R(BLOCKS.PHY);
  x.fillStyle = '#1b1712'; x.fillRect(X, Y, W, H);
  const n = 28, sw = W / n;
  for (let k = 0; k < n; k++) {
    const sx = X + k * sw;
    x.fillStyle = k % 2 ? '#2b2219' : '#231b14'; x.fillRect(sx, Y, sw, H);
    x.fillStyle = 'rgba(208,134,78,.62)';
    for (let yy = Y + 4 * px; yy < Y + H * 0.8; yy += Math.max(3, 6 * px)) x.fillRect(sx + sw * 0.12, yy, sw * 0.76, Math.max(1, 1.6 * px));
    x.fillStyle = '#7b8494'; x.fillRect(sx + sw * 0.25, Y + H * 0.84, sw * 0.5, H * 0.1);
  }

  // block outlines
  x.strokeStyle = 'rgba(200,208,222,.5)'; x.lineWidth = Math.max(1, 3 * px);
  Object.values(BLOCKS).forEach((b) => { const q = R(b); x.strokeRect(q[0], q[1], q[2], q[3]); });

  // seal ring
  x.strokeStyle = '#aeb6c3'; x.lineWidth = 0.004 * u;
  x.strokeRect(0.008 * u, 0.008 * u, 0.984 * u, 0.984 * u);
  x.lineWidth = 0.002 * u; x.strokeRect(0.014 * u, 0.014 * u, 0.972 * u, 0.972 * u);

  // bond pads
  const pads = 26, ps = 0.024 * u, e0 = 0.021 * u;
  const pad = (px0, py0) => {
    x.fillStyle = '#b7bcc6'; x.fillRect(px0, py0, ps, ps);
    x.fillStyle = '#cfd4dc'; x.fillRect(px0 + ps * 0.12, py0 + ps * 0.12, ps * 0.76, ps * 0.76);
    x.fillStyle = 'rgba(70,74,86,.55)';
    x.beginPath(); x.ellipse(px0 + ps * (0.4 + r() * 0.2), py0 + ps * (0.4 + r() * 0.2), ps * 0.12, ps * 0.08, r() * 3, 0, Math.PI * 2); x.fill();
  };
  for (let k = 0; k < pads; k++) {
    const t = 0.06 * u + (k * 0.88 * u) / (pads - 1) - ps / 2;
    pad(t, e0); pad(t, u - e0 - ps); pad(e0, t); pad(u - e0 - ps, t);
    x.fillStyle = 'rgba(190,120,70,.55)';
    x.fillRect(t + ps * 0.4, e0 + ps, ps * 0.2, 0.02 * u); x.fillRect(t + ps * 0.4, u - e0 - ps - 0.02 * u, ps * 0.2, 0.02 * u);
    x.fillRect(e0 + ps, t + ps * 0.4, 0.02 * u, ps * 0.2); x.fillRect(u - e0 - ps - 0.02 * u, t + ps * 0.4, 0.02 * u, ps * 0.2);
  }

  // material params: R = diffraction strength, G = metal, B = grating pitch / film thickness
  const P = 1024, pc = mk(P, P), p = pc.getContext('2d');
  p.fillStyle = 'rgb(90,0,120)'; p.fillRect(0, 0, P, P);
  const fill = (b, col) => { p.fillStyle = col; p.fillRect(b[0] * P, b[1] * P, (b[2] - b[0]) * P, (b[3] - b[1]) * P); };
  fill(BLOCKS.CPU0, 'rgb(170,0,140)'); fill(BLOCKS.CPU1, 'rgb(170,0,140)');
  fill(BLOCKS.GPU, 'rgb(160,0,205)'); fill(BLOCKS.L2, 'rgb(255,0,60)');
  fill(BLOCKS.ANA, 'rgb(80,70,100)'); fill(BLOCKS.PHY, 'rgb(140,20,240)');
  // CPU SRAM macros diffract strongly
  [BLOCKS.CPU0, BLOCKS.CPU1].forEach((b, bi) => MACROS.forEach((m) => {
    const bw = b[2] - b[0], bh = b[3] - b[1];
    const mx0 = bi === 0 ? m[0] : 1 - m[2];
    fill([b[0] + mx0 * bw, b[1] + m[1] * bh, b[0] + (mx0 + m[2] - m[0]) * bw, b[1] + m[3] * bh], 'rgb(250,0,40)');
  }));
  p.fillStyle = 'rgb(30,255,90)';
  for (let k = 0; k < pads; k++) {
    const t = (0.06 + (k * 0.88) / (pads - 1) - 0.012) * P, s = 0.024 * P, e = 0.021 * P;
    p.fillRect(t, e, s, s); p.fillRect(t, P - e - s, s, s); p.fillRect(e, t, s, s); p.fillRect(P - e - s, t, s, s);
  }
  p.strokeStyle = 'rgb(30,230,90)'; p.lineWidth = 0.006 * P; p.strokeRect(0.008 * P, 0.008 * P, 0.984 * P, 0.984 * P);
  return { die: c, param: pc };
}

let cache = null;
export function getTextures(opts = {}) {
  if (cache) return cache;
  const low = !!opts.low;
  const tile = genCellTile(low ? 1024 : 2048);
  const tileSmall = downscale(tile, TILE_PX_IN_BLOCK, TILE_PX_IN_BLOCK);
  const { block, mask, tint } = genBlock(tileSmall);
  const { die, param } = genDie(low ? 2048 : 4096, block, tile);
  cache = { tile, block, mask, tint, die, param, dieThumb: downscale(die, 1024, 1024), low };
  return cache;
}

/* ---------------- photographic die-shot thumbnails ---------------- */
export function drawDieThumb(cv, seed, opts = {}) {
  const T = getTextures();
  const r = rng(seed);
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = cv.clientWidth, h = cv.clientHeight;
  if (!w || !h) return;
  cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
  const x = cv.getContext('2d'); x.scale(dpr, dpr);
  x.fillStyle = '#0a0d14'; x.fillRect(0, 0, w, h);
  const z = opts.zoom || 1.3 + r() * 1.6, cx = 0.25 + r() * 0.5, cy = 0.25 + r() * 0.5;
  const S = Math.max(w, h) * z;
  x.save(); x.translate(w / 2, h / 2); x.rotate((r() - 0.5) * 0.06);
  x.filter = `hue-rotate(${Math.floor(r() * 360)}deg) saturate(1.35) contrast(1.15) brightness(${opts.bright || 1.25})`;
  x.drawImage(T.dieThumb, -cx * S, -cy * S, S, S);
  x.restore(); x.filter = 'none';
  // thin-film / diffraction iridescence
  const a = r() * Math.PI;
  const g = x.createLinearGradient(w / 2 - Math.cos(a) * w, h / 2 - Math.sin(a) * h, w / 2 + Math.cos(a) * w, h / 2 + Math.sin(a) * h);
  ['#7c3aed', '#2563eb', '#14b8a6', '#84cc16', '#a855f7', '#ec4899'].forEach((col, i, arr) => g.addColorStop(i / (arr.length - 1), col));
  x.globalCompositeOperation = 'overlay'; x.globalAlpha = 0.6; x.fillStyle = g; x.fillRect(0, 0, w, h);
  // soft-box reflection streak
  x.globalCompositeOperation = 'screen'; x.globalAlpha = opts.streak ?? 0.55;
  const t0 = 0.25 + r() * 0.4;
  const s = x.createLinearGradient(0, h * (t0 - 0.25), w * 0.3, h * (t0 + 0.35));
  s.addColorStop(0, 'rgba(255,255,255,0)'); s.addColorStop(0.45, 'rgba(225,220,255,.75)'); s.addColorStop(0.55, 'rgba(225,220,255,.75)'); s.addColorStop(1, 'rgba(255,255,255,0)');
  x.fillStyle = s; x.fillRect(0, 0, w, h);
  // lens vignette
  x.globalCompositeOperation = 'multiply'; x.globalAlpha = 1;
  const v = x.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.3, w / 2, h / 2, Math.max(w, h) * 0.75);
  v.addColorStop(0, '#fff'); v.addColorStop(1, '#3a3f4a');
  x.fillStyle = v; x.fillRect(0, 0, w, h);
  x.globalCompositeOperation = 'source-over';
}

/* ---------------- blue tiled die shot (reference frame style) ----------------
   Array of blue tiles, an orange bus down the middle linking a small top block
   to a large central macro, flanked by dark logic blocks. */
let blueCache = null;
export function genBlueDie(S = 2048) {
  if (blueCache) return blueCache;
  const c = mk(S, S), x = c.getContext('2d'), r = rng(808);
  x.fillStyle = '#0a0f20'; x.fillRect(0, 0, S, S);
  const N = 22, T = S / N, cx = S / 2;
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const X = i * T, Y = j * T;
    if (Math.abs(X + T / 2 - cx) < T * 0.95) continue;        // keep the bus lane clear
    const lower = j >= Math.round(N * 0.64);
    x.fillStyle = lower ? '#121831' : '#14204a'; x.fillRect(X + 1, Y + 1, T - 2, T - 2);
    for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) {
      const s = T * 0.24, px = X + T * 0.09 + a * T * 0.3, py = Y + T * 0.09 + b * T * 0.3;
      const l = (lower ? 32 : 46) + r() * 22;
      x.fillStyle = `hsl(${220 + r() * 12},${68 + r() * 18}%,${l}%)`; x.fillRect(px, py, s, s);
      x.fillStyle = 'rgba(205,225,255,.32)'; x.fillRect(px + s * 0.18, py + s * 0.18, s * 0.28, s * 0.28);
    }
    x.fillStyle = 'rgba(215,175,95,.32)'; x.fillRect(X + T * 0.47, Y + T * 0.06, T * 0.05, T * 0.88);
    x.fillStyle = 'rgba(225,232,255,.22)'; x.fillRect(X, Y, T, 1.5); x.fillRect(X, Y, 1.5, T);
    if (r() < 0.06) { x.fillStyle = 'rgba(190,215,255,.25)'; x.fillRect(X + 2, Y + 2, T - 4, T - 4); }   // bright reflective tiles
  }
  // dark lanes either side of the bus
  x.fillStyle = '#080b16'; x.fillRect(cx - T * 0.95, 0, T * 1.9, S);
  // logic blocks: brown/gray macros with gold routing
  const block = (X, Y, W, H, tone = '#1a1612') => {
    x.fillStyle = tone; x.fillRect(X, Y, W, H);
    const g = Math.max(10, W / 9);
    for (let yy = Y + 4; yy < Y + H - g / 2; yy += g * 0.9) for (let xx = X + 4; xx < X + W - g / 2; xx += g) {
      const v = 70 + r() * 70; x.fillStyle = r() < 0.15 ? `rgba(120,200,190,.55)` : `rgb(${v},${v - 6},${v - 18})`;
      x.fillRect(xx, yy, g * (0.5 + r() * 0.35), g * (0.45 + r() * 0.3));
    }
    x.strokeStyle = 'rgba(230,205,140,.55)'; x.lineWidth = Math.max(2, S / 900); x.strokeRect(X + 1, Y + 1, W - 2, H - 2);
  };
  block(cx - T * 1.4, 0, T * 2.8, T * 1.5, '#1c1813');
  block(cx - T * 1.9, S * 0.6, T * 3.8, T * 5.2, '#221d16');
  block(cx - T * 5.1, S * 0.63, T * 3, T * 4.4, '#120f0c');
  block(cx + T * 2.1, S * 0.63, T * 3, T * 4.4, '#120f0c');
  // glowing orange bus linking the two blocks
  const g = x.createLinearGradient(cx - T * 0.3, 0, cx + T * 0.3, 0);
  g.addColorStop(0, 'rgba(120,50,10,0)'); g.addColorStop(0.35, '#d9772a'); g.addColorStop(0.5, '#ffd08a'); g.addColorStop(0.65, '#d9772a'); g.addColorStop(1, 'rgba(120,50,10,0)');
  x.fillStyle = g; x.fillRect(cx - T * 0.3, T * 1.5, T * 0.6, S * 0.6 - T * 1.5);
  // die edge / seal ring
  x.strokeStyle = 'rgba(200,210,230,.5)'; x.lineWidth = S / 200; x.strokeRect(S / 400, S / 400, S - S / 200, S - S / 200);
  grain(x, S, S, 14, r);
  blueCache = c;
  return c;
}
