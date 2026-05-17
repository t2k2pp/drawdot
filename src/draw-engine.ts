import { ALLOWED_SIZES, type ApplyResult, type CanvasDocument, type CreateCanvasOptions, type DrawCommand, type PaletteSlot } from "./types.js";
import { inspectDocument, loadCanvasDocument, normalizeColor, saveCanvasDocument } from "./fs-utils.js";
import { FONT_3X5, GLYPH_HEIGHT, GLYPH_WIDTH } from "./font-3x5.js";
import { MISAKI_CELL, getMisakiGlyph } from "./font-misaki.js";

function assertSize(size: number): asserts size is (typeof ALLOWED_SIZES)[number] {
  if (!ALLOWED_SIZES.includes(size as (typeof ALLOWED_SIZES)[number])) {
    throw new Error(`size は ${ALLOWED_SIZES.join(", ")} のいずれかを指定してください: ${size}`);
  }
}

interface OpSpec {
  requiredInts: readonly string[];
  doc: string;
  example: Record<string, unknown>;
}

const OP_SPECS: Record<string, OpSpec> = {
  dot: {
    requiredInts: ["x", "y"],
    doc: "op, x, y (整数) と任意で color (例 '#ff8800') または slot ('primary'|'secondary')",
    example: { op: "dot", x: 5, y: 7, color: "#ff8800" },
  },
  line: {
    requiredInts: ["x1", "y1", "x2", "y2"],
    doc: "op, x1, y1, x2, y2 (整数)。 注: 始点は x/y ではなく x1/y1。 任意で color または slot、 thickness (1 以上の整数、 ペン太さ)",
    example: { op: "line", x1: 0, y1: 0, x2: 10, y2: 5, color: "#000000", thickness: 2 },
  },
  rect: {
    requiredInts: ["x", "y", "w", "h"],
    doc: "op, x, y, w, h (整数、 w/h は 1 以上) と任意で color または slot。 枠線のみ",
    example: { op: "rect", x: 2, y: 2, w: 4, h: 3, color: "#00ff00" },
  },
  "rect.fill": {
    requiredInts: ["x", "y", "w", "h"],
    doc: "op, x, y, w, h (整数、 w/h は 1 以上) と任意で color または slot。 塗り潰し矩形",
    example: { op: "rect.fill", x: 2, y: 2, w: 4, h: 3, color: "#00ff00" },
  },
  fill: {
    requiredInts: ["x", "y"],
    doc: "op, x, y (整数) と任意で color または slot。 同色領域を flood fill",
    example: { op: "fill", x: 0, y: 0, color: "#cccccc" },
  },
  erase: {
    requiredInts: ["x", "y"],
    doc: "op, x, y (整数) のみ。 color/slot は不要 (該当ピクセルを透明にする)",
    example: { op: "erase", x: 4, y: 4 },
  },
  "palette.set": {
    requiredInts: [],
    doc: "op, slot ('primary' か 'secondary'), color (hex 例 '#ff0000')",
    example: { op: "palette.set", slot: "primary", color: "#ff0000" },
  },
  circle: {
    requiredInts: ["cx", "cy", "r"],
    doc: "op, cx, cy, r (整数、 r ≥ 1) と任意で color/slot、 thickness (ペン太さ)。 円の輪郭のみ",
    example: { op: "circle", cx: 16, cy: 16, r: 6, color: "#0044ff" },
  },
  "circle.fill": {
    requiredInts: ["cx", "cy", "r"],
    doc: "op, cx, cy, r (整数、 r ≥ 1) と任意で color/slot。 塗り潰し円",
    example: { op: "circle.fill", cx: 16, cy: 16, r: 6, color: "#0044ff" },
  },
  ellipse: {
    requiredInts: ["cx", "cy", "rx", "ry"],
    doc: "op, cx, cy, rx, ry (整数、 rx/ry ≥ 1) と任意で color/slot、 thickness",
    example: { op: "ellipse", cx: 16, cy: 16, rx: 8, ry: 4, color: "#0044ff" },
  },
  "ellipse.fill": {
    requiredInts: ["cx", "cy", "rx", "ry"],
    doc: "op, cx, cy, rx, ry (整数、 rx/ry ≥ 1) と任意で color/slot",
    example: { op: "ellipse.fill", cx: 16, cy: 16, rx: 8, ry: 4, color: "#0044ff" },
  },
  polyline: {
    requiredInts: [],
    doc: "op, points (整数ペアの配列 [[x,y],...] 2点以上) と任意で color/slot、 thickness、 closed (true で始点に戻る)",
    example: { op: "polyline", points: [[0, 0], [5, 0], [5, 5]], color: "#000000", closed: true },
  },
  "polyline.fill": {
    requiredInts: [],
    doc: "op, points (整数ペアの配列 [[x,y],...] 3点以上、 多角形は自動で閉じる) と任意で color/slot。 塗り潰し多角形",
    example: { op: "polyline.fill", points: [[0, 0], [10, 0], [5, 8]], color: "#00ff88" },
  },
  "region.copy_paste": {
    requiredInts: ["srcX", "srcY", "w", "h", "dstX", "dstY"],
    doc: "op, srcX, srcY (コピー元左上), w, h (サイズ、 1 以上), dstX, dstY (貼り付け先左上) と任意で flipH/flipV (boolean、 反転)",
    example: { op: "region.copy_paste", srcX: 8, srcY: 8, w: 4, h: 4, dstX: 20, dstY: 8, flipH: true },
  },
  text: {
    requiredInts: ["x", "y"],
    doc: "op, x, y (整数、 左上), text (文字列) と任意で color/slot、 scale (拡大率 ≥ 1)、 spacing (字間ピクセル、 既定 1)、 font ('ascii'=3x5 ASCII 大文字のみ / 'jp'=8x8 美咲ゴシック、 ひらがな・カタカナ・漢字 JIS 第一水準対応、 既定 'ascii')",
    example: { op: "text", x: 2, y: 2, text: "HELLO", color: "#000000", scale: 1 },
  },
};

