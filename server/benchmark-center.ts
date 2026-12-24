import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { homedir } from "node:os";
import type {
  BenchmarkCenter,
  BenchmarkCenterItem,
  BenchmarkDetail,
  BenchmarkKind,
} from "../shared/benchmark-center.ts";

const idPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const maxReportBytes = 1024 * 1024;

type Json = Record<string, any>;
function jsonFile(path: string): Json | undefined {
  try {
    const value = JSON.parse(readFileSync(path, "utf8"));
    return value && typeof value === "object" && !Array.isArray(value)
      ? value
      : undefined;
  } catch {
    return undefined;
  }
}
function textFile(path: string) {
  try {
    const stat = statSync(path);
    if (!stat.isFile() || stat.size > maxReportBytes) return "";
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
}
function folders(path: string) {
  if (!existsSync(path)) return [] as string[];
  try {
    return readdirSync(path, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && idPattern.test(entry.name))
      .map((entry) => entry.name);
  } catch {
    return [] as string[];
  }
}
const number = (value: unknown, fallback = 0) =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback;
const nullableNumber = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) ? value : null;
const string = (value: unknown, fallback: string) =>
  typeof value === "string" && value.length ? value : fallback;

function status(summary: Json) {
  if (number(summary.pending) > 0) return "待执行";
  if (number(summary.paused) > 0) return "已暂停";
  if (number(summary.budgetExceeded) > 0) return "预算不足";
  if (number(summary.failed) > 0) return "有失败";
  return "已完成";
}

function item(
  kind: BenchmarkKind,
  id: string,
  config: Json,
  summary: Json,
): BenchmarkCenterItem {
  return {
    id,
    kind,
    created: string(config.created, string(summary.updated, "未知时间")),
    mode: config.mode === "live" ? "live" : "stub",
    model: string(config.model, config.mode === "live" ? "未记录" : "stub-v2"),
    status: status(summary),
    planned: number(summary.planned),
    completed: number(summary.completed ?? summary.finished),
    accepted:
      summary.accepted === null || summary.accepted === undefined
        ? null
        : number(summary.accepted),
    passRate: nullableNumber(summary.passRate),
    runnableRate: nullableNumber(summary.runnableRate),
    estimatedCny: number(summary.estimatedCny),
    p95Ms: nullableNumber(summary.p95Ms),
    updated: typeof summary.updated === "string" ? summary.updated : undefined,
  };
}

function safeId(id: string) {
  return idPattern.test(id) ? id : undefined;
}
function readRows(path: string) {
  const text = textFile(path);
  if (!text) return [] as Json[];
  const rows: Json[] = [];
  for (const line of text.split(/\r?\n/).filter(Boolean).slice(0, 200)) {
    try {
      const value = JSON.parse(line);
      if (value && typeof value === "object" && !Array.isArray(value))
        rows.push(value);
    } catch {
      // A partially written row is omitted from the read-only view.
    }
  }
  return rows;
}

export function benchmarkDataDir(env: NodeJS.ProcessEnv = process.env) {
  if (env.DEVFLOW_DATA_DIR?.trim()) return resolve(env.DEVFLOW_DATA_DIR.trim());
  return resolve(
    join(
      env.LOCALAPPDATA ||
        env.XDG_DATA_HOME ||
        join(homedir(), ".local", "share"),
      "DevFlow",
      "data",
    ),
  );
}

