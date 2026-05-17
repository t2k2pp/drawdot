import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";

const rootDir = resolve("/Users/osia/Documents/claude/lllmAgents/proj/drawDot Cli");
const sandboxDir = join(rootDir, "sandbox");
mkdirSync(sandboxDir, { recursive: true });
const canvasPath = join(sandboxDir, "verify-art.json");

function runCli(args) {
  const result = spawnSync("node", [join(rootDir, "dist/src/cli.js"), ...args], {
    cwd: rootDir,
    encoding: "utf-8",
  });
  if (result.status !== 0) {
    throw new Error(result.stderr || result.stdout || `CLI failed: ${args.join(" ")}`);
  }
  return JSON.parse(result.stdout);
}

function main() {
  execFileSync("npm", ["run", "test"], { cwd: rootDir, stdio: "inherit" });

  const created = runCli(["create", "--canvas", canvasPath, "--size", "32", "--background", "transparent"]);
  assert.equal(created.width, 32);
  assert.ok(existsSync(created.pngPath));

  const applied = runCli([
    "apply",
    "--canvas",
    canvasPath,
    "--commands",
    JSON.stringify([
      { op: "palette.set", slot: "primary", color: "#ff00ff" },
      { op: "dot", x: 1, y: 1 },
      { op: "line", x1: 0, y1: 31, x2: 31, y2: 0, color: "#00ffff" },
      { op: "rect", x: 4, y: 4, w: 8, h: 6, color: "#ffffff" },
      { op: "rect.fill", x: 20, y: 20, w: 4, h: 4, color: "#ffaa00" },
      { op: "fill", x: 31, y: 31, color: "#112233" },
      { op: "erase", x: 1, y: 1 }
    ])
  ]);
  assert.equal(applied.appliedCommands, 7);
  assert.ok(applied.nonTransparentPixels > 0);

  const inspected = runCli(["inspect", "--canvas", canvasPath]);
  assert.equal(inspected.width, 32);
  assert.equal(inspected.height, 32);
  assert.ok(existsSync(inspected.pngPath));

  const refinementSessionPath = join(sandboxDir, "verify-art.refinement.json");
  const refinementStarted = runCli(["refinement-start", "--canvas", canvasPath, "--goal", "紫色の点と白い枠を持つドット絵", "--session", refinementSessionPath, "--max-iterations", "3"]);
  assert.equal(refinementStarted.currentIteration, 0);
  const refinementPrompt = runCli(["refinement-prompt", "--session", refinementSessionPath]);
  assert.ok(String(refinementPrompt.prompt).includes("JSON"));
  const refinementApplied = runCli([
    "refinement-apply-feedback",
    "--session",
    refinementSessionPath,
    "--analysis",
    JSON.stringify({
      done: false,
      summary: "左上に紫の点を追加する",
      missing: ["紫の点"],
      suggestedEdits: [{ op: "dot", x: 0, y: 0, color: "#aa00ff" }]
    })
  ]);
  assert.equal(refinementApplied.currentIteration, 1);
  const refinementDone = runCli([
    "refinement-apply-feedback",
    "--session",
    refinementSessionPath,
    "--analysis",
    JSON.stringify({ done: true, summary: "完成", missing: [], suggestedEdits: [] })
  ]);
  assert.equal(refinementDone.done, true);
  const refinementStatus = runCli(["refinement-status", "--session", refinementSessionPath]);
  assert.equal(refinementStatus.stopReason, "vision_done");

  const report = {
    executedAt: new Date().toISOString(),
    success: true,
    created,
    applied,
    inspected,
    refinementStarted,
    refinementPrompt,
    refinementApplied,
    refinementDone,
    refinementStatus,
    canvasPath,
    pngBytes: readFileSync(inspected.pngPath).byteLength,
  };
  writeFileSync(join(sandboxDir, "verification-report.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
}

main();
