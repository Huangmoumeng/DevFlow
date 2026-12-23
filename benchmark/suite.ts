import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { contractSchema } from "../shared/contract.ts";
import { validFlowSchema } from "../shared/flow.ts";
import { costBudgetSchema } from "../shared/execution.ts";
import { buildProject } from "../shared/project.ts";
import { root } from "../server/config.ts";

export const hash = (data: unknown) =>
  createHash("sha256")
    .update(typeof data === "string" ? data : JSON.stringify(data))
    .digest("hex");
const text = (file: string) =>
  readFileSync(join(root, file), "utf8").replaceAll("\r\n", "\n").trim();
const json = (file: string) => JSON.parse(text(file));
export const baseline = z
  .strictObject({
    version: z.literal(1),
    track: z.literal("fixed-contract"),
    promptVersion: z.string().min(1),
    thinkingEffort: z.enum(["low", "high", "max"]),
    maxRevisions: z.number().int().min(0).max(3),
    temperature: z.number().min(0).max(2),
    ratesCnyPerMillion: z
      .strictObject({
        input: costBudgetSchema.shape.input,
        cached: costBudgetSchema.shape.cached,
        output: costBudgetSchema.shape.output,
      })
      .refine((r) => r.cached <= r.input),
  })
  .parse(json("benchmark/configs/baseline.json"));
export const variantSchema = z.strictObject({
  effort: z.enum(["low", "high", "max"]),
  rework: z.enum(["none", "full", "targeted"]),
  fixture: z.enum(["clean", "frontend-error"]),
});
export type Variant = z.infer<typeof variantSchema>;
export function presetFor(variant?: Variant) {
  return variant
    ? {
        ...baseline,
        thinkingEffort: variant.effort,
        maxRevisions: variant.rework === "none" ? 0 : baseline.maxRevisions,
      }
    : baseline;
}
const manifest = z.strictObject({
  id: z.string().regex(/^B\d{2}$/),
  name: z.string().min(1),
  version: z.number().int().positive(),
  difficulty: z.enum(["easy", "medium", "hard"]),
  holdout: z.boolean(),
  focus: z.array(z.string().min(1)).min(1),
});
export class BenchError extends Error {}
export function suite(selection?: string, verify = false, preset = baseline) {
  const all = readdirSync(join(root, "benchmark/cases"), {
    withFileTypes: true,
  })
    .filter((d) => d.isDirectory())
    .map(({ name }) => {
      const base = "benchmark/cases/" + name + "/";
      const meta = manifest.parse(json(base + "manifest.json"));
      if (!name.startsWith(meta.id + "-"))
        throw new BenchError("需求目录与编号不匹配");
      const task = text(base + "task.md");
      const contract = contractSchema.parse(json(base + "contract.json"));
      const flow = buildProject("files", task);
      flow.execution!.thinkingEffort = preset.thinkingEffort;
      flow.execution!.verifyProject = verify;
      flow.steps.find((s) => s.role === "condition")!.maxRevisions =
        preset.maxRevisions;
      return {
        ...meta,
        contract,
        flow: validFlowSchema.parse(flow),
        digest: hash({ meta, contract, task }),
      };
    })
    .sort((a, b) => a.id.localeCompare(b.id));
  if (new Set(all.map((c) => c.id)).size !== all.length)
    throw new BenchError("重复的需求编号");
  const ids =
    selection === undefined
      ? all.filter((c) => !c.holdout).map((c) => c.id)
      : selection === "all"
        ? all.map((c) => c.id)
        : selection.split(",");
  if (!ids.length || new Set(ids).size !== ids.length)
    throw new BenchError("请指定不重复的需求编号");
  return ids.map((id) => {
    const c = all.find((item) => item.id === id);
    if (!c) throw new BenchError("未知需求编号，使用 --list 查看");
    return c;
  });
}
export type Case = ReturnType<typeof suite>[number];

export function provenance() {
  let commit: string | null = null;
  try {
    commit = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    /* source archive */
  }
  const files = [
    "scripts/bench.mjs",
    "scripts/bench-compare.mjs",
    ...readdirSync(join(root, "benchmark/fixtures"))
      .filter((n) => n.endsWith(".ts"))
      .map((n) => "benchmark/fixtures/" + n),
    ...["server", "shared", "benchmark"].flatMap((dir) =>
      readdirSync(join(root, dir))
        .filter((n) => /\.(ts|mjs)$/.test(n) && !n.endsWith(".test.ts"))
        .map((n) => dir + "/" + n),
    ),
  ].sort();
  const fingerprints = Object.fromEntries(
    files.map((file) => [file, hash(text(file))]),
  );
  const lock = json("package-lock.json");
  const deps = Object.fromEntries(
    [
      "typescript",
      "@langchain/langgraph",
      "@langchain/openai",
      "zod",
      "tsx",
    ].map((n) => [n, lock.packages["node_modules/" + n].version]),
  );
  return {
    commit,
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    deps,
    lockHash: hash(lock),
    sourceHash: hash(fingerprints),
    promptHash: hash([
      fingerprints["server/engine.ts"],
      fingerprints["shared/project.ts"],
      fingerprints["server/structured.ts"],
    ]),
  };
}
