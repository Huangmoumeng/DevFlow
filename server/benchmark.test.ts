import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { modelReader, modelStore } from "./models.ts";
import { root } from "../server/config.ts";
import { benchmark, ledger } from "../benchmark/runner.ts";
import { suite } from "../benchmark/suite.ts";
import { openExperiment, account } from "../benchmark/store.ts";
import type { ModelMetrics } from "../shared/metrics.ts";

function setup(t: TestContext) {
  const dataDir = mkdtempSync(join(tmpdir(), "devflow-bench-"));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const parent = join(dataDir, "benchmarks");
  const opts = { mode: "stub" as const, dataDir };
  const rows = (id: string) =>
    readFileSync(join(parent, id, "results.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
  return { parent, opts, rows };
}

test("live preflight reads legacy profiles without migrating or sending a request", async (t) => {
  const { opts } = setup(t);
  const file = join(opts.dataDir, "devflow.sqlite");
  const profile = {
    id: crypto.randomUUID(),
    name: "test-profile",
    baseUrl: "http://127.0.0.1",
    model: "test-model",
  };
  const db = new DatabaseSync(file);
  try {
    modelStore(db, opts.dataDir).put(profile, "local-only", "alice");
    const reader = modelReader(db, opts.dataDir);
    assert.deepEqual(reader.all("alice"), [profile]);
    assert.deepEqual(reader.all("bob"), []);
    assert.equal(reader.resolveModel(profile.id, {}, "bob"), undefined);
    db.exec("ALTER TABLE models DROP COLUMN owner_id");
  } finally {
    db.close();
  }
  const before = readFileSync(file);
  const fetchSpy = t.mock.method(globalThis, "fetch", () => {
    throw Error("network disabled");
  });
  const report = await benchmark({
    dataDir: opts.dataDir,
    mode: "live",
    model: profile.name,
    selection: "B01",
    budget: 1,
    signal: AbortSignal.abort(),
  });
  assert.equal(report.requests, 0);
  assert.equal(fetchSpy.mock.callCount(), 0);
  const legacy = new DatabaseSync(file, { readOnly: true });
  try {
    const reader = modelReader(legacy, opts.dataDir);
    assert.deepEqual(reader.all(), [profile]);
    assert.deepEqual(reader.all("alice"), []);
    assert.equal(reader.resolveModel(profile.id, {}, "alice"), undefined);
    assert.equal(
      reader.resolveModel(profile.id, {})?.OPENAI_MODEL,
      profile.model,
    );
  } finally {
    legacy.close();
  }
  assert.deepEqual(readFileSync(file), before);
});

test("five pinned case contracts; default excludes holdout; repeat isolates runs and never calls network", async (t) => {
  const { parent, opts, rows } = setup(t);
  const sentinel = "never-store-this-test-key";
  const prev = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = sentinel;
  t.after(() => {
    if (prev === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = prev;
  });
  const fetchSpy = t.mock.method(globalThis, "fetch", () => {
    throw Error("network disabled");
  });
  assert.deepEqual(
    suite().map((c) => c.id),
    ["B01", "B02", "B03", "B04"],
  );
  assert.equal(suite("B05")[0].holdout, true);
  const summary = await benchmark({ ...opts, selection: "all", repeat: 2 });
  assert.equal(summary.completed, 10);
  assert.equal(summary.requests, 40);
  assert.equal(summary.simulated, true);
  assert.equal(fetchSpy.mock.callCount(), 0);
  const jobs = rows(summary.experimentId);
  assert.equal(new Set(jobs.map((j) => j.runId)).size, 10);
  assert.equal(new Set(jobs.map((j) => j.artifact.sha256)).size, 5);
  for (let i = 0; i < 5; i++) {
    assert.equal(jobs[i].artifact.sha256, jobs[i + 5].artifact.sha256);
    assert.equal(jobs[i].inputTokens, jobs[i + 5].inputTokens);
    assert.equal(jobs[i].artifact.review, "stub");
    assert.equal(jobs[i].artifact.execution, "unverified");
  }
  const dir = join(parent, summary.experimentId);
  const reportCsv = readFileSync(join(dir, "report.csv"), "utf8");
  assert.match(reportCsv, /^caseId,planned,finished,runnable,/);
  assert.match(reportCsv, /TOTAL,10,10,/);
  for (const file of readdirSync(dir))
    assert.ok(!readFileSync(join(dir, file)).includes(sentinel));
  const c = JSON.parse(readFileSync(join(dir, "config.json"), "utf8"));
  assert.equal(c.environment.sourceHash.length, 64);
  assert.equal(c.cases.length, 5);
  assert.ok(
    c.cases.every(
      (c: { flow: { steps: unknown[] } }) => c.flow.steps.length === 7,
    ),
  );
});

test("stop between cases, resume twice, skip committed work and keep original run IDs", async (t) => {
  const { opts, rows } = setup(t);
  const a = await benchmark({ ...opts, selection: "B01,B03", stopAfter: 1 });
  const before = rows(a.experimentId);
  assert.deepEqual(
    before.map((v) => v.status),
    ["completed", "pending"],
  );
  const b = await benchmark({ ...opts, resume: a.experimentId });
  const after = rows(a.experimentId);
  assert.deepEqual(before[0], after[0]);
  assert.equal(before[1].runId, after[1].runId);
  assert.equal(b.completed, 2);
  const c = await benchmark({ ...opts, resume: a.experimentId });
  assert.equal(c.requests, 8);
  assert.equal(c.occupiedCny, b.occupiedCny);
  assert.deepEqual(rows(a.experimentId), after);
});

test("interrupt after a committed branch and reuse it when the graph resumes", async (t) => {
  const { parent, opts, rows } = setup(t);
  const ctl = new AbortController();
  const first = await benchmark({
    ...opts,
    selection: "B02",
    signal: ctl.signal,
    log: (s) => {
      if (s.includes("n2 done")) ctl.abort();
    },
  });
  assert.equal(rows(first.experimentId)[0].status, "paused");
  const final = await benchmark({ ...opts, resume: first.experimentId });
  assert.equal(final.completed, 1);
  const store = openExperiment(parent, final.experimentId);
  try {
    const job = store.get(store.ids()[0]);
    assert.equal(job.attempts, 2);
    assert.equal(job.charges.filter((c) => c.nodeId === "n2").length, 1);
    assert.equal(
      job.events.filter((e) => e.type === "done" && e.id === "n2").length,
      1,
    );
    assert.equal(job.events.filter((e) => e.approval).length, 1);
  } finally {
    store.close();
  }
});

test("process exit after a committed node releases the writer lock and preserves spend", async (t) => {
  const { parent, opts, rows } = setup(t);
  const child = spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      "--input-type=module",
      "-e",
      `
 import {benchmark} from "./benchmark/runner.ts";
 await benchmark({mode:"stub",selection:"B04",log(line){
   if(line.endsWith("n4 done"))process.exit(42);
 }});
 `,
    ],
    {
      cwd: root,
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        TEMP: tmpdir(),
        TMP: tmpdir(),
        DEVFLOW_DATA_DIR: opts.dataDir,
      },
      timeout: 60000,
    },
  );
  assert.equal(child.status, 42);
  const [id] = readdirSync(parent);
  const resumed = await benchmark({ ...opts, resume: id });
  assert.equal(resumed.completed, 1);
  assert.equal(resumed.requests, 4);
  assert.equal(rows(id)[0].attempts, 2);
});

