import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { benchmark, defaultDir, type Options } from "./runner.ts";
import { BenchError, type Variant } from "./suite.ts";

export type CompareAxis = "budget" | "thinking" | "rework" | "all";
type Trial = Awaited<ReturnType<typeof benchmark>>;
type VariantSpec = {
  axis: Exclude<CompareAxis, "all">;
  id: string;
  label: string;
  budget: number;
  variant: Variant;
};
export type CompareOptions = Omit<
  Options,
  "budget" | "resume" | "variant" | "mode"
> & {
  mode?: Options["mode"];
  axis?: string;
  budgets?: number[];
  budget?: number;
  efforts?: Variant["effort"][];
  compareId?: string;
};
export type CompareRow = {
  axis: Exclude<CompareAxis, "all">;
  id: string;
  label: string;
  budget: number;
  effort: Variant["effort"];
  rework: Variant["rework"];
  fixture: Variant["fixture"];
  experimentId: string;
  planned: number;
  completed: number;
  failed: number;
  paused: number;
  budgetExceeded: number;
  accepted: number | null;
  passRate: number | null;
  runnableRate: number | null;
  requests: number;
  inputTokens: number;
  outputTokens: number;
  estimatedCny: number;
  p95Ms: number | null;
  rerunNodes: string[];
  nodeRequests: Record<string, number>;
};

function positiveBudgets(values: number[]) {
  if (!values.length || values.some((v) => !Number.isFinite(v) || v <= 0))
    throw new BenchError("对照预算必须是正数");
  if (new Set(values).size !== values.length)
    throw new BenchError("对照预算不能重复");
  return [...values].sort((a, b) => a - b);
}

function efforts(values?: Variant["effort"][]) {
  const selected = values ?? ["low", "high", "max"];
  if (!selected.length || new Set(selected).size !== selected.length)
    throw new BenchError("思考强度不能重复或为空");
  if (selected.some((value) => !["low", "high", "max"].includes(value)))
    throw new BenchError("思考强度必须是 low、high 或 max");
  return selected;
}

function specs(
  axis: CompareAxis,
  budgets: number[],
  selectedEfforts: Variant["effort"][],
  runBudget: number,
): VariantSpec[] {
  const budgetSpecs = budgets.map((budget) => ({
    axis: "budget" as const,
    id: "budget-" + String(budget).replaceAll(".", "_"),
    label: "预算 ¥" + budget,
    budget,
    variant: { effort: "low", rework: "targeted", fixture: "clean" } as Variant,
  }));
  const thinking = (effort: Variant["effort"]): VariantSpec => ({
    axis: "thinking",
    id: "thinking-" + effort,
    label: "思考 " + effort,
    budget: runBudget,
    variant: { effort, rework: "targeted", fixture: "clean" },
  });
  const rework = (kind: Variant["rework"]): VariantSpec => ({
    axis: "rework",
    id: "rework-" + kind,
    label: "返工 " + kind,
    budget: 1,
    variant: { effort: "low", rework: kind, fixture: "frontend-error" },
  });
  if (axis === "budget") return budgetSpecs;
  if (axis === "thinking") return selectedEfforts.map(thinking);
  if (axis === "rework")
    return (["none", "full", "targeted"] as const).map(rework);
  return [
    ...budgetSpecs,
    ...selectedEfforts.map(thinking),
    ...(["none", "full", "targeted"] as const).map(rework),
  ];
}

