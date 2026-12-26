import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir, platform, arch } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import {
  listenForTest,
  startTestProcess,
  stopHttpServer,
  stopTestProcess,
} from "./test-server.ts";
import { classifyRun, p95 } from "./load-metrics.ts";

const { values } = parseArgs({
  options: {
    levels: { type: "string", default: "1,2,4,8,16,32,64" },
    rounds: { type: "string", default: "30" },
  },
});
const levels = values.levels.split(",").map(Number);
const rounds = Number(values.rounds);
const warmup = 2;
const delayMs = 50;
assert.ok(
  [...levels, rounds].every((n) => Number.isSafeInteger(n) && n > 0),
  "Expected positive levels and rounds",
);
const timeout = () => AbortSignal.timeout(15000);
const totals = { saved: [], busy: [], health: [] };

async function load(level, dir) {
  let calls = 0;
  const stub = createServer(async (req, res) => {
    req.resume();
    if (req.method !== "POST" || req.url !== "/v1/chat/completions")
      return res.writeHead(404).end();
    calls++;
    await delay(delayMs);
    res.writeHead(200, { "Content-Type": "application/json" }).end(
      JSON.stringify({
        id: "stub",
        object: "chat.completion",
        created: 1,
        model: "load-stub",
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: "ok" },
            finish_reason: "stop",
          },
        ],
      }),
    );
  });
  const stubUrl = await listenForTest(stub);
  let service;
  try {
    service = await startTestProcess(() =>
      fork(new URL("./load-service.mjs", import.meta.url), [dir, stubUrl], {
        env: { NODE_ENV: "production", SystemRoot: process.env.SystemRoot },
        execArgv: [],
        stdio: ["ignore", "pipe", "inherit", "ipc"],
      }),
    );
    const { child, url } = service;
    const api = (path, options = {}) =>
      fetch(url + "/api/" + path, {
        ...options,
        signal: timeout(),
        redirect: "error",
      });
    const { flow } = await (await api("flow")).json();
    assert.equal(flow.steps.length, 4);
    const nodes = flow.steps.map((s) => s.id);
    const body = JSON.stringify({
      ...flow,
      steps: flow.steps.map((s) => ({ ...s, split: false })),
    });
    const ids = new Set();
    const samples = { saved: [], busy: [], health: [] };
    let errors = 0,
      badBatches = 0,
      maxSaved = 0;
    async function submit() {
      const start = performance.now();
      const res = await api("runs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
      });
      const text = await res.text();
      const ms = performance.now() - start;
      return { ...classifyRun(res.status, res.headers, text, nodes), ms };
    }
    async function probe() {
      const start = performance.now();
      const res = await api("health");
      const data = await res.json();
      assert.ok(
        res.ok &&
          data.status === "ok" &&
          data.database === "ok" &&
          data.mode === "model",
      );
      return performance.now() - start;
    }
    for (let i = -warmup; i < rounds; i++) {
      const before = calls;
      const [results, health] = await Promise.all([
        Promise.allSettled(Array.from({ length: level }, submit)),
        probe(),
      ]);
      let saved = 0;
      for (const result of results) {
        if (result.status === "rejected") {
          if (!errors)
            console.error("Failed Run response:", result.reason.name);
          errors++;
          continue;
        }
        const item = result.value;
        if (item.kind === "saved") {
          assert.ok(!ids.has(item.id), "Duplicate run ID");
          ids.add(item.id);
          saved++;
        }
        if (i >= 0) samples[item.kind].push(item.ms);
      }
      if (saved !== 1 || calls - before !== nodes.length) badBatches++;
      if (i >= 0) {
        maxSaved = Math.max(maxSaved, saved);
        samples.health.push(health);
      }
    }
    const peak = once(child, "message", { signal: timeout() });
    child.send("memory");
    const [peakKiB] = await peak;
    assert.ok(peakKiB > 0);
    // The server counts warmup too. Neither health probes nor scrapes are business requests.
    const response = await api("metrics");
    assert.equal(response.status, 200);
    const metrics = await response.json();
    const total = rounds + warmup;
    const rejected = total * (level - 1);
    assert.equal(metrics.runs.started, total);
    assert.equal(metrics.runs.saved, total);
    assert.equal(metrics.runs.active, 0);
    assert.equal(metrics.runs.failed, 0);
    assert.equal(metrics.runs.busyRejected, rejected);
    assert.equal(
      metrics.runs.savedLatency.samples,
      Math.min(total, metrics.windowSize),
    );
    assert.ok(metrics.runs.savedLatency.p95Ms > 0);
    assert.equal(metrics.model.requests, calls);
    assert.equal(metrics.model.measuredResponses, 0);
    assert.equal(metrics.model.estimatedUsd, null);
    assert.equal(metrics.http.completed, total * level + 1); // includes GET /flow
    assert.equal(metrics.http.streams, total);
    assert.equal(metrics.http.clientErrors, rejected);
    assert.equal(metrics.http.disconnected, 0);
    assert.equal(metrics.http.serverErrors, 0);
    assert.equal(
      metrics.http.nonStreamLatency.samples,
      Math.min(rejected + 1, metrics.windowSize),
    );
    assert.ok(metrics.process.peakRssBytes >= peakKiB * 1024);
    const summary = Object.entries(samples).map(([name, times]) => {
      totals[name].push(...times);
      return [name, { count: times.length, p95Ms: p95(times) }];
    });
    const row = {
      level,
      maxSaved,
      metricsVerified: true,
      serverSavedP95Ms: metrics.runs.savedLatency.p95Ms,
      ...Object.fromEntries(summary),
      peakMiB: +(peakKiB / 1024).toFixed(2),
      errors,
      badBatches,
    };
    console.log(JSON.stringify(row));
    assert.equal(
      errors + badBatches,
      0,
      "Invalid response, admission or stub count (including warmup)",
    );
    assert.equal((await (await api("runs/active")).json()).run, null);
    let cursor;
    do {
      const page = await api(
        "runs" + (cursor ? "?before=" + encodeURIComponent(cursor) : ""),
      );
      assert.equal(page.status, 200);
      for (const run of await page.json()) {
        assert.equal(run.events.at(-1)?.type, "finish");
        assert.ok(ids.delete(run.id), "Unexpected history entry");
      }
      cursor = page.headers.get("x-next-cursor");
    } while (cursor);
    assert.equal(ids.size, 0, "Missing history entries");
    return row;
  } finally {
    if (service) await stopTestProcess(service.child);
    await stopHttpServer(stub);
  }
}

console.log(
  JSON.stringify({
    date: new Date(),
    node: process.version,
    platform: platform(),
    arch: arch(),
    levels,
    rounds,
    warmup,
    delayMs,
  }),
);
const rows = [];
for (const level of levels) {
  const dir = await mkdtemp(join(tmpdir(), "devflow-load-"));
  try {
    rows.push(await load(level, dir));
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}
console.log(
  JSON.stringify({
    verified: true,
    maxSavedPerBatch: Math.max(...rows.map((r) => r.maxSaved)),
    peakMiB: Math.max(...rows.map((r) => r.peakMiB)),
    ...Object.fromEntries(
      Object.entries(totals).map(([k, a]) => [
        k,
        { count: a.length, p95Ms: p95(a) },
      ]),
    ),
  }),
);
