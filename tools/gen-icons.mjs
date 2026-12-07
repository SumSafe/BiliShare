/**
 * 生成扩展图标：以仓库根目录的 logo.png 作为唯一图案源，
 * 自动裁掉透明留白后等比缩放，输出 16 / 48 / 128 三档 PNG 到 src/icons/。
 *
 * 换 logo 只需替换根目录 logo.png，再执行 `npm run icons`。
 * 纯 Node 实现（zlib 解/编码 PNG + 盒式重采样），不依赖任何第三方库。
 */
import { inflateSync, deflateSync } from 'node:zlib';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE = path.join(ROOT, 'logo.png');
const OUT_DIR = path.join(ROOT, 'src', 'icons');
const SIZES = [16, 48, 128];
/** 图案占画布比例，给图标四周留一点呼吸空间 */
const FIT = 0.94;

// ---------------------------------------------------------------- PNG 解码

function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = c ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

/** 只支持 8 位、非隔行的常见 PNG（灰度 / 灰度+α / RGB / RGBA / 调色板） */
function decodePng(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('不是 PNG 文件');
  let ihdr = null;
  const idat = [];
  let palette = null;
  let trns = null;
  for (let o = 8; o < buf.length; ) {
    const len = buf.readUInt32BE(o);
    const type = buf.toString('ascii', o + 4, o + 8);
    const data = buf.subarray(o + 8, o + 8 + len);
    if (type === 'IHDR') {
      ihdr = {
        width: data.readUInt32BE(0),
        height: data.readUInt32BE(4),
        depth: data[8],
        colorType: data[9],
        interlace: data[12],
      };
    } else if (type === 'PLTE') palette = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    o += 12 + len;
  }
  if (!ihdr) throw new Error('PNG 缺少 IHDR');
  if (ihdr.depth !== 8) throw new Error(`只支持 8 位 PNG，实际 ${ihdr.depth} 位`);
  if (ihdr.interlace) throw new Error('不支持隔行 PNG');

  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ihdr.colorType];
  if (!channels) throw new Error(`不支持的 colorType: ${ihdr.colorType}`);

  const raw = inflateSync(Buffer.concat(idat));
  const { width, height } = ihdr;
  const stride = width * channels;
  const lines = Buffer.alloc(stride * height);
  const bpp = channels;

  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const cur = lines.subarray(y * stride, (y + 1) * stride);
    const prev = y > 0 ? lines.subarray((y - 1) * stride, y * stride) : null;
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0;
      const b = prev ? prev[i] : 0;
      const c = prev && i >= bpp ? prev[i - bpp] : 0;
      let v = src[i];
      switch (filter) {
        case 0: break;
        case 1: v += a; break;
        case 2: v += b; break;
        case 3: v += (a + b) >> 1; break;
        case 4: v += paeth(a, b, c); break;
        default: throw new Error(`未知 PNG 行过滤器: ${filter}`);
      }
      cur[i] = v & 0xff;
    }
  }

  // 统一转成 RGBA
  const rgba = Buffer.alloc(width * height * 4);
  for (let p = 0; p < width * height; p++) {
    const o = p * 4;
    let r, g, b, a = 255;
    if (ihdr.colorType === 6) {
      r = lines[p * 4]; g = lines[p * 4 + 1]; b = lines[p * 4 + 2]; a = lines[p * 4 + 3];
    } else if (ihdr.colorType === 2) {
      r = lines[p * 3]; g = lines[p * 3 + 1]; b = lines[p * 3 + 2];
    } else if (ihdr.colorType === 0) {
      r = g = b = lines[p];
    } else if (ihdr.colorType === 4) {
      r = g = b = lines[p * 2]; a = lines[p * 2 + 1];
    } else {
      const idx = lines[p];
      if (!palette) throw new Error('调色板 PNG 缺少 PLTE');
      r = palette[idx * 3]; g = palette[idx * 3 + 1]; b = palette[idx * 3 + 2];
      if (trns && idx < trns.length) a = trns[idx];
    }
    rgba[o] = r; rgba[o + 1] = g; rgba[o + 2] = b; rgba[o + 3] = a;
  }
  return { width, height, data: rgba };
}

// ---------------------------------------------------------------- PNG 编码

function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

