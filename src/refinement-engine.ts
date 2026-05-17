import * as fs from "node:fs";
import * as path from "node:path";
import { assertAbsolutePath, ensureParentDir, saveApng } from "./fs-utils.js";
import { applyCommands, inspectCanvas } from "./draw-engine.js";
import { loadCanvasDocument } from "./fs-utils.js";
import type { DrawCommand, ColorString } from "./types.js";

/**
 * Frame 1 つあたりの表示時間 (ms)。 反復過程をわかりやすく見せる目的なので少し長め。
 * 最終 frame だけは仕上がり確認のため 2 倍に伸ばす (saveApng への frameDelayMs で個別指定)。
 */
const APNG_FRAME_DELAY_MS = 600;
const APNG_FINAL_FRAME_DELAY_MS = 1500;

export interface RefinementAnalysis {
  done?: boolean;
  summary?: string;
  missing?: string[];
  suggestedEdits?: DrawCommand[];
}

export interface RefinementSession {
  version: 1;
  sessionPath: string;
  canvasPath: string;
  goal: string;
  maxIterations: number;
  currentIteration: number;
  done: boolean;
  stopReason?: string;
  lastSummary?: string;
  iterationLogs: Array<{
    iteration: number;
    summary?: string;
    done?: boolean;
    suggestedEditCount: number;
    appliedEditCount: number;
    inspect: ReturnType<typeof inspectCanvas>;
  }>;
  /**
   * 各反復後の canvas pixel 配列 (= 次回 Vision が見る画像のデータ)。
   * frames[0] は初期状態、 frames[i] (i>=1) は iteration i 適用後の状態。
   * finalize 時に APNG として書き出される。
   */
  frames?: ColorString[][];
  /** finalize 時に書き出された APNG のパス */
  apngPath?: string;
}

/** 現在の canvas の pixel 配列を読み込んで返す (frame snapshot 用) */
function snapshotPixels(canvasPath: string): ColorString[] {
  const doc = loadCanvasDocument(canvasPath);
  return [...doc.pixels];
}

function parseAnalysis(raw: string): RefinementAnalysis {
  const trimmed = raw.trim();
  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  if (firstBrace === -1 || lastBrace === -1 || lastBrace <= firstBrace) {
    return { done: false, summary: trimmed, missing: [trimmed], suggestedEdits: [] };
  }
  try {
    return JSON.parse(trimmed.slice(firstBrace, lastBrace + 1)) as RefinementAnalysis;
  } catch {
    return { done: false, summary: trimmed, missing: [trimmed], suggestedEdits: [] };
  }
}

function saveSession(session: RefinementSession): void {
  ensureParentDir(session.sessionPath);
  fs.writeFileSync(session.sessionPath, JSON.stringify(session, null, 2));
}

export function createRefinementSession(sessionPath: string, canvasPath: string, goal: string, maxIterations = 6): RefinementSession {
  assertAbsolutePath(sessionPath, "sessionPath");
  assertAbsolutePath(canvasPath, "canvasPath");
  const session: RefinementSession = {
    version: 1,
    sessionPath,
    canvasPath,
    goal,
    maxIterations,
    currentIteration: 0,
    done: false,
    iterationLogs: [],
    // 初期 frame: Vision が最初に見る画像
    frames: [snapshotPixels(canvasPath)],
  };
  saveSession(session);
  return session;
}

export function loadRefinementSession(sessionPath: string): RefinementSession {
  assertAbsolutePath(sessionPath, "sessionPath");
  if (!fs.existsSync(sessionPath)) {
    throw new Error(`refinement session が存在しません: ${sessionPath}`);
  }
  return JSON.parse(fs.readFileSync(sessionPath, "utf-8")) as RefinementSession;
}

export function getDefaultSessionPath(canvasPath: string): string {
  assertAbsolutePath(canvasPath, "canvasPath");
  return path.join(path.dirname(canvasPath), `${path.basename(canvasPath, path.extname(canvasPath))}.refinement.json`);
}

