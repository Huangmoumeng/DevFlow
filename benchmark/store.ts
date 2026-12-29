import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  existsSync,
  writeFileSync,
  renameSync,
  realpathSync,
} from "node:fs";
import { join, relative, isAbsolute, sep } from "node:path";
import { root } from "../server/config.ts";
import { summarizeMetrics, type NodeMetric } from "../shared/metrics.ts";
import type { RunEvent } from "../shared/flow.ts";
import {
  BenchError,
  type Case,
  type Variant,
  baseline,
  provenance,
} from "./suite.ts";
import { summarize, markdown, csv, type Business } from "./scoring.ts";

export type Mode = "stub" | "live";
export type Config = {
  version: 1;
  experimentId: string;
  created: string;
  ownerId?: string;
  mode: Mode;
  model: string;
  profileHash?: string;
  cases: Case[];
  repeat: number;
  preset: typeof baseline;
  variant?: Variant;
  variantHash?: string;
  solo?: boolean;
  environment: ReturnType<typeof provenance>;
  budgets: { at: string; limit: number }[];
};
export type Charge = {
  nodeId: string;
  at: string;
  maxOutputTokens: number;
  reserved: number;
  settled?: number;
  input?: number;
  output?: number;
  cached?: number;
};
export type Job = {
  runId: string;
  caseId: string;
  repeat: number;
  status:
    | "pending"
    | "running"
    | "paused"
    | "budget_exceeded"
    | "completed"
    | "failed";
  attempts: number;
  started?: string;
  updated?: string;
  durationMs: number;
  events: RunEvent[];
  metrics: NodeMetric[];
  charges: Charge[];
  error?: string;
  business?: Business;
  artifact?: {
    sha256: string;
    digests: Record<string, string>;
    files: number;
    review: "stub" | "passed" | "failed";
    execution: string;
  };
};
export const now = () => new Date().toISOString();
const money = (x: number) => Number(x.toFixed(10));
export function account(charges: Charge[]) {
  const sum = (field: "input" | "output" | "cached") =>
    charges.reduce((n, c) => n + (c[field] ?? 0), 0);
  const reserved = charges.filter((c) => c.settled === undefined);
  return {
    requests: charges.length,
    inputTokens: sum("input"),
    outputTokens: sum("output"),
    cachedTokens: sum("cached"),
    pendingRequests: reserved.length,
    heldCny: money(reserved.reduce((n, c) => n + c.reserved, 0)),
    estimatedCny: money(charges.reduce((n, c) => n + (c.settled ?? 0), 0)),
    occupiedCny: money(
      charges.reduce((n, c) => n + (c.settled ?? c.reserved), 0),
    ),
  };
}
export function result(job: Job) {
  const { events, metrics, charges, ...info } = job;
  return {
    ...info,
    ...account(charges),
    nodes: summarizeMetrics(metrics, job.durationMs).nodes,
    verification: events
      .filter((e) => e.type === "done" && e.verification)
      .map((e) => ({
        round: e.round,
        ms: e.verification!.ms,
        checks: e.verification!.checks.map((c) => ({
          stage: c.stage,
          ms: c.ms,
          passed: !c.error,
        })),
      })),
  };
}

function external(dir: string) {
  const path = relative(realpathSync(root), dir);
  if (!isAbsolute(path) && path !== ".." && !path.startsWith(".." + sep))
    throw new BenchError("实验数据目录必须位于仓库外");
}