const SUPPORTED_OPS = Object.keys(OP_SPECS);

function validateDrawCommand(cmd: unknown, index: number): void {
  const opList = SUPPORTED_OPS.join(", ");
  if (typeof cmd !== "object" || cmd === null) {
    throw new Error(
      `commands[${index}]: object である必要があります (受信: ${JSON.stringify(cmd)})\n` +
      `利用可能な op: ${opList}\n` +
      `呼び出し例: ${JSON.stringify(OP_SPECS.dot.example)}`,
    );
  }
  const c = cmd as Record<string, unknown>;
  if (typeof c.op !== "string") {
    throw new Error(
      `commands[${index}]: op フィールド (文字列) が必要です。 利用可能: ${opList}\n` +
      `呼び出し例: ${JSON.stringify(OP_SPECS.dot.example)}\n` +
      `渡された値: ${JSON.stringify(c)}`,
    );
  }
  const spec = OP_SPECS[c.op];
  if (!spec) {
    throw new Error(
      `commands[${index}] op='${c.op}': 未対応の op です。 利用可能: ${opList}\n` +
      `渡された値: ${JSON.stringify(c)}`,
    );
  }
  const problems: string[] = [];
  for (const key of spec.requiredInts) {
    if (!Number.isInteger(c[key])) {
      problems.push(`${key} (整数) が不足または不正`);
    }
  }
  if (c.op === "palette.set") {
    if (c.slot !== "primary" && c.slot !== "secondary") {
      problems.push("slot ('primary' か 'secondary') が不足");
    }
    if (typeof c.color !== "string") {
      problems.push("color (hex 文字列、 例 '#ff0000') が不足");
    }
  }
  if ((c.op === "rect" || c.op === "rect.fill") && Number.isInteger(c.w) && Number.isInteger(c.h)) {
    if ((c.w as number) <= 0 || (c.h as number) <= 0) {
      problems.push("w, h は正の整数 (1 以上)");
    }
  }
  if ((c.op === "circle" || c.op === "circle.fill") && Number.isInteger(c.r) && (c.r as number) < 1) {
    problems.push("r は 1 以上の整数");
  }
  if ((c.op === "ellipse" || c.op === "ellipse.fill")) {
    if (Number.isInteger(c.rx) && (c.rx as number) < 1) problems.push("rx は 1 以上の整数");
    if (Number.isInteger(c.ry) && (c.ry as number) < 1) problems.push("ry は 1 以上の整数");
  }
  if (c.op === "region.copy_paste" && Number.isInteger(c.w) && Number.isInteger(c.h)) {
    if ((c.w as number) <= 0 || (c.h as number) <= 0) {
      problems.push("w, h は正の整数 (1 以上)");
    }
    if (c.flipH !== undefined && typeof c.flipH !== "boolean") problems.push("flipH は boolean");
    if (c.flipV !== undefined && typeof c.flipV !== "boolean") problems.push("flipV は boolean");
  }
  if (c.op === "polyline" || c.op === "polyline.fill") {
    const pts = c.points;
    if (!Array.isArray(pts)) {
      problems.push("points は [[x,y],...] の配列");
    } else {
      const minPts = c.op === "polyline.fill" ? 3 : 2;
      if (pts.length < minPts) problems.push(`points は ${minPts} 点以上必要 (受信: ${pts.length} 点)`);
      pts.forEach((p, pi) => {
        if (!Array.isArray(p) || p.length < 2 || !Number.isInteger(p[0]) || !Number.isInteger(p[1])) {
          problems.push(`points[${pi}] は [整数x, 整数y] の配列 (受信: ${JSON.stringify(p)})`);
        }
      });
      if (c.op === "polyline" && c.closed !== undefined && typeof c.closed !== "boolean") {
        problems.push("closed は boolean");
      }
    }
  }
  if (c.op === "text") {
    if (typeof c.text !== "string") problems.push("text (文字列) が不足");
    if (c.scale !== undefined && (!Number.isInteger(c.scale) || (c.scale as number) < 1)) problems.push("scale は 1 以上の整数");
    if (c.spacing !== undefined && !Number.isInteger(c.spacing)) problems.push("spacing は整数");
    if (c.font !== undefined && c.font !== "ascii" && c.font !== "jp") problems.push("font は 'ascii' か 'jp'");
  }
  if (c.thickness !== undefined) {
    if (!Number.isInteger(c.thickness) || (c.thickness as number) < 1) {
      problems.push("thickness は 1 以上の整数 (省略時 1)");
    }
  }
  if (problems.length > 0) {
    throw new Error(
      [
        `commands[${index}] op='${c.op}': ${problems.join(", ")}`,
        `引数仕様: ${spec.doc}`,
        `正しい呼び出し例: ${JSON.stringify(spec.example)}`,
        `渡された値: ${JSON.stringify(c)}`,
      ].join("\n"),
    );
  }
}

