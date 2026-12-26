/**
 * Zero-dependency icon generator creating crisp 256x256 assets/icon.png and assets/icon.ico
 * for Windows desktop, tray, and electron-builder NSIS packaging.
 */
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const SIZE = 256;

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function createStudioIconRgba(size) {
  const pixels = Buffer.alloc(size * size * 4);
  const half = size / 2;
  const cornerR = size * 0.22;
  const outerPad = size * 0.06;
  const innerLimit = half - outerPad - cornerR;

  const ringOuter = size * 0.27;
  const ringInner = size * 0.225;
  const dotRadius = size * 0.145;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const dx = x + 0.5 - half;
      const dy = y + 0.5 - half;

      // Signed distance to rounded square background
      const qx = Math.abs(dx) - innerLimit;
      const qy = Math.abs(dy) - innerLimit;
      const roundedDist =
        Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - cornerR;

      if (roundedDist > 1) {
        pixels[idx + 3] = 0;
        continue;
      }

      const bgAlpha = roundedDist <= 0 ? 1 : Math.max(0, 1 - roundedDist);

      // Matte obsidian gradient background
      const t = y / size;
      let r = Math.round(28 - t * 12);
      let g = Math.round(33 - t * 13);
      let b = Math.round(41 - t * 14);

      // Subtle rim highlight near outer rounded border
      if (roundedDist > -3.5) {
        r = Math.min(255, r + 28);
        g = Math.min(255, g + 30);
        b = Math.min(255, b + 34);
      }

      const distCenter = Math.hypot(dx, dy);

      // Crisp studio outer record ring
      if (distCenter <= ringOuter + 1 && distCenter >= ringInner - 1) {
        const edge = Math.min(
          Math.max(0, ringOuter + 1 - distCenter),
          Math.max(0, distCenter - (ringInner - 1)),
          1
        );
        r = Math.round(r * (1 - edge) + 230 * edge);
        g = Math.round(g * (1 - edge) + 234 * edge);
        b = Math.round(b * (1 - edge) + 240 * edge);
      }

      // Broadcast crimson center dot
      if (distCenter <= dotRadius + 1) {
        const edge = Math.min(Math.max(0, dotRadius + 1 - distCenter), 1);
        r = Math.round(r * (1 - edge) + 239 * edge);
        g = Math.round(g * (1 - edge) + 68 * edge);
        b = Math.round(b * (1 - edge) + 68 * edge);
      }

      pixels[idx] = r;
      pixels[idx + 1] = g;
      pixels[idx + 2] = b;
      pixels[idx + 3] = Math.round(bgAlpha * 255);
    }
  }

  return pixels;
}

function encodePng(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // Filter type 0 (None)
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const compressed = zlib.deflateSync(raw, { level: 9 });

  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

function wrapPngAsIco(pngBuf) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // ICO type
  header.writeUInt16LE(1, 4); // 1 image

  const dir = Buffer.alloc(16);
  dir[0] = 0; // 256px width (0 means 256 in ICO)
  dir[1] = 0; // 256px height
  dir[2] = 0; // color palette
  dir[3] = 0; // reserved
  dir.writeUInt16LE(1, 4); // planes
  dir.writeUInt16LE(32, 6); // bits per pixel
  dir.writeUInt32LE(pngBuf.length, 8); // image size
  dir.writeUInt32LE(header.length + dir.length, 12); // image offset

  return Buffer.concat([header, dir, pngBuf]);
}

function main() {
  const assetsDir = path.join(__dirname, '../assets');
  fs.mkdirSync(assetsDir, { recursive: true });

  const rgba = createStudioIconRgba(SIZE);
  const pngBuf = encodePng(SIZE, SIZE, rgba);
  const icoBuf = wrapPngAsIco(pngBuf);

  fs.writeFileSync(path.join(assetsDir, 'icon.png'), pngBuf);
  fs.writeFileSync(path.join(assetsDir, 'icon.ico'), icoBuf);
  console.log('Generated assets/icon.png and assets/icon.ico');
}

main();
