// 美咲ゴシック 8x8 ローダ。 font-misaki-data.ts (base64) を Map にデコードする。
import { MISAKI_GOTHIC_8X8_B64, MISAKI_GOTHIC_ENTRY_BYTES } from "./font-misaki-data.js";

export interface MisakiGlyph {
  dwidth: number;       // 4 (halfwidth) or 8 (fullwidth)
  rows: Uint8Array;     // 8 bytes, each = 8-pixel row (MSB = left)
}

let cache: Map<number, MisakiGlyph> | null = null;

function decode(): Map<number, MisakiGlyph> {
  const buf = Buffer.from(MISAKI_GOTHIC_8X8_B64, "base64");
  const map = new Map<number, MisakiGlyph>();
  const count = Math.floor(buf.length / MISAKI_GOTHIC_ENTRY_BYTES);
  for (let i = 0; i < count; i++) {
    const off = i * MISAKI_GOTHIC_ENTRY_BYTES;
    const codepoint = buf.readUInt16LE(off);
    const dwidth = buf.readUInt8(off + 2);
    const rows = new Uint8Array(8);
    for (let r = 0; r < 8; r++) rows[r] = buf.readUInt8(off + 3 + r);
    map.set(codepoint, { dwidth, rows });
  }
  return map;
}

export function getMisakiGlyph(codepoint: number): MisakiGlyph | undefined {
  if (!cache) cache = decode();
  return cache.get(codepoint);
}

export const MISAKI_CELL = 8;
