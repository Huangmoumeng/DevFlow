import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { grade, rubric, summarize } from "../benchmark/scoring.ts";
import { benchmark, fixtureFiles } from "../benchmark/runner.ts";
import { suite } from "../benchmark/suite.ts";
import { verifyProject } from "./verification.ts";
import { contractTypes } from "../shared/contract.ts";
import { scaffold } from "../shared/project-files.ts";

const results = Object.fromEntries(rubric.B01.map((k) => [k, "pass"]));
const full = grade("B01", { ms: 5, results });
test("rubric rejects missing / extra checks and untrusted diagnostics, and gives partial credit", () => {
  assert.equal(full.score, 100);
  const bad = grade("B01", { ms: 5, results: { ...results, totals: "value" } });
  assert.equal(bad.accepted, false);
  assert.equal(bad.score, 85.71);
  for (const value of [
    {},
    { ...results, bonus: "pass" },
    { ...results, create: "some raw response" },
  ]) {
    assert.throws(() => grade("B01", { ms: 5, results: value }));
  }
  assert.throws(() => grade("B02", { ms: 1, results }));
  assert.deepEqual(
    Object.keys(rubric),
    suite("all").map((c) => c.id),
  );
});
test("only terminal trials count for quality and nearest-rank P95, costs include outstanding attempts", () => {
  const base = {
    caseId: "B01",
    status: "completed" as const,
    artifact: { execution: "passed" },
    durationMs: 10,
    business: full,
    estimatedCny: 0.02,
    heldCny: 0,
    inputTokens: 2,
    outputTokens: 3,
  };
  const rows = Array.from({ length: 18 }, (_, i) => ({
    ...base,
    durationMs: i + 1,
  }));
  const summary = summarize(
    [
      ...rows,
      {
        ...base,
        caseId: "B02",
        status: "failed",
        artifact: undefined,
        business: undefined,
        durationMs: 900,
      },
      {
        ...base,
        caseId: "B02",
        business: { ...full, score: 0, accepted: false },
        durationMs: 30,
      },
      { ...base, status: "paused", heldCny: 1, durationMs: 1000 },
      { ...base, status: "pending" },
      { ...base, status: "budget_exceeded" },
    ],
    true,
  );
  assert.equal(summary.finished, 20);
  assert.equal(summary.runnableRate, 0.95);
  assert.equal(summary.passRate, 0.9);
  assert.equal(summary.meanScore, 90);
  assert.equal(summary.p95Ms, 30);
  assert.equal(summary.heldCny, 1);
  assert.equal(summary.byCase.B02.passRate, 0);
  assert.equal(summary.byCase.B02.runnableRate, 0.5);
  assert.equal(summarize(rows, false).passRate, null);
  assert.equal(summarize(rows, false).runnableRate, null);
  assert.equal(summarize([], true).p95Ms, null);
  assert.equal(summarize([{ ...base, status: "paused" }], true).passRate, null);
});
const isolated = { skip: process.env.DEVFLOW_TEST_VERIFY !== "1" };
test(
  "five verified stub projects run 35 business groups in Bubblewrap; resume keeps grades",
  isolated,
  async (t) => {
    const dataDir = mkdtempSync(join(tmpdir(), "devflow-verified-"));
    t.after(() => rmSync(dataDir, { recursive: true, force: true }));
    const opts = { mode: "stub" as const, dataDir };
    const part = await benchmark({
      ...opts,
      verify: true,
      selection: "all",
      stopAfter: 1,
    });
    assert.equal(part.finished, 1);
    assert.equal(part.accepted, 1);
    const done = await benchmark({ ...opts, resume: part.experimentId });
    assert.equal(done.completed, 5);
    assert.equal(done.runnable, 5);
    assert.equal(done.accepted, 5);
    assert.equal(done.passedGroups, 35);
    assert.equal(done.gradedGroups, 35);
    assert.equal(done.actualCny, 0);
    assert.equal(done.requests, 20);
    assert.equal(done.passRate, 1);
    assert.equal(done.meanScore, 100);
    assert.ok(done.p95Ms! > 0);
    const file = (name: string) =>
      readFileSync(
        join(dataDir, "benchmarks", done.experimentId, name),
        "utf8",
      );
    const rows = file("results.jsonl")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.ok(
      rows.every(
        (r) =>
          r.business.passed === 7 &&
          r.business.results.restart === "pass" &&
          r.attempts === 1,
      ),
    );
    assert.doesNotMatch(file("results.jsonl"), /DemoFixture|HttpOnly|sid=/);
    assert.match(file("report.md"), /P95/);
    assert.match(file("report.md"), /模拟/);
  },
);

const defects: Record<string, [string, string, string]> = {
  B01: ["balance: income - expense", "balance: income + expense", "totals"],
  B02: [
    "stockAfter >= 0",
    "stockAfter >= 0 || product.stock > 0",
    "atomic_stock",
  ],
  B03: [
    "task.assigneeId === uid",
    'task.assigneeId === uid || task.state === "doing"',
    "reassign",
  ],
  B04: ["start < x.end", "start <= x.end", "adjacent"],
  B05: ["check(t, 404)", "check(t, 403)", "isolation"],
};
test(
  "startup stays green while each defective API loses business credit",
  isolated,
  async (t) => {
    for (const { id, contract } of suite("all"))
      await t.test(id, async () => {
        const [from, to, expected] = defects[id];
        const files: Record<string, string> = {
          ...scaffold(),
          "frontend/src/App.tsx":
            "export default function App(){return <main>fixture</main>}",
          "shared/contract.json": JSON.stringify(contract),
          "shared/contracts.ts": contractTypes(contract),
        };
        for (const f of fixtureFiles(id)) files[f.path] = f.content;
        const entry = "backend/src/index.ts";
        assert.ok(files[entry].includes(from));
        files[entry] = files[entry].replace(from, to);
        const result = await verifyProject(
          files,
          new AbortController().signal,
          id,
        );
        assert.equal(result.checks.length, 6);
        assert.ok(result.checks.every((c) => !c.error));
        const score = grade(id, result.business);
        assert.equal(score.accepted, false);
        assert.notEqual(score.results[expected], "pass");
        assert.ok(score.score < 100 && score.score > 0);
        const summary = summarize(
          [
            {
              caseId: id,
              status: "completed",
              durationMs: result.ms,
              business: score,
              artifact: { execution: "passed" },
              estimatedCny: 0,
              heldCny: 0,
              inputTokens: 0,
              outputTokens: 0,
            },
          ],
          true,
        );
        assert.equal(summary.runnableRate, 1);
        assert.equal(summary.passRate, 0);
        assert.ok(
          Object.keys(summary.failures).some((key) =>
            key.startsWith(id + "." + expected + " "),
          ),
        );
      });
  },
);
