// BDF -> compact binary -> base64 TS embedding
// Misaki Gothic 8x8: FONTBOUNDINGBOX = 8 8 0 -2 (cell BDF y range: -2..5)
// Screen y = 5 - bdf_y (top of cell = bdf y=5 = screen y=0)
import fs from 'node:fs';

const BDF_PATH = '/tmp/misaki/misaki_gothic.bdf';
const OUT_BIN = '/tmp/misaki/misaki-gothic.bin';
const OUT_TS = '/tmp/misaki/misaki-gothic-data.ts';
const CELL_H = 8;
const CELL_W = 8;
const FONT_ASCENT = 6;  // from FONT_ASCENT property; top of cell = bdf y=5 since BBOX y_off=-2

const src = fs.readFileSync(BDF_PATH, 'utf8');
const lines = src.split('\n');

const glyphs = [];  // { codepoint, dwidth, bitmap: Uint8Array(8) }

let i = 0;
while (i < lines.length) {
  const line = lines[i];
  if (line.startsWith('STARTCHAR')) {
    let codepoint = -1, dwidth = 0, bbw = 0, bbh = 0, bbxoff = 0, bbyoff = 0;
    const bmpBytes = [];
    let inBitmap = false;
    while (++i < lines.length) {
      const l = lines[i].trim();
      if (l.startsWith('ENCODING')) codepoint = parseInt(l.split(/\s+/)[1], 10);
      else if (l.startsWith('DWIDTH')) dwidth = parseInt(l.split(/\s+/)[1], 10);
      else if (l.startsWith('BBX')) {
        const p = l.split(/\s+/);
        bbw = parseInt(p[1], 10);
        bbh = parseInt(p[2], 10);
        bbxoff = parseInt(p[3], 10);
        bbyoff = parseInt(p[4], 10);
      } else if (l === 'BITMAP') {
        inBitmap = true;
      } else if (l === 'ENDCHAR') {
        break;
      } else if (inBitmap) {
        bmpBytes.push(parseInt(l, 16));
      }
    }
    if (codepoint < 0 || codepoint > 0xFFFF) { i++; continue; }
    // 8x8 cell, top row = screen y=0 = BDF y=5
    // Glyph top-left in screen: x=bbxoff, y = 5 - (bbyoff + bbh - 1) = 6 - bbyoff - bbh
    const cellTopY = 6 - bbyoff - bbh;
    const cellLeftX = bbxoff;
    const cell = new Uint8Array(CELL_H);  // each byte = 8 pixel row (MSB = leftmost)
    for (let row = 0; row < bbh; row++) {
      const screenY = cellTopY + row;
      if (screenY < 0 || screenY >= CELL_H) continue;
      const byte = bmpBytes[row] ?? 0;
      // BDF bitmap row: bbw bits, MSB aligned in byte
      for (let col = 0; col < bbw; col++) {
        const bit = (byte >> (7 - col)) & 1;
        if (!bit) continue;
        const screenX = cellLeftX + col;
        if (screenX < 0 || screenX >= CELL_W) continue;
        cell[screenY] |= (0x80 >> screenX);
      }
    }
    glyphs.push({ codepoint, dwidth, cell });
  }
  i++;
}

glyphs.sort((a, b) => a.codepoint - b.codepoint);
console.log(`parsed ${glyphs.length} glyphs`);

// Binary layout: each entry = u16 codepoint LE + u8 dwidth + 8 bytes cell = 11 bytes
const buf = Buffer.alloc(glyphs.length * 11);
let off = 0;
for (const g of glyphs) {
  buf.writeUInt16LE(g.codepoint, off); off += 2;
  buf.writeUInt8(g.dwidth, off); off += 1;
  for (let r = 0; r < 8; r++) { buf.writeUInt8(g.cell[r], off++); }
}
fs.writeFileSync(OUT_BIN, buf);
console.log(`binary size: ${buf.length} bytes (${(buf.length/1024).toFixed(1)}KB)`);

const b64 = buf.toString('base64');
console.log(`base64 size: ${b64.length} chars (${(b64.length/1024).toFixed(1)}KB)`);

// Spot check
const aIdx = glyphs.findIndex(g => g.codepoint === 0x41);
const akIdx = glyphs.findIndex(g => g.codepoint === 0x3042);  // あ
const aaIdx = glyphs.findIndex(g => g.codepoint === 0x30A2);  // ア
const kanjiIdx = glyphs.findIndex(g => g.codepoint === 0x4E00);  // 一
console.log(`'A' (U+0041): dwidth=${glyphs[aIdx]?.dwidth}, rows=`);
if (aIdx>=0) for (const r of glyphs[aIdx].cell) console.log('  ' + r.toString(2).padStart(8,'0').replace(/0/g,'·').replace(/1/g,'█'));
console.log(`'あ' (U+3042): dwidth=${glyphs[akIdx]?.dwidth}, rows=`);
if (akIdx>=0) for (const r of glyphs[akIdx].cell) console.log('  ' + r.toString(2).padStart(8,'0').replace(/0/g,'·').replace(/1/g,'█'));
console.log(`'ア' (U+30A2): dwidth=${glyphs[aaIdx]?.dwidth}, rows=`);
if (aaIdx>=0) for (const r of glyphs[aaIdx].cell) console.log('  ' + r.toString(2).padStart(8,'0').replace(/0/g,'·').replace(/1/g,'█'));
console.log(`'一' (U+4E00): dwidth=${glyphs[kanjiIdx]?.dwidth}, rows=`);
if (kanjiIdx>=0) for (const r of glyphs[kanjiIdx].cell) console.log('  ' + r.toString(2).padStart(8,'0').replace(/0/g,'·').replace(/1/g,'█'));

fs.writeFileSync(OUT_TS, `// Auto-generated from misaki_gothic.bdf (Num Kadoma, 2002-2021)
// License: see drawDot Cli/THIRD_PARTY_LICENSES.md
// Binary layout per entry: u16 codepoint (LE) + u8 dwidth + 8 bytes (each = 8-pixel row, MSB=left)
export const MISAKI_GOTHIC_8X8_B64 = ${JSON.stringify(b64)};
export const MISAKI_GOTHIC_GLYPH_COUNT = ${glyphs.length};
export const MISAKI_GOTHIC_ENTRY_BYTES = 11;
`);
console.log(`wrote ${OUT_TS}`);