test("budget applies across cases, blocks before dispatch and leaves later runs pending", async (t) => {
  const { opts, rows, parent } = setup(t);
  const empty = await benchmark({ ...opts, selection: "B01", budget: 0.00001 });
  assert.equal(empty.requests, 0);
  assert.equal(rows(empty.experimentId)[0].status, "budget_exceeded");
  const part = await benchmark({
    ...opts,
    selection: "B01",
    repeat: 6,
    budget: 0.35,
  });
  assert.ok(part.completed > 0 && part.completed < 6);
  assert.ok(part.occupiedCny <= 0.35);
  assert.ok(
    rows(part.experimentId).some((r) => r.status === "budget_exceeded"),
  );
  const done = await benchmark({
    ...opts,
    resume: part.experimentId,
    budget: 2,
  });
  assert.equal(done.completed, 6);
  assert.equal(done.requests, 24);
  const c = JSON.parse(
    readFileSync(join(parent, done.experimentId, "config.json"), "utf8"),
  );
  assert.deepEqual(
    c.budgets.map((b: { limit: number }) => b.limit),
    [0.35, 2],
  );
});

test("lost usage stays held after a simulated process crash, and settlement is idempotent", async (t) => {
  const { opts, parent } = setup(t);
  const a = await benchmark({ ...opts, selection: "B03", budget: 0.001 });
  const db = openExperiment(parent, a.experimentId);
  const j = db.get(db.ids()[0]);
  try {
    const reserve = ledger(
      { input: 2, cached: 0.04, output: 8, limit: 1 },
      0,
      j,
      () => db.save(j),
    );
    const metric: ModelMetrics = { requests: 0 };
    const settle = reserve("n2", metric, "{}", 100);
    metric.usage = { input: 10, output: 20 };
    metric.cachedInputTokens = 5;
    settle();
    settle();
    reserve("n3", { requests: 0 }, "{}", 50);
    j.status = "running";
    db.save(j);
    assert.equal(account(j.charges).estimatedCny, 0.0001702);
  } finally {
    db.close();
  }
  const b = await benchmark({ ...opts, resume: a.experimentId });
  assert.equal(b.pendingRequests, 1);
  assert.equal(b.requests, 2);
  assert.equal(b.heldCny, 0.000916);
  const c = await benchmark({ ...opts, resume: a.experimentId, budget: 2 });
  assert.equal(c.completed, 1);
  assert.equal(c.requests, 6);
  assert.equal(c.pendingRequests, 1);
});

test("invalid selections, unsafe resumes, changing fixtures and concurrent writers are rejected", async (t) => {
  const { parent, opts } = setup(t);
  for (const selection of ["B01,B01", "../B01", "B08"])
    await assert.rejects(benchmark({ ...opts, selection }));
  await assert.rejects(benchmark({ ...opts, resume: "../../data" }));
  await assert.rejects(benchmark({ ...opts, repeat: 0 }));
  await assert.rejects(benchmark({ ...opts, model: "unexpected" }));
  await assert.rejects(benchmark({ ...opts, mode: "live" }), /上限/);
  const a = await benchmark({
    ...opts,
    selection: "B01",
    repeat: 2,
    stopAfter: 1,
  });
  await assert.rejects(
    benchmark({ ...opts, resume: a.experimentId, selection: "B02" }),
  );
  const db = openExperiment(parent, a.experimentId);
  try {
    await assert.rejects(
      benchmark({ ...opts, resume: a.experimentId }),
      /并发/,
    );
    const c = db.config();
    c.cases[0].flow.task = "changed";
    db.updateConfig(c);
  } finally {
    db.close();
  }
  await assert.rejects(benchmark({ ...opts, resume: a.experimentId }), /改变/);
});