function indexFor(document: CanvasDocument, x: number, y: number): number {
  if (!Number.isInteger(x) || !Number.isInteger(y)) {
    throw new Error(`座標は整数である必要があります: (${x}, ${y})`);
  }
  if (x < 0 || y < 0 || x >= document.width || y >= document.height) {
    throw new Error(`座標がキャンバス範囲外です: (${x}, ${y}) / ${document.width}x${document.height}`);
  }
  return y * document.width + x;
}

function resolvePaletteColor(document: CanvasDocument, slot?: PaletteSlot, color?: string): string {
  if (color) return normalizeColor(color);
  if (slot) return normalizeColor(document.palette[slot]);
  return normalizeColor(document.palette.primary);
}

function setPixel(document: CanvasDocument, x: number, y: number, color: string): void {
  document.pixels[indexFor(document, x, y)] = normalizeColor(color);
}

function inBounds(document: CanvasDocument, x: number, y: number): boolean {
  return x >= 0 && y >= 0 && x < document.width && y < document.height;
}

function setPixelClipped(document: CanvasDocument, x: number, y: number, color: string): void {
  if (inBounds(document, x, y)) document.pixels[y * document.width + x] = color;
}

function stampBrush(document: CanvasDocument, cx: number, cy: number, thickness: number, color: string): void {
  if (thickness <= 1) {
    setPixel(document, cx, cy, color);
    return;
  }
  const half = Math.floor(thickness / 2);
  const startX = cx - half;
  const startY = cy - half;
  for (let dy = 0; dy < thickness; dy++) {
    for (let dx = 0; dx < thickness; dx++) {
      setPixelClipped(document, startX + dx, startY + dy, color);
    }
  }
}

