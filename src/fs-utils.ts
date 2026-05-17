import * as fs from "node:fs";
import * as path from "node:path";
import { deflateSync } from "node:zlib";
import type { CanvasDocument, ColorString, InspectResult } from "./types.js";

export function assertAbsolutePath(targetPath: string, label: string): void {
  if (!path.isAbsolute(targetPath)) {
    throw new Error(`${label} には絶対パスを指定してください: ${targetPath}`);
  }
}

export function ensureParentDir(targetPath: string): void {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
}

export function pngPathForCanvas(canvasPath: string): string {
  return canvasPath.replace(/\.json$/i, "") + ".png";
}

function crc32(buffer: Buffer): number {
  let crc = ~0;
  for (let i = 0; i < buffer.length; i++) {
    crc ^= buffer[i];
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return ~crc >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBuffer = Buffer.from(type, "ascii");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])), 0);
  return Buffer.concat([length, typeBuffer, data, crc]);
}

function normalizeNibble(input: string): string {
  return input.split("").map((char) => char + char).join("");
}

export function normalizeColor(input: string): ColorString {
  const value = input.trim().toLowerCase();
  if (value === "transparent") return "#00000000";
  if (/^#[0-9a-f]{3}$/.test(value)) {
    return `#${normalizeNibble(value.slice(1))}ff`;
  }
  if (/^#[0-9a-f]{6}$/.test(value)) {
    return `${value}ff`;
  }
  if (/^#[0-9a-f]{8}$/.test(value)) {
    return value;
  }
  throw new Error(`不正な色指定です: ${input}`);
}

export function colorToRgba(color: string): [number, number, number, number] {
  const normalized = normalizeColor(color);
  return [
    Number.parseInt(normalized.slice(1, 3), 16),
    Number.parseInt(normalized.slice(3, 5), 16),
    Number.parseInt(normalized.slice(5, 7), 16),
    Number.parseInt(normalized.slice(7, 9), 16),
  ];
}