function csvCell(value: unknown) {
  if (value === null || value === undefined) return "";
  const text = String(value);
  return /[",\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
}

function rowFor(
  spec: VariantSpec,
  summary: Trial,
  dataDir: string,
): CompareRow {
  const lines = readFileSync(
    join(dataDir, "benchmarks", summary.experimentId, "results.jsonl"),
    "utf8",
  )
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .map((value) => JSON.parse(value)) as {
    nodes?: { nodeId: string; round?: number; requests: number }[];
  }[];
  const nodeRequests: Record<string, number> = {};
  const rerun = new Set<string>();
  for (const line of lines) {
    for (const node of line.nodes ?? []) {
      nodeRequests[node.nodeId] =
        (nodeRequests[node.nodeId] ?? 0) + node.requests;
      if ((node.round ?? 1) > 1) rerun.add(node.nodeId);
    }
  }
  return {
    axis: spec.axis,
    id: spec.id,
    label: spec.label,
    budget: spec.budget,
    effort: spec.variant.effort,
    rework: spec.variant.rework,
    fixture: spec.variant.fixture,
    experimentId: summary.experimentId,
    planned: summary.planned,
    completed: summary.completed,
    failed: summary.failed,
    paused: summary.paused,
    budgetExceeded: summary.budgetExceeded,
    accepted: summary.accepted,
    passRate: summary.passRate,
    runnableRate: summary.runnableRate,
    requests: summary.requests,
    inputTokens: summary.inputTokens,
    outputTokens: summary.outputTokens,
    estimatedCny: summary.estimatedCny,
    p95Ms: summary.p95Ms,
    rerunNodes: [...rerun].sort(),
    nodeRequests,
  };
}

export function comparisonMarkdown(
  rows: CompareRow[],
  id: string,
  meta: { mode: Options["mode"]; model?: string },
) {
  const lines = [
    "# DevFlow P2.5 对照实验",
    "",
    `对照 ${id} · ${meta.mode} · 模型 ${meta.model ?? "未记录"} · 每个方案独立实验`,
    "",
    meta.mode === "stub"
      ? "stub 只验证变量是否传递、预算边界和返工路径。思考强度不会在 stub 中产生推理质量差异，业务结果不能外推到真实模型。"
      : "真实模型每个思考强度独立运行，费用和 Token 取自本次实验记录。样本量较小，只用于本次配置的对照。",
    "",
    "| 轴 | 方案 | 预算 | 思考 | 返工 | 完成 / 计划 | 通过率 | 可运行率 | 请求 | Token | 估算费用 | P95（ms） | 重做节点 |",
    "| --- | --- | ---: | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |",
  ];
  for (const row of rows)
    lines.push(
      `| ${row.axis} | ${row.label} | ${row.budget} | ${row.effort} | ${row.rework} | ${row.completed} / ${row.planned} | ${row.passRate == null ? "未测" : (row.passRate * 100).toFixed(1) + "%"} | ${row.runnableRate == null ? "未测" : (row.runnableRate * 100).toFixed(1) + "%"} | ${row.requests} | ${row.inputTokens + row.outputTokens} | ${row.estimatedCny} | ${row.p95Ms ?? "—"} | ${row.rerunNodes.join(",") || "—"} |`,
    );
  lines.push(
    "",
    "预算轴只改变上限，预算不足的样本不计入通过率分母。思考轴只改变工作流 effort。返工轴注入同一个前端类型缺陷，不返工、两端重做和定向重做使用同一份需求与 stub。",
    "",
  );
  return lines.join("\n");
}

export async function compare(options: CompareOptions) {
  const mode = options.mode ?? "stub";
  const axis = (options.axis ?? "all") as CompareAxis;
  if (!["all", "budget", "thinking", "rework"].includes(axis))
    throw new BenchError("对照轴必须是 all、budget、thinking 或 rework");
  if (mode === "live" && axis !== "thinking")
    throw new BenchError(
      "live 对照当前只支持 thinking 轴，避免注入故障或混合预算变量",
    );
  if (mode === "live" && !options.model)
    throw new BenchError("live 对照必须指定 --model");
  if (mode === "live" && !options.verify)
    throw new BenchError("live 思考强度对照必须启用 --verify");
  const budgets = positiveBudgets(options.budgets ?? [0.00001, 1]);
  if (
    options.budget !== undefined &&
    (!Number.isFinite(options.budget) || options.budget <= 0)
  )
    throw new BenchError("对照总预算必须是正数");
  const selectedEfforts = efforts(options.efforts);
  const dataDir = resolve(options.dataDir ?? defaultDir());
  const id = options.compareId ?? randomUUID();
  const rows: CompareRow[] = [];
  for (const spec of specs(
    axis,
    budgets,
    selectedEfforts,
    options.budget ?? 1,
  )) {
    const summary = await benchmark({
      ...options,
      mode,
      budget: spec.budget,
      variant: spec.variant,
      selection: options.selection ?? "B01",
      repeat: options.repeat ?? 1,
    });
    rows.push(rowFor(spec, summary, dataDir));
    options.log?.(
      `${spec.label} · ${summary.completed}/${summary.planned} completed`,
    );
  }
  const folder = join(dataDir, "comparisons", id);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const columns = [
    "axis",
    "id",
    "label",
    "budget",
    "effort",
    "rework",
    "fixture",
    "experimentId",
    "planned",
    "completed",
    "failed",
    "paused",
    "budgetExceeded",
    "accepted",
    "passRate",
    "runnableRate",
    "requests",
    "inputTokens",
    "outputTokens",
    "estimatedCny",
    "p95Ms",
    "rerunNodes",
  ] as const;
  const csv = [
    columns.join(","),
    ...rows.map((row) =>
      columns
        .map((key) =>
          csvCell(key === "rerunNodes" ? row.rerunNodes.join("|") : row[key]),
        )
        .join(","),
    ),
    "",
  ].join("\n");
  const markdown = comparisonMarkdown(rows, id, {
    mode,
    model: options.model,
  });
  writeFileSync(
    join(folder, "comparison.json"),
    JSON.stringify(
      {
        id,
        mode,
        model: options.model,
        ownerId: process.env.DEVFLOW_AUTH_USER?.trim() || "local",
        rows,
      },
      null,
      2,
    ) + "\n",
    { mode: 0o600 },
  );
  writeFileSync(join(folder, "comparison.csv"), csv, { mode: 0o600 });
  writeFileSync(join(folder, "comparison.md"), markdown + "\n", {
    mode: 0o600,
  });
  return { id, folder, rows, markdown };
}