function drawLine(document: CanvasDocument, x1: number, y1: number, x2: number, y2: number, color: string, thickness = 1): void {
  let x = x1;
  let y = y1;
  const dx = Math.abs(x2 - x1);
  const dy = Math.abs(y2 - y1);
  const sx = x1 < x2 ? 1 : -1;
  const sy = y1 < y2 ? 1 : -1;
  let err = dx - dy;

  while (true) {
    if (thickness > 1) {
      stampBrush(document, x, y, thickness, color);
    } else {
      setPixel(document, x, y, color);
    }
    if (x === x2 && y === y2) break;
    const e2 = err * 2;
    if (e2 > -dy) {
      err -= dy;
      x += sx;
    }
    if (e2 < dx) {
      err += dx;
      y += sy;
    }
  }
}

function drawCircle(document: CanvasDocument, cx: number, cy: number, r: number, color: string, thickness: number, fill: boolean): void {
  if (r < 1) throw new Error(`円の半径は 1 以上である必要があります: ${r}`);
  if (fill) {
    const r2 = r * r;
    for (let dy = -r; dy <= r; dy++) {
      const span = Math.floor(Math.sqrt(Math.max(0, r2 - dy * dy)));
      for (let dx = -span; dx <= span; dx++) {
        setPixelClipped(document, cx + dx, cy + dy, color);
      }
    }
    return;
  }
  // Midpoint circle algorithm
  let x = r;
  let y = 0;
  let err = 1 - r;
  const plot = (px: number, py: number): void => stampBrush(document, px, py, thickness, color);
  while (x >= y) {
    plot(cx + x, cy + y); plot(cx - x, cy + y);
    plot(cx + x, cy - y); plot(cx - x, cy - y);
    plot(cx + y, cy + x); plot(cx - y, cy + x);
    plot(cx + y, cy - x); plot(cx - y, cy - x);
    y++;
    if (err < 0) {
      err += 2 * y + 1;
    } else {
      x--;
      err += 2 * (y - x) + 1;
    }
  }
}

