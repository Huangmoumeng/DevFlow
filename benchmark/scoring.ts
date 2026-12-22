import { z } from "zod";
import type { Job } from "./store.ts";

// The host owns the rubric. A truncated or forged subset cannot earn a pass.
export const rubric: Record<string, string[]> = {
  B01: [
    "amount_date",
    "create",
    "filter_order",
    "totals",
    "move_month",
    "delete",
    "restart",
  ],
  B02: [
    "sku",
    "paging",
    "movement",
    "atomic_stock",
    "edit",
    "recent",
    "restart",
  ],
  B03: [
    "session",
    "members",
    "owner",
    "transition",
    "reassign",
    "logout",
    "restart",
  ],
  B04: [
    "rooms",
    "time",
    "adjacent",
    "by_room",
    "atomic_booking",
    "cancel",
    "restart",
  ],
  B05: [
    "tenant_users",
    "owner",
    "isolation",
    "atomic_claim",
    "messages",
    "reopen",
    "restart",
  ],
};
const reportSchema = z.strictObject({
  ms: z.number().int().nonnegative(),
  results: z.record(
    z.string(),
    z.string().regex(/^(pass|value|json|request|timeout|http_[1-5]\d\d)$/),
  ),
});
export function grade(caseId: string, raw: unknown) {
  const { ms, results } = reportSchema.parse(raw);
  const keys = rubric[caseId];
  if (
    !keys ||
    Object.keys(results).length !== keys.length ||
    keys.some((key) => !Object.hasOwn(results, key))
  )
    throw Error("验收返回项与评分规则不匹配");
  const passed = keys.filter((k) => results[k] === "pass").length;
  return {
    ms,
    results,
    passed,
    total: keys.length,
    score: Math.round((10000 * passed) / keys.length) / 100,
    accepted: passed === keys.length,
  };
}
export type Business = ReturnType<typeof grade>;
type Row = Pick<Job, "caseId" | "status" | "durationMs" | "business"> & {
  artifact?: Pick<NonNullable<Job["artifact"]>, "execution">;
  estimatedCny: number;
  heldCny: number;
  inputTokens: number;
  outputTokens: number;
};
const round = (n: number) => Number(n.toFixed(10));
function aggregate(rows: Row[], verify: boolean) {
  const final = rows.filter(
    (r) => r.status === "completed" || r.status === "failed",
  );
  const n = final.length;
  const running = final.filter((r) => r.artifact?.execution === "passed");
  const accepted = running.filter((r) => r.business?.accepted).length;
  const passedGroups = running.reduce(
    (v, r) => v + (r.business?.passed ?? 0),
    0,
  );
  const gradedGroups = running.reduce(
    (v, r) => v + (r.business?.total ?? 0),
    0,
  );
  const failures: Record<string, number> = {};
  for (const r of running) {
    for (const [key, outcome] of Object.entries(r.business?.results ?? {})) {
      if (outcome === "pass") continue;
      const label = r.caseId + "." + key + " (" + outcome + ")";
      failures[label] = (failures[label] ?? 0) + 1;
    }
  }
  const rate = (v: number) => (verify && n ? round(v / n) : null);
  const ms = final.map((r) => r.durationMs).sort((a, b) => a - b);
  const mean = n ? ms.reduce((a, b) => a + b, 0) / n : null;
  return {
    planned: rows.length,
    finished: n,
    runnable: verify ? running.length : null,
    runnableRate: rate(running.length),
    accepted: verify ? accepted : null,
    passedGroups: verify ? passedGroups : null,
    gradedGroups: verify ? gradedGroups : null,
    failures,
    passRate: rate(accepted),
    meanScore:
      verify && n
        ? Number(
            (
              running.reduce((v, r) => v + (r.business?.score ?? 0), 0) / n
            ).toFixed(2),
          )
        : null,
    p95Ms: n ? ms[Math.ceil(n * 0.95) - 1] : null,
    meanMs: mean === null ? null : Math.round(mean),
    stdDevMs:
      mean === null
        ? null
        : Math.round(
            Math.sqrt(ms.reduce((v, x) => v + (x - mean) ** 2, 0) / n),
          ),
    tokens: rows.reduce((v, r) => v + r.inputTokens + r.outputTokens, 0),
    estimatedCny: round(rows.reduce((v, r) => v + r.estimatedCny, 0)),
    heldCny: round(rows.reduce((v, r) => v + r.heldCny, 0)),
  };
}
export function summarize(rows: Row[], verify: boolean) {
  const byCase = Object.fromEntries(
    [...new Set(rows.map((r) => r.caseId))].map((id) => [
      id,
      aggregate(
        rows.filter((r) => r.caseId === id),
        verify,
      ),
    ]),
  );
  return { verify, ...aggregate(rows, verify), byCase };
}
type Stats = ReturnType<typeof aggregate>;
const csvCell = (value: unknown) => {
  if (value === null || value === undefined) return "";
  const text = String(value);
  return /[",\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
};
const metricColumns = [
  "caseId",
  "planned",
  "finished",
  "runnable",
  "runnableRate",
  "accepted",
  "passRate",
  "meanScore",
  "passedGroups",
  "gradedGroups",
  "tokens",
  "estimatedCny",
  "heldCny",
  "meanMs",
  "stdDevMs",
  "p95Ms",
] as const;
type MetricColumn = (typeof metricColumns)[number];
function metricRow(
  caseId: string,
  stats: Stats,
): Record<MetricColumn, unknown> {
  return {
    caseId,
    planned: stats.planned,
    finished: stats.finished,
    runnable: stats.runnable,
    runnableRate: stats.runnableRate,
    accepted: stats.accepted,
    passRate: stats.passRate,
    meanScore: stats.meanScore,
    passedGroups: stats.passedGroups,
    gradedGroups: stats.gradedGroups,
    tokens: stats.tokens,
    estimatedCny: stats.estimatedCny,
    heldCny: stats.heldCny,
    meanMs: stats.meanMs,
    stdDevMs: stats.stdDevMs,
    p95Ms: stats.p95Ms,
  };
}
export function csv(stats: ReturnType<typeof summarize>) {
  const rows = [
    ...Object.entries(stats.byCase).map(([caseId, value]) =>
      metricRow(caseId, value),
    ),
    metricRow("TOTAL", stats),
  ];
  return [
    metricColumns.join(","),
    ...rows.map((row) =>
      metricColumns.map((key) => csvCell(row[key])).join(","),
    ),
    "",
  ].join("\n");
}
export function markdown(
  stats: ReturnType<typeof summarize>,
  meta: {
    mode: string;
    experimentId: string;
    created: string;
    environment: { commit: string | null; sourceHash: string };
  },
) {
  const all: [string, Stats][] = [
    ...Object.entries(stats.byCase),
    ["合计", stats],
  ];
  const percent = (v: number | null) =>
    v === null ? "未测" : (100 * v).toFixed(1) + "%";
  const table = (
    title: string,
    columns: string[],
    row: (s: Stats) => unknown[],
  ) => [
    "## " + title,
    "",
    "| 需求 | " + columns.join(" | ") + " |",
    "| --- |" + " ---: |".repeat(columns.length),
    ...all.map(
      ([name, s]) =>
        "| " + [name, ...row(s).map((v) => v ?? "—")].join(" | ") + " |",
    ),
    "",
  ];
  return [
    "# 全栈项目评测 · " + meta.mode,
    "",
    "实验 " +
      meta.experimentId +
      " · " +
      meta.created +
      " · " +
      (meta.environment.commit?.slice(0, 10) ?? "源码副本") +
      " · 源码摘要 " +
      meta.environment.sourceHash.slice(0, 12),
    "",
    meta.mode === "stub"
      ? "固定样例回归，Token 和费用为模拟值。真实模型支出为 ¥0，不能据此推断模型质量。"
      : "真实模型估算费用，未确认预留单列。模型与价格见本地 config.json。",
    "",
    stats.verify
      ? "每组 7 项 API 检查等权，全部通过才计为业务通过。可运行要求六阶段检查通过。首页冒烟不覆盖完整 UI 操作。"
      : "未启用隔离验证，业务通过率、分数和可运行率均未测。",
    "",
    "通过率和时延仅统计已终结样本，执行失败计入分母。费用包含未完成样本，暂停等待时间不计入时延。",
    "",
    ...table(
      "业务通过率",
      ["终结 / 计划", "通过", "通过率", "均分 / 100", "检查通过 / 已测"],
      (s) => [
        s.finished + " / " + s.planned,
        s.accepted,
        percent(s.passRate),
        s.meanScore,
        s.gradedGroups === null
          ? null
          : s.passedGroups + " / " + s.gradedGroups,
      ],
    ),
    ...Object.entries(stats.failures).map(
      ([key, count]) => "- " + key + " × " + count,
    ),
    "",
    ...table("可运行率", ["可运行", "终结", "可运行率"], (s) => [
      s.runnable,
      s.finished,
      percent(s.runnableRate),
    ]),
    ...table(
      "费用" + (meta.mode === "stub" ? "（模拟）" : ""),
      ["Token", "已结算估算（元）", "待确认（元）"],
      (s) => [s.tokens, s.estimatedCny, s.heldCny],
    ),
    ...table(
      "端到端时延",
      ["样本", "均值（ms）", "总体标准差（ms）", "P95（ms）"],
      (s) => [s.finished, s.meanMs, s.stdDevMs, s.p95Ms],
    ),
  ].join("\n");
}
