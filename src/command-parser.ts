import { assertAbsolutePath, normalizeColor } from "./fs-utils.js";
import type { CanvasSize, DrawCommand } from "./types.js";

function parseJson<T>(value: string, label: string): T {
  try {
    return JSON.parse(value) as T;
  } catch (error) {
    throw new Error(`${label} はJSON文字列で指定してください: ${error}`);
  }
}

function getFlag(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  if (index === -1) return undefined;
  return args[index + 1];
}

export function parseCreateArgs(args: string[]): { canvasPath: string; size: CanvasSize; background: string } {
  const canvasPath = getFlag(args, "--canvas");
  const sizeRaw = getFlag(args, "--size");
  const background = getFlag(args, "--background") ?? "transparent";
  if (!canvasPath || !sizeRaw) {
    throw new Error("create には --canvas と --size が必要です");
  }
  assertAbsolutePath(canvasPath, "canvasPath");
  return {
    canvasPath,
    size: Number(sizeRaw) as CanvasSize,
    background: normalizeColor(background),
  };
}

export function parseApplyArgs(args: string[]): { canvasPath: string; commands: DrawCommand[] } {
  const canvasPath = getFlag(args, "--canvas");
  const commandsRaw = getFlag(args, "--commands");
  if (!canvasPath || !commandsRaw) {
    throw new Error("apply には --canvas と --commands が必要です");
  }
  assertAbsolutePath(canvasPath, "canvasPath");
  const commands = parseJson<DrawCommand[]>(commandsRaw, "commands");
  if (!Array.isArray(commands) || commands.length === 0) {
    throw new Error("commands には1件以上の配列を指定してください");
  }
  return { canvasPath, commands };
}

export function parseInspectArgs(args: string[]): { canvasPath: string } {
  const canvasPath = getFlag(args, "--canvas");
  if (!canvasPath) {
    throw new Error("inspect には --canvas が必要です");
  }
  assertAbsolutePath(canvasPath, "canvasPath");
  return { canvasPath };
}
