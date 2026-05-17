import { applyCommands, createCanvas, inspectCanvas } from "./draw-engine.js";
import { buildVisionPrompt, createRefinementSession, finalizeRefinementSession, getDefaultSessionPath, loadRefinementSession, refineWithVisionFeedback } from "./refinement-engine.js";
import type { DrawCommand } from "./types.js";

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: number | string | null;
  method: string;
  params?: Record<string, unknown>;
}

function writeMessage(message: unknown): void {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function ok(id: number | string | null | undefined, result: unknown): void {
  writeMessage({ jsonrpc: "2.0", id: id ?? null, result });
}

function fail(id: number | string | null | undefined, message: string): void {
  writeMessage({ jsonrpc: "2.0", id: id ?? null, error: { code: -32000, message } });
}

function toolResult(text: string, structuredContent: Record<string, unknown>) {
  return {
    content: [{ type: "text", text }],
    structuredContent,
  };
}

async function handleRequest(request: JsonRpcRequest): Promise<void> {
  try {
    if (request.method === "initialize") {
      ok(request.id, {
        protocolVersion: "2024-11-05",
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "drawdot-cli", version: "1.0.0" },
      });
      return;
    }

    if (request.method === "notifications/initialized") {
      return;
    }

    if (request.method === "tools/list") {
      ok(request.id, {
        tools: [
          {
            name: "create_canvas",
            description:
              "8/16/32/64/128px の正方キャンバスを新規作成する。 " +
              "PNG は RGBA (color type 6) で出力されるので alpha=0 のピクセルは透過になる。 " +
              "背景はデフォルト transparent、 `background` 引数で hex 単色も指定可。",
            inputSchema: {
              type: "object",
              properties: {
                canvasPath: { type: "string", description: "保存先の絶対パス (.json)。 PNG は同名で出力される" },
                size: {
                  type: "number",
                  enum: [8, 16, 32, 64, 128],
                  description: "キャンバス 1 辺のピクセル数 (正方形)",
                },
                background: {
                  type: "string",
                  description:
                    "背景色。 省略時は 'transparent' (= #00000000, PNG alpha=0)。 " +
                    "単色背景にしたい場合は '#RGB' / '#RRGGBB' / '#RRGGBBAA' の hex を渡す。",
                },
              },
              required: ["canvasPath", "size"],
            },
          },
          {
            name: "apply_commands",
            description:
              "複数描画コマンドを順に適用する。 各 op で必要な引数が異なる:\n" +
              "  - dot         : x, y (整数) [+ color/slot]                                        例 {\"op\":\"dot\",\"x\":5,\"y\":7,\"color\":\"#ff8800\"}\n" +
              "  - line        : x1, y1, x2, y2 (整数。 始点は x/y ではなく x1/y1) [+ color/slot/thickness]  例 {\"op\":\"line\",\"x1\":0,\"y1\":0,\"x2\":10,\"y2\":5,\"color\":\"#000000\",\"thickness\":2}\n" +
              "  - rect        : x, y, w, h (整数、 w/h は 1 以上) [+ color/slot] 枠線のみ        例 {\"op\":\"rect\",\"x\":2,\"y\":2,\"w\":4,\"h\":3,\"color\":\"#00ff00\"}\n" +
              "  - rect.fill   : x, y, w, h (整数、 w/h は 1 以上) [+ color/slot] 塗り潰し        例 {\"op\":\"rect.fill\",\"x\":2,\"y\":2,\"w\":4,\"h\":3,\"color\":\"#00ff00\"}\n" +
              "  - circle      : cx, cy, r (整数、 r ≥ 1) [+ color/slot/thickness] 円の輪郭        例 {\"op\":\"circle\",\"cx\":16,\"cy\":16,\"r\":6,\"color\":\"#0044ff\"}\n" +
              "  - circle.fill : cx, cy, r (整数、 r ≥ 1) [+ color/slot] 塗り潰し円               例 {\"op\":\"circle.fill\",\"cx\":16,\"cy\":16,\"r\":6,\"color\":\"#0044ff\"}\n" +
              "  - ellipse     : cx, cy, rx, ry (整数、 rx/ry ≥ 1) [+ color/slot/thickness]       例 {\"op\":\"ellipse\",\"cx\":16,\"cy\":16,\"rx\":8,\"ry\":4,\"color\":\"#0044ff\"}\n" +
              "  - ellipse.fill: cx, cy, rx, ry (整数、 rx/ry ≥ 1) [+ color/slot]                 例 {\"op\":\"ellipse.fill\",\"cx\":16,\"cy\":16,\"rx\":8,\"ry\":4,\"color\":\"#0044ff\"}\n" +
              "  - polyline    : points: [[x,y],...] 2点以上 [+ color/slot/thickness/closed]      例 {\"op\":\"polyline\",\"points\":[[0,0],[5,0],[5,5]],\"color\":\"#000\",\"closed\":true}\n" +
              "  - polyline.fill: points: [[x,y],...] 3点以上 [+ color/slot] 塗り潰し多角形       例 {\"op\":\"polyline.fill\",\"points\":[[0,0],[10,0],[5,8]],\"color\":\"#00ff88\"}\n" +
              "  - fill        : x, y (整数) [+ color/slot] 同色領域を flood fill                例 {\"op\":\"fill\",\"x\":0,\"y\":0,\"color\":\"#cccccc\"}\n" +
              "  - erase       : x, y (整数)。 color/slot 不要                                    例 {\"op\":\"erase\",\"x\":4,\"y\":4}\n" +
              "  - palette.set : slot ('primary'|'secondary'), color (hex)                       例 {\"op\":\"palette.set\",\"slot\":\"primary\",\"color\":\"#ff0000\"}\n" +
              "  - region.copy_paste: srcX, srcY, w, h, dstX, dstY [+ flipH/flipV (boolean)] 領域複製。 対称キャラの左右反転に便利  例 {\"op\":\"region.copy_paste\",\"srcX\":8,\"srcY\":8,\"w\":4,\"h\":4,\"dstX\":20,\"dstY\":8,\"flipH\":true}\n" +
              "  - text        : x, y (左上整数), text (文字列) [+ color/slot/scale/spacing/font]。 font='ascii' (既定、 3x5 大文字ASCII) または 'jp' (8x8 美咲ゴシック、 ひらがな/カタカナ/JIS 第一水準漢字) 例 {\"op\":\"text\",\"x\":2,\"y\":2,\"text\":\"ねこ\",\"color\":\"#000\",\"font\":\"jp\"}\n" +
              "color は '#rgb' / '#rrggbb' / '#rrggbbaa' の hex。 slot 指定時は palette を参照。 thickness/scale は省略時 1。 不要なフィールドは渡さない。",
            inputSchema: {
              type: "object",
              properties: {
                canvasPath: { type: "string" },
                commands: {
                  type: "array",
                  description:
                    "描画コマンドの配列。 各要素は op に応じた必須プロパティを持つ (上記参照)。 " +
                    "line は x1/y1/x2/y2 (x/y ではない)、 dot/rect/rect.fill/fill/erase は x/y、 rect/rect.fill は加えて w/h。",
                  items: {
                    type: "object",
                    properties: {
                      op: {
                        type: "string",
                        enum: [
                          "dot", "line", "rect", "rect.fill", "fill", "erase", "palette.set",
                          "circle", "circle.fill", "ellipse", "ellipse.fill",
                          "polyline", "polyline.fill", "region.copy_paste", "text",
                        ],
                        description: "操作種別。 op ごとに必要な他フィールドが変わる",
                      },
                      x: { type: "number", description: "dot/rect/rect.fill/fill/erase/text の x 座標 (整数)" },
                      y: { type: "number", description: "dot/rect/rect.fill/fill/erase/text の y 座標 (整数)" },
                      x1: { type: "number", description: "line の始点 x (整数)。 注: x ではなく x1" },
                      y1: { type: "number", description: "line の始点 y (整数)。 注: y ではなく y1" },
                      x2: { type: "number", description: "line の終点 x (整数)" },
                      y2: { type: "number", description: "line の終点 y (整数)" },
                      w: { type: "number", description: "rect/rect.fill/region.copy_paste の幅 (1 以上の整数)" },
                      h: { type: "number", description: "rect/rect.fill/region.copy_paste の高さ (1 以上の整数)" },
                      cx: { type: "number", description: "circle/ellipse の中心 x (整数)" },
                      cy: { type: "number", description: "circle/ellipse の中心 y (整数)" },
                      r: { type: "number", description: "circle の半径 (1 以上の整数)" },
                      rx: { type: "number", description: "ellipse の x 方向半径 (1 以上の整数)" },
                      ry: { type: "number", description: "ellipse の y 方向半径 (1 以上の整数)" },
                      thickness: { type: "number", description: "ペン太さ (line/circle/ellipse/polyline で有効、 省略時 1)" },
                      points: {
                        type: "array",
                        description: "polyline/polyline.fill の頂点配列 [[x,y],...]。 polyline は 2 点以上、 polyline.fill は 3 点以上",
                        items: { type: "array", items: { type: "number" } },
                      },
                      closed: { type: "boolean", description: "polyline で末端を始点に繋ぐか (省略時 false)" },
                      srcX: { type: "number", description: "region.copy_paste のコピー元左上 x (整数)" },
                      srcY: { type: "number", description: "region.copy_paste のコピー元左上 y (整数)" },
                      dstX: { type: "number", description: "region.copy_paste の貼り付け先左上 x (整数)" },
                      dstY: { type: "number", description: "region.copy_paste の貼り付け先左上 y (整数)" },
                      flipH: { type: "boolean", description: "region.copy_paste で左右反転するか (省略時 false)" },
                      flipV: { type: "boolean", description: "region.copy_paste で上下反転するか (省略時 false)" },
                      text: { type: "string", description: "text の描画文字列。 font='ascii' は A-Z/0-9/基本記号 (大文字のみ)、 font='jp' で日本語可" },
                      scale: { type: "number", description: "text の拡大率 (1 以上の整数、 省略時 1)" },
                      spacing: { type: "number", description: "text の字間ピクセル (整数、 省略時 1)" },
                      font: { type: "string", enum: ["ascii", "jp"], description: "text のフォント。 'ascii'=3x5 大文字、 'jp'=8x8 美咲ゴシック (省略時 'ascii')" },
                      color: { type: "string", description: "hex 色 '#rgb'/'#rrggbb'/'#rrggbbaa'。 palette.set 以外は任意 (省略時 palette.primary)" },
                      slot: { type: "string", enum: ["primary", "secondary"], description: "palette.set では設定先、 他 op では色参照スロット" },
                    },
                    required: ["op"],
                  },
                },
              },
              required: ["canvasPath", "commands"],
            },
          },
          {
            name: "inspect_canvas",
            description:
              "キャンバスの現在状態を返す: { canvasPath, pngPath, width, height, palette, nonTransparentPixels }。 " +
              "画像サイズや PNG 出力パスの確認はこれで完結する (外部画像ライブラリ不要)。",
            inputSchema: {
              type: "object",
              properties: {
                canvasPath: { type: "string", description: "対象キャンバスの絶対パス (.json)" },
              },
              required: ["canvasPath"],
            },
          },
          {
            name: "start_refinement_session",
            description: "反復改善セッションを開始する",
            inputSchema: {
              type: "object",
              properties: {
                canvasPath: { type: "string" },
                goal: { type: "string" },
                sessionPath: { type: "string" },
                maxIterations: { type: "number" }
              },
              required: ["canvasPath", "goal"]
            }
          },
          {
            name: "get_refinement_prompt",
            description: "Vision に渡すための構造化プロンプトを返す",
            inputSchema: {
              type: "object",
              properties: {
                sessionPath: { type: "string" }
              },
              required: ["sessionPath"]
            }
          },
          {
            name: "refine_with_feedback",
            description: "Vision 分析結果を受けて追加描画し、停止条件を判定する",
            inputSchema: {
              type: "object",
              properties: {
                sessionPath: { type: "string" },
                analysis: { type: "string" }
              },
              required: ["sessionPath", "analysis"]
            }
          },
          {
            name: "get_refinement_status",
            description: "反復改善セッションの現在状態を返す",
            inputSchema: {
              type: "object",
              properties: {
                sessionPath: { type: "string" }
              },
              required: ["sessionPath"]
            }
          },
          {
            name: "finalize_refinement",
            description: "反復改善セッションを終了状態にする",
            inputSchema: {
              type: "object",
              properties: {
                sessionPath: { type: "string" }
              },
              required: ["sessionPath"]
            }
          },
        ],
      });
      return;
    }

    if (request.method === "tools/call") {
      const name = String(request.params?.name ?? "");
      const args = (request.params?.arguments ?? {}) as Record<string, unknown>;

      if (name === "create_canvas") {
        const result = createCanvas({
          canvasPath: String(args.canvasPath),
          size: Number(args.size) as 8 | 16 | 32 | 64 | 128,
          background: String(args.background ?? "transparent"),
        });
        ok(request.id, toolResult(`canvas created: ${result.pngPath}`, result as unknown as Record<string, unknown>));
        return;
      }

      if (name === "apply_commands") {
        const result = applyCommands(String(args.canvasPath), (args.commands ?? []) as DrawCommand[]);
        ok(request.id, toolResult(`commands applied: ${result.appliedCommands}`, result as unknown as Record<string, unknown>));
        return;
      }

      if (name === "inspect_canvas") {
        const result = inspectCanvas(String(args.canvasPath));
        ok(request.id, toolResult(`canvas inspected: ${result.pngPath}`, result as unknown as Record<string, unknown>));
        return;
      }

      if (name === "start_refinement_session") {
        const canvasPath = String(args.canvasPath);
        const goal = String(args.goal);
        const sessionPath = String(args.sessionPath ?? getDefaultSessionPath(canvasPath));
        const result = createRefinementSession(sessionPath, canvasPath, goal, Number(args.maxIterations ?? 6));
        ok(request.id, toolResult(`refinement session started: ${sessionPath}`, result as unknown as Record<string, unknown>));
        return;
      }

      if (name === "get_refinement_prompt") {
        const session = loadRefinementSession(String(args.sessionPath));
        const result = { sessionPath: session.sessionPath, prompt: buildVisionPrompt(session.goal), canvasPath: session.canvasPath, inspect: inspectCanvas(session.canvasPath) };
        ok(request.id, toolResult(`refinement prompt ready`, result));
        return;
      }

      if (name === "refine_with_feedback") {
        const result = refineWithVisionFeedback(String(args.sessionPath), String(args.analysis));
        ok(request.id, toolResult(`refinement iteration: ${result.currentIteration}`, result as unknown as Record<string, unknown>));
        return;
      }

      if (name === "get_refinement_status") {
        const result = loadRefinementSession(String(args.sessionPath));
        ok(request.id, toolResult(`refinement status`, result as unknown as Record<string, unknown>));
        return;
      }

      if (name === "finalize_refinement") {
        const result = finalizeRefinementSession(String(args.sessionPath));
        ok(request.id, toolResult(`refinement finalized`, result as unknown as Record<string, unknown>));
        return;
      }

      fail(request.id, `Unknown tool: ${name}`);
      return;
    }

    fail(request.id, `Unknown method: ${request.method}`);
  } catch (error) {
    fail(request.id, error instanceof Error ? error.message : String(error));
  }
}

let buffer = "";
process.stdin.setEncoding("utf-8");
process.stdin.on("data", async (chunk: string) => {
  buffer += chunk;
  const lines = buffer.split("\n");
  buffer = lines.pop() ?? "";
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      await handleRequest(JSON.parse(trimmed) as JsonRpcRequest);
    } catch (error) {
      fail(null, error instanceof Error ? error.message : String(error));
    }
  }
});
