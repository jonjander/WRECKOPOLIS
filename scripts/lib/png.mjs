// Minimal PNG codec + resampler for build-time icon generation (pure Node: zlib only, no dependencies).
//   decodePng(buf) -> {width, height, data: Uint8Array RGBA}     (8-bit gray / gray+alpha / RGB / RGBA / palette, non-interlaced)
//   encodePng({width, height, data}) -> Buffer                     (RGBA, filter "up"/none per row, zlib level 9)
//   resize(img, w, h) -> img                                       (premultiplied-alpha area/bilinear resampling)
//   canvas(w, h, fill(x, y) -> [r,g,b,a]) -> img ; drawOver(dst, src, ox, oy) alpha-composites src onto dst
import zlib from 'node:zlib';

const SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(buf) { let c = 0xffffffff; for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

export function decodePng(buf) {
  if (!buf.subarray(0, 8).equals(SIG)) throw new Error('not a PNG');
  let off = 8, w = 0, h = 0, depth = 0, ctype = 0, interlace = 0, palette = null, trns = null;
  const idat = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off), type = buf.toString('latin1', off + 4, off + 8), data = buf.subarray(off + 8, off + 8 + len);
    off += 12 + len;
    if (type === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); depth = data[8]; ctype = data[9]; interlace = data[12]; }
    else if (type === 'PLTE') palette = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
  }
  if (depth !== 8 || interlace) throw new Error(`unsupported PNG (depth ${depth}, interlace ${interlace})`);
  const ch = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ctype];
  if (!ch) throw new Error('unsupported PNG color type ' + ctype);
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = w * ch, px = new Uint8Array(stride * h);
  let prev = new Uint8Array(stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const out = px.subarray(y * stride, (y + 1) * stride);
    for (let i = 0; i < stride; i++) {
      const a = i >= ch ? out[i - ch] : 0, b = prev[i], c = i >= ch ? prev[i - ch] : 0;
      let v = row[i];
      if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      out[i] = v & 255;
    }
    prev = out;
  }
  const rgba = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const s = i * ch, d = i * 4;
    if (ctype === 6) { rgba[d] = px[s]; rgba[d + 1] = px[s + 1]; rgba[d + 2] = px[s + 2]; rgba[d + 3] = px[s + 3]; }
    else if (ctype === 2) { rgba[d] = px[s]; rgba[d + 1] = px[s + 1]; rgba[d + 2] = px[s + 2]; rgba[d + 3] = 255; }
    else if (ctype === 0) { rgba[d] = rgba[d + 1] = rgba[d + 2] = px[s]; rgba[d + 3] = 255; }
    else if (ctype === 4) { rgba[d] = rgba[d + 1] = rgba[d + 2] = px[s]; rgba[d + 3] = px[s + 1]; }
    else { const k = px[s]; rgba[d] = palette[k * 3]; rgba[d + 1] = palette[k * 3 + 1]; rgba[d + 2] = palette[k * 3 + 2]; rgba[d + 3] = trns && k < trns.length ? trns[k] : 255; }
  }
  return { width: w, height: h, data: rgba };
}

function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

export function encodePng({ width: w, height: h, data }) {
  const stride = w * 4, raw = Buffer.alloc((stride + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (stride + 1)] = y ? 2 : 0; // "up" filter compresses flat icon art well
    for (let i = 0; i < stride; i++) {
      const v = data[y * stride + i], up = y ? data[(y - 1) * stride + i] : 0;
      raw[y * (stride + 1) + 1 + i] = (v - up) & 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([SIG, chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

/** Resample with premultiplied alpha: area average when shrinking, bilinear (tent filter) when enlarging. */
export function resize(img, W, H) {
  const { width: w, height: h, data } = img;
  const out = new Uint8Array(W * H * 4);
  const sx = w / W, sy = h / H;
  const fx = Math.max(1, sx), fy = Math.max(1, sy); // filter radius in source pixels
  for (let y = 0; y < H; y++) {
    const cy = (y + 0.5) * sy - 0.5;
    const y0 = Math.max(0, Math.floor(cy - fy + 0.5)), y1 = Math.min(h - 1, Math.ceil(cy + fy - 0.5));
    for (let x = 0; x < W; x++) {
      const cx = (x + 0.5) * sx - 0.5;
      const x0 = Math.max(0, Math.floor(cx - fx + 0.5)), x1 = Math.min(w - 1, Math.ceil(cx + fx - 0.5));
      let r = 0, g = 0, b = 0, a = 0, ws = 0;
      for (let yy = y0; yy <= y1; yy++) {
        const wy = Math.max(0, 1 - Math.abs(yy - cy) / fy);
        if (!wy) continue;
        for (let xx = x0; xx <= x1; xx++) {
          const wx = Math.max(0, 1 - Math.abs(xx - cx) / fx);
          if (!wx) continue;
          const k = wx * wy, i = (yy * w + xx) * 4, al = data[i + 3] / 255;
          r += data[i] * al * k; g += data[i + 1] * al * k; b += data[i + 2] * al * k; a += al * k; ws += k;
        }
      }
      const o = (y * W + x) * 4;
      if (ws > 0 && a > 0) { out[o] = Math.round(r / a); out[o + 1] = Math.round(g / a); out[o + 2] = Math.round(b / a); out[o + 3] = Math.round(255 * a / ws); }
    }
  }
  return { width: W, height: H, data: out };
}

export function canvas(W, H, fill) {
  const data = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const c = fill(x, y); data.set([c[0], c[1], c[2], c[3] ?? 255], (y * W + x) * 4); }
  return { width: W, height: H, data };
}

/** Alpha-composite src onto dst (in place) with src's top-left at (ox, oy). */
export function drawOver(dst, src, ox, oy) {
  for (let y = 0; y < src.height; y++) {
    const dy = y + oy; if (dy < 0 || dy >= dst.height) continue;
    for (let x = 0; x < src.width; x++) {
      const dx = x + ox; if (dx < 0 || dx >= dst.width) continue;
      const s = (y * src.width + x) * 4, d = (dy * dst.width + dx) * 4;
      const sa = src.data[s + 3] / 255, da = dst.data[d + 3] / 255, oa = sa + da * (1 - sa);
      if (oa <= 0) continue;
      for (let c = 0; c < 3; c++) dst.data[d + c] = Math.round((src.data[s + c] * sa + dst.data[d + c] * da * (1 - sa)) / oa);
      dst.data[d + 3] = Math.round(oa * 255);
    }
  }
  return dst;
}