function drawEllipse(document: CanvasDocument, cx: number, cy: number, rx: number, ry: number, color: string, thickness: number, fill: boolean): void {
  if (rx < 1 || ry < 1) throw new Error(`楕円の半径は 1 以上である必要があります: rx=${rx}, ry=${ry}`);
  if (fill) {
    const rx2 = rx * rx;
    const ry2 = ry * ry;
    for (let dy = -ry; dy <= ry; dy++) {
      const inside = 1 - (dy * dy) / ry2;
      if (inside < 0) continue;
      const span = Math.floor(rx * Math.sqrt(inside));
      for (let dx = -span; dx <= span; dx++) {
        setPixelClipped(document, cx + dx, cy + dy, color);
      }
    }
    return;
  }
  // Midpoint ellipse (region 1 + region 2)
  const plot = (px: number, py: number): void => stampBrush(document, px, py, thickness, color);
  const plot4 = (px: number, py: number): void => {
    plot(cx + px, cy + py);
    plot(cx - px, cy + py);
    plot(cx + px, cy - py);
    plot(cx - px, cy - py);
  };
  let x = 0;
  let y = ry;
  const rx2 = rx * rx;
  const ry2 = ry * ry;
  let dx = 2 * ry2 * x;
  let dy = 2 * rx2 * y;
  let d1 = ry2 - rx2 * ry + 0.25 * rx2;
  while (dx < dy) {
    plot4(x, y);
    if (d1 < 0) {
      x++;
      dx += 2 * ry2;
      d1 += dx + ry2;
    } else {
      x++;
      y--;
      dx += 2 * ry2;
      dy -= 2 * rx2;
      d1 += dx - dy + ry2;
    }
  }
  let d2 = ry2 * (x + 0.5) * (x + 0.5) + rx2 * (y - 1) * (y - 1) - rx2 * ry2;
  while (y >= 0) {
    plot4(x, y);
    if (d2 > 0) {
      y--;
      dy -= 2 * rx2;
      d2 += rx2 - dy;
    } else {
      y--;
      x++;
      dx += 2 * ry2;
      dy -= 2 * rx2;
      d2 += dx - dy + rx2;
    }
  }
}

function drawPolyline(document: CanvasDocument, points: Array<[number, number]>, color: string, thickness: number, closed: boolean): void {
  for (let i = 1; i < points.length; i++) {
    drawLine(document, points[i - 1][0], points[i - 1][1], points[i][0], points[i][1], color, thickness);
  }
  if (closed && points.length >= 2) {
    const first = points[0];
    const last = points[points.length - 1];
    drawLine(document, last[0], last[1], first[0], first[1], color, thickness);
  }
}

function fillPolygon(document: CanvasDocument, points: Array<[number, number]>, color: string): void {
  if (points.length < 3) return;
  let minY = points[0][1];
  let maxY = points[0][1];
  for (const [, py] of points) {
    if (py < minY) minY = py;
    if (py > maxY) maxY = py;
  }
  minY = Math.max(0, minY);
  maxY = Math.min(document.height - 1, maxY);
  for (let y = minY; y <= maxY; y++) {
    const xs: number[] = [];
    for (let i = 0; i < points.length; i++) {
      const [x1, y1] = points[i];
      const [x2, y2] = points[(i + 1) % points.length];
      if ((y1 <= y && y2 > y) || (y2 <= y && y1 > y)) {
        const t = (y - y1) / (y2 - y1);
        xs.push(x1 + t * (x2 - x1));
      }
    }
    xs.sort((a, b) => a - b);
    for (let i = 0; i + 1 < xs.length; i += 2) {
      const xStart = Math.max(0, Math.ceil(xs[i]));
      const xEnd = Math.min(document.width - 1, Math.floor(xs[i + 1]));
      for (let x = xStart; x <= xEnd; x++) {
        document.pixels[y * document.width + x] = color;
      }
    }
  }
}

function drawTextAscii(document: CanvasDocument, x: number, y: number, text: string, color: string, scale: number, spacing: number): void {
  let cursorX = x;
  for (const rawCh of text) {
    const ch = rawCh.toUpperCase();
    const glyph = FONT_3X5[ch];
    if (glyph) {
      for (let gy = 0; gy < GLYPH_HEIGHT; gy++) {
        for (let gx = 0; gx < GLYPH_WIDTH; gx++) {
          if (glyph[gy][gx] !== " ") {
            for (let dy = 0; dy < scale; dy++) {
              for (let dx = 0; dx < scale; dx++) {
                setPixelClipped(document, cursorX + gx * scale + dx, y + gy * scale + dy, color);
              }
            }
          }
        }
      }
    }
    cursorX += (GLYPH_WIDTH + spacing) * scale;
  }
}

