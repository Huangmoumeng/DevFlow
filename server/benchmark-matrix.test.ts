import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { budgetMatrix } from "../benchmark/matrix.ts";

test("budget matrix isolates tiers and writes a reproducible report", async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), "devflow-matrix-"));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const result = await budgetMatrix({
    mode: "stub",
    dataDir,
    selection: "B01",
    repeat: 1,
    budgets: [0.00001, 1],
  });
  assert.equal(result.results.length, 2);
  assert.equal(result.results[0].budgetExceeded, 1);
  assert.equal(result.results[0].completed, 0);
  assert.equal(result.results[1].completed, 1);
  assert.equal(result.results[1].actualCny, 0);
  const report = readFileSync(join(result.folder, "report.md"), "utf8");
  assert.match(report, /预算档位矩阵/);
  assert.match(report, /0\.00001/);
  assert.match(report, /质量曲线不能代表模型效果/);
  const csv = readFileSync(join(result.folder, "report.csv"), "utf8");
  assert.match(csv, /^budgetCny,experimentId,mode,planned,/);
  assert.match(csv, /0\.00001,[0-9a-f-]+,stub,1,0,/);
  assert.match(
    readFileSync(join(result.folder, "matrix.json"), "utf8"),
    /"holdout": false/,
  );
});

test("holdout mode is explicit and recorded", async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), "devflow-holdout-"));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const result = await budgetMatrix({
    mode: "stub",
    dataDir,
    selection: "B05",
    holdout: true,
    budgets: [1],
  });
  assert.equal(result.holdout, true);
  assert.deepEqual(result.results[0].planned, 1);
  assert.equal(result.results[0].simulated, true);
});

test("matrix rejects invalid or repeated budget tiers", async () => {
  await assert.rejects(
    budgetMatrix({ mode: "stub", budgets: [], selection: "B01" }),
    /预算档位必须是正数/,
  );
  await assert.rejects(
    budgetMatrix({ mode: "stub", budgets: [1, 1], selection: "B01" }),
    /预算档位不能重复/,
  );
});