function encodePng(width, height, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0;
    rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---------------------------------------------------------------- 图像处理

/** 找出非透明像素的包围盒，裁掉四周留白 */
function contentBox({ width, height, data }) {
  let x0 = width, y0 = height, x1 = -1, y1 = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] > 8) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < 0) throw new Error('logo.png 全透明，没有可用的图案');
  return { x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 };
}

/**
 * 盒式重采样（区域平均），按预乘 α 累积以避免半透明边缘出现暗边。
 * 缩小时每个目标像素覆盖的源像素按覆盖面积加权。
 */
function resizeArea(src, box, dw, dh) {
  const out = Buffer.alloc(dw * dh * 4);
  const { data, width } = src;
  const sx = box.width / dw;
  const sy = box.height / dh;

  for (let dy = 0; dy < dh; dy++) {
    const y0 = box.y + dy * sy;
    const y1 = y0 + sy;
    const iy0 = Math.floor(y0);
    const iy1 = Math.min(Math.ceil(y1), box.y + box.height);
    for (let dx = 0; dx < dw; dx++) {
      const x0 = box.x + dx * sx;
      const x1 = x0 + sx;
      const ix0 = Math.floor(x0);
      const ix1 = Math.min(Math.ceil(x1), box.x + box.width);

      let wsum = 0, asum = 0, rsum = 0, gsum = 0, bsum = 0;
      for (let y = iy0; y < iy1; y++) {
        const wy = Math.min(y + 1, y1) - Math.max(y, y0);
        if (wy <= 0) continue;
        for (let x = ix0; x < ix1; x++) {
          const wx = Math.min(x + 1, x1) - Math.max(x, x0);
          if (wx <= 0) continue;
          const w = wx * wy;
          const o = (y * width + x) * 4;
          const a = data[o + 3];
          wsum += w;
          asum += a * w;
          rsum += data[o] * a * w;
          gsum += data[o + 1] * a * w;
          bsum += data[o + 2] * a * w;
        }
      }
      const o = (dy * dw + dx) * 4;
      if (wsum > 0 && asum > 0) {
        out[o] = Math.round(rsum / asum);
        out[o + 1] = Math.round(gsum / asum);
        out[o + 2] = Math.round(bsum / asum);
        out[o + 3] = Math.round(asum / wsum);
      }
    }
  }
  return out;
}

/** 把图案等比缩放后居中放到 size×size 的透明画布上 */
function renderIcon(src, box, size) {
  const inner = Math.max(1, Math.round(size * FIT));
  const scale = Math.min(inner / box.width, inner / box.height);
  const cw = Math.max(1, Math.round(box.width * scale));
  const ch = Math.max(1, Math.round(box.height * scale));
  const scaled = resizeArea(src, box, cw, ch);

  const canvas = Buffer.alloc(size * size * 4);
  const ox = Math.floor((size - cw) / 2);
  const oy = Math.floor((size - ch) / 2);
  for (let y = 0; y < ch; y++) {
    const ty = y + oy;
    if (ty < 0 || ty >= size) continue;
    for (let x = 0; x < cw; x++) {
      const tx = x + ox;
      if (tx < 0 || tx >= size) continue;
      const s = (y * cw + x) * 4;
      const d = (ty * size + tx) * 4;
      canvas[d] = scaled[s];
      canvas[d + 1] = scaled[s + 1];
      canvas[d + 2] = scaled[s + 2];
      canvas[d + 3] = scaled[s + 3];
    }
  }
  return canvas;
}

// ---------------------------------------------------------------- 主流程

if (!existsSync(SOURCE)) throw new Error(`找不到 ${path.relative(ROOT, SOURCE)}，请先把 logo 图片放到仓库根目录`);

const source = decodePng(readFileSync(SOURCE));
const box = contentBox(source);
console.log(`[icons] 源图 ${source.width}×${source.height}，有效图案 ${box.width}×${box.height}`);

mkdirSync(OUT_DIR, { recursive: true });
for (const size of SIZES) {
  const rgba = renderIcon(source, box, size);
  const file = path.join(OUT_DIR, `icon${size}.png`);
  writeFileSync(file, encodePng(size, size, rgba));
  console.log(`[icons] wrote ${path.relative(ROOT, file)}`);
}
