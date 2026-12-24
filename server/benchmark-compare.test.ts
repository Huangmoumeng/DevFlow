import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { compare } from "../benchmark/compare.ts";
import { benchmark } from "../benchmark/runner.ts";

test("P2.5 rework comparison distinguishes full and targeted replay", async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), "devflow-compare-rework-"));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const result = await compare({
    mode: "stub",
    dataDir,
    axis: "rework",
    selection: "B01",
  });
  assert.deepEqual(
    result.rows.map((row) => row.rework),
    ["none", "full", "targeted"],
  );
  const none = result.rows[0];
  const full = result.rows[1];
  const targeted = result.rows[2];
  assert.deepEqual(none.rerunNodes, []);
  assert.deepEqual(full.rerunNodes, ["n2", "n3", "n4"]);
  assert.deepEqual(targeted.rerunNodes, ["n2", "n4"]);
  assert.ok(
    full.requests > targeted.requests && targeted.requests > none.requests,
  );
  const resumed = await benchmark({
    mode: "stub",
    dataDir,
    resume: targeted.experimentId,
  });
  assert.equal(resumed.completed, 1);
  assert.match(
    readFileSync(join(result.folder, "comparison.csv"), "utf8"),
    /^axis,id,label,/,
  );
  assert.match(
    readFileSync(join(result.folder, "comparison.md"), "utf8"),
    /stub/,
  );
});

test("P2.5 budget and thinking axes keep independent stub variants", async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), "devflow-compare-axes-"));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const budgets = await compare({
    mode: "stub",
    dataDir,
    axis: "budget",
    budgets: [0.00001, 1],
    selection: "B01",
  });
  assert.equal(budgets.rows[0].budgetExceeded, 1);
  assert.equal(budgets.rows[1].completed, 1);
  const thinking = await compare({
    mode: "stub",
    dataDir,
    axis: "thinking",
    selection: "B01",
  });
  assert.deepEqual(
    thinking.rows.map((row) => row.effort),
    ["low", "high", "max"],
  );
  assert.ok(thinking.rows.every((row) => row.completed === 1));
});

test("thinking comparison can select low and high with an explicit per-trial budget", async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), "devflow-compare-thinking-"));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const result = await compare({
    mode: "stub",
    dataDir,
    axis: "thinking",
    efforts: ["low", "high"],
    budget: 30,
    selection: "B02,B05",
  });
  assert.deepEqual(
    result.rows.map((row) => [row.effort, row.budget, row.planned]),
    [
      ["low", 30, 2],
      ["high", 30, 2],
    ],
  );
  assert.ok(result.rows.every((row) => row.completed === 2));
  assert.match(readFileSync(join(result.folder, "comparison.md"), "utf8"), /stub/);
});