export function createBenchmarkCenter(dataDir: string, ownerId?: string) {
  const base = resolve(dataDir);
  const root = join(base, "benchmarks");
  const matrixRoot = join(base, "matrices");
  const comparisonRoot = join(base, "comparisons");
  const ownedByCurrentUser = (value: Json | undefined) =>
    !ownerId || !value?.ownerId || value.ownerId === ownerId;

  function list(): BenchmarkCenter {
    const experiments = folders(root)
      .flatMap((id) => {
        const config = jsonFile(join(root, id, "config.json"));
        const summary = jsonFile(join(root, id, "summary.json"));
        return config && summary && ownedByCurrentUser(config)
          ? [item("benchmark", id, config, summary)]
          : [];
      })
      .sort((a, b) => b.created.localeCompare(a.created));
    const matrices = folders(matrixRoot)
      .flatMap((id) => {
        const matrix = jsonFile(join(matrixRoot, id, "matrix.json"));
        if (!matrix || !ownedByCurrentUser(matrix)) return [];
        const rows = Array.isArray(matrix.results) ? matrix.results : [];
        const first = rows[0] && typeof rows[0] === "object" ? rows[0] : {};
        const summary = {
          ...first,
          planned: rows.reduce((n, r) => n + number(r?.planned), 0),
          completed: rows.reduce((n, r) => n + number(r?.completed), 0),
          accepted: rows.reduce((n, r) => n + number(r?.accepted), 0),
          estimatedCny: rows.reduce((n, r) => n + number(r?.estimatedCny), 0),
          p95Ms: rows.length
            ? Math.max(...rows.map((r) => number(r?.p95Ms)))
            : null,
          updated: matrix.created,
        };
        return [item("matrix", id, matrix, summary)];
      })
      .sort((a, b) => b.created.localeCompare(a.created));
    const comparisons = folders(comparisonRoot)
      .flatMap((id) => {
        const comparison = jsonFile(
          join(comparisonRoot, id, "comparison.json"),
        );
        if (!comparison || !ownedByCurrentUser(comparison)) return [];
        const rows = Array.isArray(comparison.rows) ? comparison.rows : [];
        const first = rows[0] && typeof rows[0] === "object" ? rows[0] : {};
        const summary = {
          ...first,
          planned: rows.reduce((n, r) => n + number(r?.planned), 0),
          completed: rows.reduce((n, r) => n + number(r?.completed), 0),
          accepted: rows.reduce((n, r) => n + number(r?.accepted), 0),
          estimatedCny: rows.reduce((n, r) => n + number(r?.estimatedCny), 0),
          p95Ms: rows.length
            ? Math.max(...rows.map((r) => number(r?.p95Ms)))
            : null,
          updated: comparison.created,
        };
        return [
          item(
            "comparison",
            id,
            {
              created: comparison.created,
              mode: comparison.mode,
              model: comparison.model,
            },
            summary,
          ),
        ];
      })
      .sort((a, b) => b.created.localeCompare(a.created));
    return {
      version: 1 as const,
      generatedAt: new Date().toISOString(),
      experiments,
      matrices,
      comparisons,
    };
  }

  function detail(
    kind: BenchmarkKind,
    rawId: string,
  ): BenchmarkDetail | undefined {
    const id = safeId(rawId);
    if (!id) return undefined;
    const folder = join(
      kind === "benchmark"
        ? root
        : kind === "matrix"
          ? matrixRoot
          : comparisonRoot,
      id,
    );
    if (!existsSync(folder)) return undefined;
    const primary = jsonFile(
      join(folder, kind === "benchmark" ? "summary.json" : kind + ".json"),
    );
    if (!primary) return undefined;
    const config =
      kind === "benchmark" ? jsonFile(join(folder, "config.json")) : undefined;
    const ownerRecord = config ?? primary;
    if (!ownedByCurrentUser(ownerRecord)) return undefined;
    const safeConfig = config
      ? {
          version: config.version,
          experimentId: config.experimentId,
          created: config.created,
          mode: config.mode,
          model: config.model,
          repeat: config.repeat,
          cases: Array.isArray(config.cases)
            ? config.cases.map((c) => ({
                id: c.id,
                name: c.name,
                holdout: c.holdout,
              }))
            : [],
          budgets: config.budgets,
          environment: config.environment
            ? {
                commit: config.environment.commit,
                node: config.environment.node,
                platform: config.environment.platform,
                sourceHash: config.environment.sourceHash,
              }
            : undefined,
        }
      : undefined;
    return {
      version: 1,
      kind,
      id,
      summary: primary,
      ...(safeConfig ? { config: safeConfig } : {}),
      ...(kind === "benchmark"
        ? { records: readRows(join(folder, "results.jsonl")) }
        : {}),
      reportMarkdown: textFile(
        join(folder, kind === "benchmark" ? "report.md" : "report.md"),
      ),
      reportCsv: textFile(
        join(folder, kind === "benchmark" ? "report.csv" : "report.csv"),
      ),
    };
  }

  return { list, detail };
}