function drawTextJp(document: CanvasDocument, x: number, y: number, text: string, color: string, scale: number, spacing: number): void {
  let cursorX = x;
  for (const ch of text) {
    const cp = ch.codePointAt(0);
    if (cp === undefined || cp > 0xFFFF) {
      // 非対応 (サロゲートペア漢字や絵文字)。 空白扱いで進める
      cursorX += (MISAKI_CELL + spacing) * scale;
      continue;
    }
    const glyph = getMisakiGlyph(cp);
    if (glyph) {
      for (let gy = 0; gy < MISAKI_CELL; gy++) {
        const rowBits = glyph.rows[gy];
        for (let gx = 0; gx < MISAKI_CELL; gx++) {
          if (rowBits & (0x80 >> gx)) {
            for (let dy = 0; dy < scale; dy++) {
              for (let dx = 0; dx < scale; dx++) {
                setPixelClipped(document, cursorX + gx * scale + dx, y + gy * scale + dy, color);
              }
            }
          }
        }
      }
      cursorX += (glyph.dwidth + spacing) * scale;
    } else {
      // 字体なし。 全角分進める
      cursorX += (MISAKI_CELL + spacing) * scale;
    }
  }
}

function drawText(document: CanvasDocument, x: number, y: number, text: string, color: string, scale: number, spacing: number, font: "ascii" | "jp"): void {
  if (font === "jp") drawTextJp(document, x, y, text, color, scale, spacing);
  else drawTextAscii(document, x, y, text, color, scale, spacing);
}

function copyPasteRegion(
  document: CanvasDocument,
  srcX: number, srcY: number, w: number, h: number,
  dstX: number, dstY: number,
  flipH: boolean, flipV: boolean,
): void {
  const snapshot: string[] = new Array(w * h);
  for (let dy = 0; dy < h; dy++) {
    for (let dx = 0; dx < w; dx++) {
      const sx = srcX + dx;
      const sy = srcY + dy;
      snapshot[dy * w + dx] = inBounds(document, sx, sy)
        ? document.pixels[sy * document.width + sx]
        : "#00000000";
    }
  }
  for (let dy = 0; dy < h; dy++) {
    for (let dx = 0; dx < w; dx++) {
      const sx = flipH ? (w - 1 - dx) : dx;
      const sy = flipV ? (h - 1 - dy) : dy;
      const color = snapshot[sy * w + sx];
      setPixelClipped(document, dstX + dx, dstY + dy, color);
    }
  }
}

function drawRect(document: CanvasDocument, x: number, y: number, w: number, h: number, color: string, fill: boolean): void {
  if (!Number.isInteger(w) || !Number.isInteger(h) || w <= 0 || h <= 0) {
    throw new Error(`矩形サイズは正の整数である必要があります: ${w}x${h}`);
  }
  if (fill) {
    for (let py = y; py < y + h; py++) {
      for (let px = x; px < x + w; px++) {
        setPixel(document, px, py, color);
      }
    }
    return;
  }
  for (let px = x; px < x + w; px++) {
    setPixel(document, px, y, color);
    setPixel(document, px, y + h - 1, color);
  }
  for (let py = y; py < y + h; py++) {
    setPixel(document, x, py, color);
    setPixel(document, x + w - 1, py, color);
  }
}

function floodFill(document: CanvasDocument, x: number, y: number, nextColor: string): void {
  const startIndex = indexFor(document, x, y);
  const targetColor = normalizeColor(document.pixels[startIndex]);
  const replacement = normalizeColor(nextColor);
  if (targetColor === replacement) return;

  const queue: Array<[number, number]> = [[x, y]];
  while (queue.length > 0) {
    const current = queue.pop();
    if (!current) continue;
    const [cx, cy] = current;
    const idx = indexFor(document, cx, cy);
    if (normalizeColor(document.pixels[idx]) !== targetColor) continue;
    document.pixels[idx] = replacement;
    if (cx > 0) queue.push([cx - 1, cy]);
    if (cx + 1 < document.width) queue.push([cx + 1, cy]);
    if (cy > 0) queue.push([cx, cy - 1]);
    if (cy + 1 < document.height) queue.push([cx, cy + 1]);
  }
}

