import { mkdtempSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { applyCommands, createCanvas, inspectCanvas } from "../src/draw-engine.js";
import { loadCanvasDocument } from "../src/fs-utils.js";
import { createRefinementSession, refineWithVisionFeedback, getDefaultSessionPath, buildVisionPrompt } from "../src/refinement-engine.js";

function tempCanvas(name: string): string {
  return join(mkdtempSync(join(tmpdir(), "drawdot-")), `${name}.json`);
}

describe("drawDot CLI engine", () => {
  it("creates all allowed square sizes", () => {
    for (const size of [8, 16, 32, 64, 128] as const) {
      const canvasPath = tempCanvas(`size-${size}`);
      const result = createCanvas({ canvasPath, size, background: "transparent" });
      expect(result.width).toBe(size);
      expect(result.height).toBe(size);
      expect(existsSync(canvasPath)).toBe(true);
      expect(existsSync(result.pngPath)).toBe(true);
    }
  });

  it("applies palette, dot, line, rect, fill rect, fill, erase in one request", () => {
    const canvasPath = tempCanvas("ops");
    createCanvas({ canvasPath, size: 16, background: "transparent" });
    const result = applyCommands(canvasPath, [
      { op: "palette.set", slot: "primary", color: "#ff0000" },
      { op: "palette.set", slot: "secondary", color: "#00ff00" },
      { op: "dot", x: 1, y: 1 },
      { op: "line", x1: 0, y1: 0, x2: 3, y2: 3, slot: "secondary" },
      { op: "rect", x: 5, y: 5, w: 4, h: 4, color: "#0000ff" },
      { op: "rect.fill", x: 10, y: 10, w: 2, h: 2, color: "#ffff00" },
      { op: "fill", x: 15, y: 15, color: "#123456" },
      { op: "erase", x: 1, y: 1 },
    ]);
    expect(result.appliedCommands).toBe(8);
    const doc = loadCanvasDocument(canvasPath);
    expect(doc.palette.primary).toBe("#ff0000ff");
    expect(doc.palette.secondary).toBe("#00ff00ff");
    expect(doc.pixels[0]).toBe("#00ff00ff");
    expect(doc.pixels[1 + doc.width]).toBe("#00000000");
    expect(doc.pixels[5 + doc.width * 5]).toBe("#0000ffff");
    expect(doc.pixels[10 + doc.width * 10]).toBe("#ffff00ff");
    expect(doc.pixels[15 + doc.width * 15]).toBe("#123456ff");
    expect(existsSync(result.pngPath)).toBe(true);
  });

  describe("apply_commands 引数検証エラー", () => {
    function expectErr(cmd: unknown, mustInclude: string[]): void {
      const canvasPath = tempCanvas("err");
      createCanvas({ canvasPath, size: 16, background: "transparent" });
      let caught: Error | null = null;
      try {
        applyCommands(canvasPath, [cmd] as never);
      } catch (e) {
        caught = e as Error;
      }
      expect(caught, `error expected for ${JSON.stringify(cmd)}`).not.toBeNull();
      const msg = caught!.message;
      for (const needle of mustInclude) {
        expect(msg, `error msg must include "${needle}"\n--- full msg ---\n${msg}`).toContain(needle);
      }
    }

    it("dot: x/y 不足", () => {
      expectErr({ op: "dot", color: "#000" }, ["commands[0]", "op='dot'", "x", "y", "正しい呼び出し例", `"op":"dot"`]);
    });
    it("line: x/y/x2/y2 で渡すと x1/y1 不足エラー (実例の失敗パターン)", () => {
      expectErr(
        { op: "line", x: 7, y: 9, x2: 9, y2: 9, color: "#5A3A26" },
        ["commands[0]", "op='line'", "x1", "y1", `"x1":0`, `"y1":0`],
      );
    });
    it("line: 正しく x1/y1/x2/y2 を渡せば成功", () => {
      const canvasPath = tempCanvas("line-ok");
      createCanvas({ canvasPath, size: 16, background: "transparent" });
      const result = applyCommands(canvasPath, [
        { op: "line", x1: 0, y1: 0, x2: 5, y2: 5, color: "#123456" },
      ]);
      expect(result.appliedCommands).toBe(1);
    });
    it("rect: w/h 不足", () => {
      expectErr({ op: "rect", x: 1, y: 1, color: "#000" }, ["op='rect'", "w", "h", `"w":4`, `"h":3`]);
    });
    it("rect.fill: w が 0 だと正の整数エラー", () => {
      expectErr({ op: "rect.fill", x: 1, y: 1, w: 0, h: 3, color: "#000" }, ["op='rect.fill'", "w, h は正の整数"]);
    });
    it("fill: x/y 不足", () => {
      expectErr({ op: "fill", color: "#000" }, ["op='fill'", "x", "y", `"op":"fill"`]);
    });
    it("erase: x/y 不足", () => {
      expectErr({ op: "erase" }, ["op='erase'", "x", "y", `"op":"erase"`]);
    });
    it("palette.set: slot/color 不足", () => {
      expectErr({ op: "palette.set" }, ["op='palette.set'", "slot", "color", `"slot":"primary"`]);
    });
    it("palette.set: slot が不正値", () => {
      expectErr({ op: "palette.set", slot: "tertiary", color: "#fff" }, ["op='palette.set'", "slot"]);
    });
    it("未対応 op", () => {
      expectErr({ op: "unknown_op", x: 0, y: 0 }, ["op='unknown_op'", "未対応", "dot", "line", "palette.set"]);
    });
    it("op フィールドが無い", () => {
      expectErr({ x: 0, y: 0 }, ["commands[0]", "op", "利用可能"]);
    });
    it("バッチ内の 2 番目が不正でも index が正しい", () => {
      expectErr(
        { op: "line", x: 0, y: 0, x2: 5, y2: 5 },
        ["commands[0]", "op='line'"],
      );
      // 配列の2番目で検証されることを確認
      const canvasPath = tempCanvas("batch-idx");
      createCanvas({ canvasPath, size: 16, background: "transparent" });
      let caught: Error | null = null;
      try {
        applyCommands(canvasPath, [
          { op: "dot", x: 0, y: 0, color: "#000" },
          { op: "line", x: 0, y: 0, x2: 5, y2: 5 } as never,
        ]);
      } catch (e) { caught = e as Error; }
      expect(caught?.message).toContain("commands[1]");
    });
    it("検証エラー時は1コマンドも適用されない (アトミック)", () => {
      const canvasPath = tempCanvas("atomic");
      createCanvas({ canvasPath, size: 16, background: "transparent" });
      try {
        applyCommands(canvasPath, [
          { op: "dot", x: 0, y: 0, color: "#ff0000" },
          { op: "line", x: 0, y: 0, x2: 5, y2: 5 } as never,
        ]);
      } catch {}
      const doc = loadCanvasDocument(canvasPath);
      expect(doc.pixels[0]).toBe("#00000000");
    });
  });

  describe("new shape ops", () => {
    function pixelAt(canvasPath: string, x: number, y: number): string {
      const doc = loadCanvasDocument(canvasPath);
      return doc.pixels[y * doc.width + x];
    }
    it("circle outline draws perimeter and leaves center untouched", () => {
      const canvasPath = tempCanvas("circle");
      createCanvas({ canvasPath, size: 16, background: "transparent" });
      applyCommands(canvasPath, [
        { op: "circle", cx: 8, cy: 8, r: 4, color: "#ff0000" },
      ]);
      // center is empty
      expect(pixelAt(canvasPath, 8, 8)).toBe("#00000000");
      // 4 cardinal points should be on the perimeter
      expect(pixelAt(canvasPath, 8 + 4, 8)).toBe("#ff0000ff");
      expect(pixelAt(canvasPath, 8 - 4, 8)).toBe("#ff0000ff");
      expect(pixelAt(canvasPath, 8, 8 + 4)).toBe("#ff0000ff");
      expect(pixelAt(canvasPath, 8, 8 - 4)).toBe("#ff0000ff");
    });
    it("circle.fill fills the disc", () => {
      const canvasPath = tempCanvas("circlef");
      createCanvas({ canvasPath, size: 16, background: "transparent" });
      applyCommands(canvasPath, [
        { op: "circle.fill", cx: 8, cy: 8, r: 3, color: "#00ff00" },
      ]);
      expect(pixelAt(canvasPath, 8, 8)).toBe("#00ff00ff");
      expect(pixelAt(canvasPath, 8 + 2, 8 + 2)).toBe("#00ff00ff");
      // outside the circle stays empty
      expect(pixelAt(canvasPath, 0, 0)).toBe("#00000000");
    });
    it("ellipse.fill respects rx/ry", () => {
      const canvasPath = tempCanvas("ellipsef");
      createCanvas({ canvasPath, size: 32, background: "transparent" });
      applyCommands(canvasPath, [
        { op: "ellipse.fill", cx: 16, cy: 16, rx: 8, ry: 2, color: "#0000ff" },
      ]);
      // wide direction filled
      expect(pixelAt(canvasPath, 16 + 7, 16)).toBe("#0000ffff");
      // narrow direction: just past ry is empty
      expect(pixelAt(canvasPath, 16, 16 + 3)).toBe("#00000000");
    });
    it("line with thickness fills a brush stamp", () => {
      const canvasPath = tempCanvas("thickline");
      createCanvas({ canvasPath, size: 16, background: "transparent" });
      applyCommands(canvasPath, [
        { op: "line", x1: 2, y1: 8, x2: 12, y2: 8, color: "#000", thickness: 3 },
      ]);
      // thickness 3 → stamp is 3x3, centered on the line
      expect(pixelAt(canvasPath, 7, 7)).toBe("#000000ff");
      expect(pixelAt(canvasPath, 7, 8)).toBe("#000000ff");
      expect(pixelAt(canvasPath, 7, 9)).toBe("#000000ff");
    });
    it("polyline closed forms a triangle outline", () => {
      const canvasPath = tempCanvas("poly");
      createCanvas({ canvasPath, size: 16, background: "transparent" });
      applyCommands(canvasPath, [
        { op: "polyline", points: [[2, 2], [12, 2], [7, 10]], closed: true, color: "#ff00ff" },
      ]);
      expect(pixelAt(canvasPath, 2, 2)).toBe("#ff00ffff");
      expect(pixelAt(canvasPath, 12, 2)).toBe("#ff00ffff");
      expect(pixelAt(canvasPath, 7, 10)).toBe("#ff00ffff");
      // top edge midpoint
      expect(pixelAt(canvasPath, 7, 2)).toBe("#ff00ffff");
    });
    it("polyline.fill fills a triangle interior", () => {
      const canvasPath = tempCanvas("polyf");
      createCanvas({ canvasPath, size: 16, background: "transparent" });
      applyCommands(canvasPath, [
        { op: "polyline.fill", points: [[0, 0], [10, 0], [5, 8]], color: "#00ffff" },
      ]);
      // a point clearly inside the triangle
      expect(pixelAt(canvasPath, 5, 3)).toBe("#00ffffff");
      // a point clearly outside
      expect(pixelAt(canvasPath, 15, 15)).toBe("#00000000");
    });
    it("region.copy_paste with flipH mirrors a region", () => {
      const canvasPath = tempCanvas("copy");
      createCanvas({ canvasPath, size: 16, background: "transparent" });
      // 元: x=0..2, y=0 に赤・緑・青
      applyCommands(canvasPath, [
        { op: "dot", x: 0, y: 0, color: "#ff0000" },
        { op: "dot", x: 1, y: 0, color: "#00ff00" },
        { op: "dot", x: 2, y: 0, color: "#0000ff" },
        { op: "region.copy_paste", srcX: 0, srcY: 0, w: 3, h: 1, dstX: 10, dstY: 0, flipH: true },
      ]);
      // 反転コピー後: x=10..12 が 青・緑・赤 になる
      expect(pixelAt(canvasPath, 10, 0)).toBe("#0000ffff");
      expect(pixelAt(canvasPath, 11, 0)).toBe("#00ff00ff");
      expect(pixelAt(canvasPath, 12, 0)).toBe("#ff0000ff");
    });
    it("text draws known ASCII glyphs and skips unknown chars", () => {
      const canvasPath = tempCanvas("text");
      createCanvas({ canvasPath, size: 32, background: "transparent" });
      applyCommands(canvasPath, [
        { op: "text", x: 1, y: 1, text: "A1", color: "#ff0000", scale: 1, spacing: 1 },
      ]);
      // 'A' は glyph[0] = " # " → x=1+1=2, y=1+0=1 が塗られる
      expect(pixelAt(canvasPath, 2, 1)).toBe("#ff0000ff");
      // '1' は glyph[0] = " # "、 cursor が (3+1)*1=4 進むので x=1+4+1=6, y=1+0=1
      expect(pixelAt(canvasPath, 6, 1)).toBe("#ff0000ff");
    });
    it("text scale 2 enlarges glyph 2x", () => {
      const canvasPath = tempCanvas("text-scale");
      createCanvas({ canvasPath, size: 32, background: "transparent" });
      applyCommands(canvasPath, [
        { op: "text", x: 0, y: 0, text: "I", color: "#0000ff", scale: 2 },
      ]);
      // 'I' は glyph[0] = "###"。 scale=2 で (0..5, 0..1) が塗られる
      for (let px = 0; px < 6; px++) {
        for (let py = 0; py < 2; py++) {
          expect(pixelAt(canvasPath, px, py)).toBe("#0000ffff");
        }
      }
    });
    it("circle: r<1 で検証エラー", () => {
      const canvasPath = tempCanvas("circle-bad");
      createCanvas({ canvasPath, size: 16, background: "transparent" });
      expect(() => applyCommands(canvasPath, [
        { op: "circle", cx: 8, cy: 8, r: 0, color: "#000" },
      ])).toThrow(/r は 1 以上/);
    });
    it("polyline.fill: 2 点だと検証エラー", () => {
      const canvasPath = tempCanvas("poly-bad");
      createCanvas({ canvasPath, size: 16, background: "transparent" });
      expect(() => applyCommands(canvasPath, [
        { op: "polyline.fill", points: [[0, 0], [5, 5]], color: "#000" },
      ])).toThrow(/3 点以上/);
    });
    it("text: scale が 0 で検証エラー", () => {
      const canvasPath = tempCanvas("text-bad");
      createCanvas({ canvasPath, size: 16, background: "transparent" });
      expect(() => applyCommands(canvasPath, [
        { op: "text", x: 0, y: 0, text: "X", color: "#000", scale: 0 },
      ])).toThrow(/scale は 1 以上/);
    });
    it("text font='jp' で日本語が描ける (空でない出力)", () => {
      const canvasPath = tempCanvas("text-jp");
      createCanvas({ canvasPath, size: 32, background: "transparent" });
      applyCommands(canvasPath, [
        { op: "text", x: 0, y: 0, text: "ねこ", color: "#000000", font: "jp" },
      ]);
      const doc = loadCanvasDocument(canvasPath);
      // 何ピクセルか塗られているはず (ねこ 2文字)
      const filled = doc.pixels.filter(p => p !== "#00000000").length;
      expect(filled).toBeGreaterThan(10);
      // 16px 圏内 (1 文字 8px × 2 文字 + 字間1px = 17px) 内に描画されている
      let minX = Infinity, maxX = -Infinity;
      for (let y = 0; y < doc.height; y++) {
        for (let x = 0; x < doc.width; x++) {
          if (doc.pixels[y * doc.width + x] !== "#00000000") {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
          }
        }
      }
      expect(minX).toBeLessThan(8);   // 1 文字目は左端寄り
      expect(maxX).toBeGreaterThan(8); // 2 文字目は右側に進む
      expect(maxX).toBeLessThan(20);   // 範囲は妥当
    });
    it("text font='jp' で漢字も描ける", () => {
      const canvasPath = tempCanvas("text-kanji");
      createCanvas({ canvasPath, size: 32, background: "transparent" });
      applyCommands(canvasPath, [
        { op: "text", x: 0, y: 0, text: "一二三", color: "#000000", font: "jp" },
      ]);
      const doc = loadCanvasDocument(canvasPath);
      const filled = doc.pixels.filter(p => p !== "#00000000").length;
      // 一二三 = 横棒 1+2+3 = 6 本程度の横棒、 各 7-8 px 幅 → 50px 弱
      expect(filled).toBeGreaterThan(20);
    });
    it("text font='jp' で未対応 codepoint はスキップされる", () => {
      const canvasPath = tempCanvas("text-jp-unknown");
      createCanvas({ canvasPath, size: 32, background: "transparent" });
      // 🎨 (絵文字、 BMP 外) は無視
      expect(() => applyCommands(canvasPath, [
        { op: "text", x: 0, y: 0, text: "🎨", color: "#000", font: "jp" },
      ])).not.toThrow();
    });
    it("text font が不正値で検証エラー", () => {
      const canvasPath = tempCanvas("text-font-bad");
      createCanvas({ canvasPath, size: 16, background: "transparent" });
      expect(() => applyCommands(canvasPath, [
        { op: "text", x: 0, y: 0, text: "x", color: "#000", font: "japanese" as never },
      ])).toThrow(/font は 'ascii' か 'jp'/);
    });
    it("region.copy_paste: w=0 で検証エラー", () => {
      const canvasPath = tempCanvas("cp-bad");
      createCanvas({ canvasPath, size: 16, background: "transparent" });
      expect(() => applyCommands(canvasPath, [
        { op: "region.copy_paste", srcX: 0, srcY: 0, w: 0, h: 4, dstX: 8, dstY: 0 },
      ])).toThrow(/w, h は正の整数/);
    });
  });

  it("inspects canvas metadata", () => {
    const canvasPath = tempCanvas("inspect");
    createCanvas({ canvasPath, size: 8, background: "#ffffff" });
    const inspected = inspectCanvas(canvasPath);
    expect(inspected.width).toBe(8);
    expect(inspected.height).toBe(8);
    expect(inspected.nonTransparentPixels).toBe(64);
    expect(JSON.parse(readFileSync(canvasPath, "utf-8")).width).toBe(8);
  });

  it("runs refinement session with iterative feedback until done", () => {
    const canvasPath = tempCanvas("refinement");
    createCanvas({ canvasPath, size: 16, background: "transparent" });
    const sessionPath = getDefaultSessionPath(canvasPath);
    const session = createRefinementSession(sessionPath, canvasPath, "赤い帽子のキャラクター", 3);
    expect(session.currentIteration).toBe(0);
    expect(buildVisionPrompt(session.goal)).toContain("JSON");

    const afterFirst = refineWithVisionFeedback(sessionPath, JSON.stringify({
      done: false,
      summary: "帽子が足りない",
      missing: ["赤い帽子"],
      suggestedEdits: [{ op: "rect.fill", x: 4, y: 1, w: 6, h: 2, color: "#ff0000" }]
    }));
    expect(afterFirst.currentIteration).toBe(1);
    expect(afterFirst.done).toBe(false);
    expect(afterFirst.iterationLogs[0]?.appliedEditCount).toBe(1);

    const afterSecond = refineWithVisionFeedback(sessionPath, JSON.stringify({
      done: true,
      summary: "目標を満たした",
      missing: [],
      suggestedEdits: []
    }));
    expect(afterSecond.done).toBe(true);
    expect(afterSecond.stopReason).toBe("vision_done");
  });
});
