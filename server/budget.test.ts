import { test } from "node:test";
import assert from "node:assert/strict";
import { costBudgetSchema, flashPeak } from "../shared/execution.ts";
import { example } from "../shared/flow.ts";
import type { ModelMetrics } from "../shared/metrics.ts";
import { initialTokens, workflowBudget } from "./budget.ts";

test("planning, long dependency bodies, contracts and custom ceilings get independent allowances", () => {
  const step = { ...example.steps[0], role: "web" as const };
  const short = initialTokens(20480, step, 200, false);
  assert.ok(initialTokens(20480, step, 200, true) < short);
  assert.ok(initialTokens(20480, step, 30000, false) > short);
  assert.equal(
    initialTokens(
      20480,
      { ...example.steps[0], format: "contract" },
      100,
      false,
    ),
    20480,
  );
  assert.equal(initialTokens(100, step, 30000, false), 100);
});

test("invalid rates cannot silently bypass the budget", () => {
  for (const bad of [
    { input: 0 },
    { output: -2 },
    { cached: 3 },
    { limit: 0 },
    { limit: Infinity },
  ]) {
    assert.equal(
      costBudgetSchema.safeParse({ ...flashPeak, limit: 1, ...bad }).success,
      false,
    );
  }
});

test("a checkpoint failure rolls back the charge and cached tokens settle at the configured rate", () => {
  let fail = true;
  const reserve = workflowBudget({ ...flashPeak, limit: 0.1 }, 0, () => {
    if (fail) throw Error();
  });
  const m: ModelMetrics = { requests: 0 };
  assert.throws(() => reserve("n1", m, "{}", 10000), {
    code: "checkpoint_failed",
  });
  assert.equal(m.requests, 0);
  fail = false;
  const settle = reserve("n1", m, "{}", 10000);
  assert.equal(m.requests, 1);
  assert.ok(m.reservedCny! > 0.08);
  m.usage = { input: 100, output: 150 };
  m.cachedInputTokens = 60;
  settle();
  assert.equal(m.budgetCny, (40 * 2 + 60 * 0.04 + 150 * 8) / 1e6);
  assert.equal(m.reservedCny, undefined);
});