export function createCanvas(options: CreateCanvasOptions) {
  assertSize(options.size);
  const background = normalizeColor(options.background);
  const document: CanvasDocument = {
    version: 1,
    width: options.size,
    height: options.size,
    palette: {
      primary: "#000000ff",
      secondary: "#00000000",
    },
    pixels: Array.from({ length: options.size * options.size }, () => background),
  };
  saveCanvasDocument(options.canvasPath, document);
  return inspectDocument(options.canvasPath, document);
}

export function applyCommands(canvasPath: string, commands: DrawCommand[]): ApplyResult {
  if (!Array.isArray(commands)) {
    throw new Error(
      `commands は配列である必要があります (受信: ${typeof commands})\n` +
      `呼び出し例: [${JSON.stringify(OP_SPECS.dot.example)}]`,
    );
  }
  commands.forEach((cmd, i) => validateDrawCommand(cmd, i));
  const document = loadCanvasDocument(canvasPath);
  for (const command of commands) {
    switch (command.op) {
      case "palette.set":
        document.palette[command.slot] = normalizeColor(command.color);
        break;
      case "dot":
        setPixel(document, command.x, command.y, resolvePaletteColor(document, command.slot, command.color));
        break;
      case "erase":
        setPixel(document, command.x, command.y, "#00000000");
        break;
      case "line":
        drawLine(document, command.x1, command.y1, command.x2, command.y2, resolvePaletteColor(document, command.slot, command.color), command.thickness ?? 1);
        break;
      case "rect":
        drawRect(document, command.x, command.y, command.w, command.h, resolvePaletteColor(document, command.slot, command.color), false);
        break;
      case "rect.fill":
        drawRect(document, command.x, command.y, command.w, command.h, resolvePaletteColor(document, command.slot, command.color), true);
        break;
      case "fill":
        floodFill(document, command.x, command.y, resolvePaletteColor(document, command.slot, command.color));
        break;
      case "circle":
        drawCircle(document, command.cx, command.cy, command.r, resolvePaletteColor(document, command.slot, command.color), command.thickness ?? 1, false);
        break;
      case "circle.fill":
        drawCircle(document, command.cx, command.cy, command.r, resolvePaletteColor(document, command.slot, command.color), 1, true);
        break;
      case "ellipse":
        drawEllipse(document, command.cx, command.cy, command.rx, command.ry, resolvePaletteColor(document, command.slot, command.color), command.thickness ?? 1, false);
        break;
      case "ellipse.fill":
        drawEllipse(document, command.cx, command.cy, command.rx, command.ry, resolvePaletteColor(document, command.slot, command.color), 1, true);
        break;
      case "polyline":
        drawPolyline(document, command.points, resolvePaletteColor(document, command.slot, command.color), command.thickness ?? 1, command.closed ?? false);
        break;
      case "polyline.fill":
        fillPolygon(document, command.points, resolvePaletteColor(document, command.slot, command.color));
        break;
      case "region.copy_paste":
        copyPasteRegion(document, command.srcX, command.srcY, command.w, command.h, command.dstX, command.dstY, command.flipH ?? false, command.flipV ?? false);
        break;
      case "text":
        drawText(document, command.x, command.y, command.text, resolvePaletteColor(document, command.slot, command.color), command.scale ?? 1, command.spacing ?? 1, command.font ?? "ascii");
        break;
      default:
        throw new Error(`未対応のコマンドです: ${(command satisfies never) as never}`);
    }
    saveCanvasDocument(canvasPath, document);
  }
  return {
    ...inspectDocument(canvasPath, document),
    appliedCommands: commands.length,
  };
}

export function inspectCanvas(canvasPath: string) {
  return inspectDocument(canvasPath, loadCanvasDocument(canvasPath));
}