export function buildVisionPrompt(goal: string, inspect = inspectCanvas): string {
  const _unused = inspect;
  return [
    "あなたはドット絵改善アシスタントです。",
    `目標: ${goal}`,
    "この画像が目標にどれだけ近いかを評価し、足りない要素だけを短く指摘してください。",
    "必ず JSON のみで返答してください。",
    "形式:",
    '{"done":boolean,"summary":"短い要約","missing":["不足1"],"suggestedEdits":[{"op":"dot","x":1,"y":1,"color":"#ff0000"}]}',
    "suggestedEdits は drawDot の apply_commands でそのまま使える配列要素にしてください。",
    "十分に目標を満たしているなら done=true, missing=[], suggestedEdits=[] としてください。",
  ].join("\n");
}

export function refineWithVisionFeedback(sessionPath: string, analysisText: string): RefinementSession {
  const session = loadRefinementSession(sessionPath);
  if (session.done) {
    return session;
  }
  if (session.currentIteration >= session.maxIterations) {
    session.done = true;
    session.stopReason = "max_iterations";
    saveSession(session);
    return session;
  }

  const analysis = parseAnalysis(analysisText);
  const edits = Array.isArray(analysis.suggestedEdits) ? analysis.suggestedEdits : [];
  const previous = session.iterationLogs.at(-1);

  let appliedEditCount = 0;
  if (!analysis.done && edits.length > 0) {
    applyCommands(session.canvasPath, edits);
    appliedEditCount = edits.length;
  }

  const inspect = inspectCanvas(session.canvasPath);
  session.currentIteration += 1;
  session.lastSummary = analysis.summary;
  session.iterationLogs.push({
    iteration: session.currentIteration,
    summary: analysis.summary,
    done: analysis.done,
    suggestedEditCount: edits.length,
    appliedEditCount,
    inspect,
  });

  // 反復後の状態を frame として記録 (次回 Vision が見る画像、 or 最終出力)。
  // 古いセッションをロードした場合は frames が存在しないので初期化。
  if (!Array.isArray(session.frames)) session.frames = [];
  session.frames.push(snapshotPixels(session.canvasPath));

  const repeatedSummary = previous?.summary && analysis.summary && previous.summary === analysis.summary;
  const stagnant = previous && previous.inspect.nonTransparentPixels === inspect.nonTransparentPixels && appliedEditCount === 0;

  if (analysis.done === true) {
    session.done = true;
    session.stopReason = "vision_done";
  } else if (session.currentIteration >= session.maxIterations) {
    session.done = true;
    session.stopReason = "max_iterations";
  } else if (repeatedSummary) {
    session.done = true;
    session.stopReason = "repeated_feedback";
  } else if (stagnant) {
    session.done = true;
    session.stopReason = "stagnant";
  }

  saveSession(session);
  return session;
}

export function finalizeRefinementSession(sessionPath: string): RefinementSession {
  const session = loadRefinementSession(sessionPath);
  session.done = true;
  session.stopReason = session.stopReason ?? "finalized";

  // frames が 2 つ以上溜まっていれば APNG を自動出力。
  // 1 つしか無い (初期 frame のみ = 1 度も refine していない) 場合は意味が無いのでスキップ。
  if (Array.isArray(session.frames) && session.frames.length >= 2) {
    try {
      const doc = loadCanvasDocument(session.canvasPath);
      const dir = path.dirname(session.canvasPath);
      const base = path.basename(session.canvasPath, path.extname(session.canvasPath));
      const apngPath = path.join(dir, `${base}.refinement.apng.png`);
      const delays = session.frames.map((_, i) =>
        i === session.frames!.length - 1 ? APNG_FINAL_FRAME_DELAY_MS : APNG_FRAME_DELAY_MS,
      );
      saveApng(session.frames, doc.width, doc.height, apngPath, delays);
      session.apngPath = apngPath;
    } catch (e) {
      // APNG 出力失敗は finalize 全体を止めない (refinement の主目的は完了済みのため)
      session.stopReason = `${session.stopReason} (apng failed: ${String(e).slice(0, 100)})`;
    }
  }

  saveSession(session);
  return session;
}