export function openExperiment(parent: string, id: string, create = false) {
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id))
    throw new BenchError("实验 ID 无效");
  external(parent);
  const folder = join(parent, id);
  if (create) mkdirSync(folder, { recursive: true, mode: 0o700 });
  else if (!existsSync(join(folder, "experiment.sqlite")))
    throw new BenchError("找不到实验记录");
  external(realpathSync(folder));
  // A separate SQLite lock survives individual commits and is released on process death.
  const gate = new DatabaseSync(join(folder, "lock.sqlite"));
  try {
    gate.exec("BEGIN EXCLUSIVE");
  } catch {
    gate.close();
    throw new BenchError("实验正在运行，不能并发恢复");
  }
  let db: DatabaseSync;
  try {
    db = new DatabaseSync(join(folder, "experiment.sqlite"));
    db.exec(
      "PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS config(id INTEGER PRIMARY KEY,body TEXT NOT NULL); CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,body TEXT NOT NULL)",
    );
  } catch (e) {
    gate.close();
    throw e;
  }
  const save = db.prepare("UPDATE jobs SET body=? WHERE id=?");
  const config = () =>
    JSON.parse(
      String(db.prepare("SELECT body FROM config WHERE id=1").get()?.body),
    ) as Config;
  const get = (runId: string) =>
    JSON.parse(
      String(db.prepare("SELECT body FROM jobs WHERE id=?").get(runId)?.body),
    ) as Job;
  const ids = () =>
    db
      .prepare("SELECT id FROM jobs ORDER BY rowid")
      .all()
      .map((r) => String(r.id));
  function write(name: string, value: string) {
    const tmp = join(folder, name + ".tmp");
    writeFileSync(tmp, value, { mode: 0o600 });
    renameSync(tmp, join(folder, name));
  }
  return {
    folder,
    config,
    get,
    ids,
    init(c: Config) {
      db.exec("BEGIN IMMEDIATE");
      try {
        db.prepare("INSERT INTO config VALUES (1,?)").run(JSON.stringify(c));
        const add = db.prepare("INSERT INTO jobs VALUES (?,?)");
        for (let rep = 1; rep <= c.repeat; rep++)
          for (const item of c.cases) {
            const job: Job = {
              runId: randomUUID(),
              caseId: item.id,
              repeat: rep,
              status: "pending",
              durationMs: 0,
              attempts: 0,
              events: [],
              metrics: [],
              charges: [],
            };
            add.run(job.runId, JSON.stringify(job));
          }
        db.exec("COMMIT");
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
    updateConfig(c: Config) {
      db.prepare("UPDATE config SET body=? WHERE id=1").run(JSON.stringify(c));
    },
    save(job: Job) {
      save.run(JSON.stringify(job), job.runId);
    },
    export() {
      const c = config();
      const charges: Charge[] = [];
      const records = ids().map((id) => {
        const j = get(id);
        charges.push(...j.charges);
        return result(j);
      });
      const stats = summarize(
        records,
        !!c.cases[0].flow.execution?.verifyProject,
      );
      const totals = {
        ...stats,
        experimentId: id,
        mode: c.mode,
        simulated: c.mode === "stub",
        actualCny: c.mode === "stub" ? 0 : null,
        limitCny: c.budgets.at(-1)!.limit,
        ...account(charges),
        completed: records.filter((r) => r.status === "completed").length,
        failed: records.filter((r) => r.status === "failed").length,
        paused: records.filter((r) => r.status === "paused").length,
        pending: records.filter((r) => r.status === "pending").length,
        budgetExceeded: records.filter((r) => r.status === "budget_exceeded")
          .length,
        durationMs: records.reduce((n, r) => n + r.durationMs, 0),
        reasoningTokens: records.reduce(
          (n, r) =>
            n + r.nodes.reduce((sum, m) => sum + (m.reasoningTokens ?? 0), 0),
          0,
        ),
        updated: now(),
      };
      write("config.json", JSON.stringify(c, null, 2) + "\n");
      write(
        "results.jsonl",
        records.map((r) => JSON.stringify(r)).join("\n") + "\n",
      );
      write("summary.json", JSON.stringify(totals, null, 2) + "\n");
      write("report.md", markdown(stats, c));
      write("report.csv", csv(stats));
      return totals;
    },
    close() {
      try {
        db.close();
      } finally {
        gate.close();
      }
    },
  };
}
export type Store = ReturnType<typeof openExperiment>;
