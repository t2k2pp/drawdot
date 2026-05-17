import { applyCommands, createCanvas, inspectCanvas } from "./draw-engine.js";
import { parseApplyArgs, parseCreateArgs, parseInspectArgs } from "./command-parser.js";
import { buildVisionPrompt, createRefinementSession, finalizeRefinementSession, getDefaultSessionPath, loadRefinementSession, refineWithVisionFeedback } from "./refinement-engine.js";

function getFlag(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index === -1 ? undefined : args[index + 1];
}

function printHelp(): void {
  console.log(`drawDot Cli\n\nCommands:\n  create --canvas <abs-json-path> --size <8|16|32|64|128> [--background <color>]\n  apply --canvas <abs-json-path> --commands '<json-array>'\n  inspect --canvas <abs-json-path>\n  refinement-start --canvas <abs-json-path> --goal <text> [--session <abs-json-path>] [--max-iterations <n>]\n  refinement-prompt --session <abs-json-path>\n  refinement-apply-feedback --session <abs-json-path> --analysis '<json-or-text>'\n  refinement-status --session <abs-json-path>\n  refinement-finalize --session <abs-json-path>`);
}

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  try {
    switch (command) {
      case "create":
        console.log(JSON.stringify(createCanvas(parseCreateArgs(args)), null, 2));
        return;
      case "apply": {
        const parsed = parseApplyArgs(args);
        console.log(JSON.stringify(applyCommands(parsed.canvasPath, parsed.commands), null, 2));
        return;
      }
      case "inspect":
        console.log(JSON.stringify(inspectCanvas(parseInspectArgs(args).canvasPath), null, 2));
        return;
      case "refinement-start": {
        const canvasPath = getFlag(args, "--canvas");
        const goal = getFlag(args, "--goal");
        const sessionPath = getFlag(args, "--session") ?? (canvasPath ? getDefaultSessionPath(canvasPath) : undefined);
        const maxIterations = Number(getFlag(args, "--max-iterations") ?? "6");
        if (!canvasPath || !goal || !sessionPath) throw new Error("refinement-start には --canvas と --goal が必要です");
        console.log(JSON.stringify(createRefinementSession(sessionPath, canvasPath, goal, maxIterations), null, 2));
        return;
      }
      case "refinement-prompt": {
        const sessionPath = getFlag(args, "--session");
        if (!sessionPath) throw new Error("refinement-prompt には --session が必要です");
        const session = loadRefinementSession(sessionPath);
        console.log(JSON.stringify({ sessionPath, prompt: buildVisionPrompt(session.goal) }, null, 2));
        return;
      }
      case "refinement-apply-feedback": {
        const sessionPath = getFlag(args, "--session");
        const analysis = getFlag(args, "--analysis");
        if (!sessionPath || !analysis) throw new Error("refinement-apply-feedback には --session と --analysis が必要です");
        console.log(JSON.stringify(refineWithVisionFeedback(sessionPath, analysis), null, 2));
        return;
      }
      case "refinement-status": {
        const sessionPath = getFlag(args, "--session");
        if (!sessionPath) throw new Error("refinement-status には --session が必要です");
        console.log(JSON.stringify(loadRefinementSession(sessionPath), null, 2));
        return;
      }
      case "refinement-finalize": {
        const sessionPath = getFlag(args, "--session");
        if (!sessionPath) throw new Error("refinement-finalize には --session が必要です");
        console.log(JSON.stringify(finalizeRefinementSession(sessionPath), null, 2));
        return;
      }
      default:
        printHelp();
        process.exitCode = command ? 1 : 0;
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(message);
    process.exitCode = 1;
  }
}

await main();