export function saveCanvasDocument(canvasPath: string, document: CanvasDocument): string {
  assertAbsolutePath(canvasPath, "canvasPath");
  ensureParentDir(canvasPath);
  fs.writeFileSync(canvasPath, JSON.stringify(document, null, 2));

  const pngPath = pngPathForCanvas(canvasPath);
  const width = document.width;
  const height = document.height;
  const raw = Buffer.alloc(height * (1 + width * 4));

  for (let y = 0; y < height; y++) {
    const rowStart = y * (1 + width * 4);
    raw[rowStart] = 0;
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = colorToRgba(document.pixels[y * width + x]);
      const offset = rowStart + 1 + x * 4;
      raw[offset] = r;
      raw[offset + 1] = g;
      raw[offset + 2] = b;
      raw[offset + 3] = a;
    }
  }

  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const idat = deflateSync(raw);
  const png = Buffer.concat([
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
  fs.writeFileSync(pngPath, png);
  return pngPath;
}

export function loadCanvasDocument(canvasPath: string): CanvasDocument {
  assertAbsolutePath(canvasPath, "canvasPath");
  if (!fs.existsSync(canvasPath)) {
    throw new Error(`キャンバスが存在しません: ${canvasPath}`);
  }
  const parsed = JSON.parse(fs.readFileSync(canvasPath, "utf-8")) as CanvasDocument;
  if (!Array.isArray(parsed.pixels) || typeof parsed.width !== "number" || typeof parsed.height !== "number") {
    throw new Error(`キャンバスJSONの形式が不正です: ${canvasPath}`);
  }
  return parsed;
}

/**
 * APNG (Animated PNG) を frames から組み立てて書き出す。
 *
 * 仕様: PNG (RFC 2083) の後方互換拡張で acTL / fcTL / fdAT chunks を IDAT 前後に挟む。
 *   - acTL: アニメ全体メタデータ (num_frames, num_plays)
 *   - fcTL: 各フレームの制御 (delay, dispose 等) — IDAT/fdAT の直前
 *   - 1 フレーム目: fcTL + IDAT (= default image としても使われる)
 *   - 2 フレーム目以降: fcTL + fdAT (sequence number 付き)
 *
 * 静的 PNG として開いた viewer では 1 フレーム目だけが見える (後方互換)。
 * APNG 対応 viewer (Chrome / Safari / Firefox / macOS Preview など) ではアニメ再生される。
 *
 * @param frames 各フレームの ColorString 配列 (length = width*height、 row-major)
 * @param width / height キャンバスサイズ (全フレーム共通)
 * @param apngPath 出力先絶対パス
 * @param frameDelayMs 各フレームの表示時間 ms (要素数 = frames.length。 短いなら最後の値で fill)
 * @param loopCount 0 = 無限ループ (default)
 */
export function saveApng(
  frames: ColorString[][],
  width: number,
  height: number,
  apngPath: string,
  frameDelayMs: number[],
  loopCount: number = 0,
): string {
  assertAbsolutePath(apngPath, "apngPath");
  ensureParentDir(apngPath);

  if (frames.length === 0) throw new Error("APNG: frames が空です");
  const expectedPixels = width * height;
  for (let i = 0; i < frames.length; i++) {
    if (frames[i].length !== expectedPixels) {
      throw new Error(`APNG: frame[${i}] のピクセル数が不正 (${frames[i].length} vs 期待 ${expectedPixels})`);
    }
  }

  // ─── 各 frame の raw filtered IDAT データを準備 ───
  const frameRaws: Buffer[] = frames.map((pixels) => {
    const raw = Buffer.alloc(height * (1 + width * 4));
    for (let y = 0; y < height; y++) {
      const rowStart = y * (1 + width * 4);
      raw[rowStart] = 0; // filter type = none
      for (let x = 0; x < width; x++) {
        const [r, g, b, a] = colorToRgba(pixels[y * width + x]);
        const off = rowStart + 1 + x * 4;
        raw[off] = r;
        raw[off + 1] = g;
        raw[off + 2] = b;
        raw[off + 3] = a;
      }
    }
    return deflateSync(raw);
  });

  // ─── IHDR ───
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type = RGBA truecolor
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  // ─── acTL (animation control) ───
  const acTL = Buffer.alloc(8);
  acTL.writeUInt32BE(frames.length, 0); // num_frames
  acTL.writeUInt32BE(loopCount, 4); // num_plays (0 = infinite)

  // ─── 各 frame の fcTL + IDAT/fdAT を組み立て ───
  const chunks: Buffer[] = [signature, pngChunk("IHDR", ihdr), pngChunk("acTL", acTL)];
  let sequenceNumber = 0;

  for (let i = 0; i < frames.length; i++) {
    // fcTL chunk
    const fcTL = Buffer.alloc(26);
    fcTL.writeUInt32BE(sequenceNumber++, 0);
    fcTL.writeUInt32BE(width, 4);
    fcTL.writeUInt32BE(height, 8);
    fcTL.writeUInt32BE(0, 12); // x_offset
    fcTL.writeUInt32BE(0, 16); // y_offset
    const delay = frameDelayMs[i] ?? frameDelayMs[frameDelayMs.length - 1] ?? 500;
    fcTL.writeUInt16BE(delay, 20); // delay numerator (ms)
    fcTL.writeUInt16BE(1000, 22); // delay denominator (1000 → numerator is ms)
    fcTL[24] = 0; // dispose_op = APNG_DISPOSE_OP_NONE (背景に戻さず次フレームを描く)
    fcTL[25] = 0; // blend_op = APNG_BLEND_OP_SOURCE (透明度を上書き)
    chunks.push(pngChunk("fcTL", fcTL));

    if (i === 0) {
      // 1 フレーム目は IDAT (sequence number なし、 default image を兼ねる)
      chunks.push(pngChunk("IDAT", frameRaws[i]));
    } else {
      // 2 フレーム目以降は fdAT (先頭に sequence number を付与)
      const fdAT = Buffer.concat([Buffer.alloc(4), frameRaws[i]]);
      fdAT.writeUInt32BE(sequenceNumber++, 0);
      chunks.push(pngChunk("fdAT", fdAT));
    }
  }

  chunks.push(pngChunk("IEND", Buffer.alloc(0)));
  fs.writeFileSync(apngPath, Buffer.concat(chunks));
  return apngPath;
}

export function inspectDocument(canvasPath: string, document: CanvasDocument): InspectResult {
  return {
    canvasPath,
    pngPath: pngPathForCanvas(canvasPath),
    width: document.width,
    height: document.height,
    palette: document.palette,
    nonTransparentPixels: document.pixels.filter((pixel) => normalizeColor(pixel).slice(7, 9) !== "00").length,
  };
}
