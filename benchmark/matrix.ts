import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { benchmark, defaultDir, type Options } from "./runner.ts";

export type MatrixOptions = Omit<Options, "budget" | "resume"> & {
  budgets: number[];
  matrixId?: string;
  holdout?: boolean;
};

function validateBudgets(values: number[]) {
  if (!values.length || values.some((v) => !Number.isFinite(v) || v <= 0))
    throw Error("预算档位必须是正数");
  const unique = [...new Set(values)].sort((a, b) => a - b);
  if (unique.length !== values.length) throw Error("预算档位不能重复");
  return unique;
}

export function matrixMarkdown(
  rows: Awaited<ReturnType<typeof benchmark>>[],
  meta: { matrixId: string; mode: string; budgets: number[]; holdout: boolean },
) {
  const lines = [
    "# DevFlow 预算档位矩阵",
    "",
    `矩阵 ${meta.matrixId} · ${meta.mode} · ${meta.holdout ? "留出集" : "开发集"} · 档位 ${meta.budgets.join(", ")} 元`,
    "",
    meta.mode === "stub"
      ? "固定 stub 只用于验证矩阵执行和预算边界。真实模型费用为 ¥0，质量曲线不能代表模型效果。"
      : "每个档位是独立实验，费用取自对应实验记录。",
    "",
    "低预算未完成的样本保留在 pending / budgetExceeded 列，不把未执行样本当成通过或失败。",
    "",
    "| 预算上限（元） | 计划 | 完成 | 业务通过率 | 可运行率 | 已结算（元） | 待确认（元） | Token | P95（ms） | 预算不足 |",
    "| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  ];
  for (const row of rows) {
    const percent = (v: number | null | undefined) =>
      v == null ? "—" : (v * 100).toFixed(1) + "%";
    lines.push(
      `| ${row.limitCny} | ${row.planned} | ${row.completed} | ${percent(row.passRate)} | ${percent(row.runnableRate)} | ${row.estimatedCny} | ${row.heldCny} | ${row.inputTokens + row.outputTokens} | ${row.p95Ms ?? "—"} | ${row.budgetExceeded} |`,
    );
  }
  lines.push(
    "",
    "矩阵只比较相同需求集、重复次数、模型配置和验证开关。预算档位改变后应重新运行，禁止用不同源码摘要的实验拼接质量曲线。",
    "",
  );
  return lines.join("\n");
}

export async function budgetMatrix(options: MatrixOptions) {
  const budgets = validateBudgets(options.budgets);
  const matrixId = options.matrixId ?? randomUUID();
  const results: Awaited<ReturnType<typeof benchmark>>[] = [];
  for (const budget of budgets) {
    const summary = await benchmark({ ...options, budget });
    results.push(summary);
    options.log?.(
      `matrix ${matrixId} · ¥${budget} · ${summary.completed}/${summary.planned} completed`,
    );
  }
  const parent = resolve(options.dataDir ?? defaultDir());
  const folder = join(parent, "matrices", matrixId);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const meta = {
    matrixId,
    mode: options.mode,
    model: options.model ?? (options.mode === "stub" ? "stub-v2" : "未提供"),
    holdout: options.holdout ?? false,
    budgets,
    created: new Date().toISOString(),
  };
  writeFileSync(
    join(folder, "matrix.json"),
    JSON.stringify({ ...meta, results }, null, 2) + "\n",
    { mode: 0o600 },
  );
  writeFileSync(
    join(folder, "report.md"),
    matrixMarkdown(results, meta) + "\n",
    {
      mode: 0o600,
    },
  );
  return { ...meta, folder, results };
}
