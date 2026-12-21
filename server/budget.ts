import type { CostBudget } from "../shared/execution.ts";
import type { Step } from "../shared/flow.ts";
import type { ModelMetrics } from "../shared/metrics.ts";
import { ExecutionFailure } from "./failures.ts";

// The configured output limit remains a hard ceiling, including reasoning.
export function initialTokens(
  cap: number,
  step: Step,
  chars: number,
  plan: boolean,
) {
  // A short brief can still require a large schema. Avoid cutting off the
  // contract or acceptance pass before reasoning has left room for JSON.
  const base = plan
    ? 6144
    : step.format === "files"
      ? 32768
      : step.format === "contract" ||
          ["condition", "review"].includes(step.role)
        ? 20480
        : ["api", "web", "docs"].includes(step.role)
          ? 14336
          : step.role === "test"
            ? 11264
            : 7168;
  // Allow longer contexts more reasoning space. Small user limits take precedence.
  return Math.min(cap, base + Math.ceil(chars / 4096) * (plan ? 512 : 1024));
}

// One ledger per run, shared by parallel agents, repairs and transport retries.
// Prices are CNY per million tokens. A reservation stays charged until we
// have valid provider usage. Persist it before dispatch, including on retries.
export function workflowBudget(
  rates: CostBudget,
  prior = 0,
  persist = () => {},
) {
  let spent = prior;
  let stopped = false;
  return (id: string, metric: ModelMetrics, body: unknown, limit: number) => {
    if (typeof body !== "string")
      throw new ExecutionFailure("budget_exceeded", id);
    const input = Buffer.byteLength(body, "utf8") + 256;
    const held = (input * rates.input + limit * rates.output) / 1e6;
    if (stopped || spent + held > rates.limit) {
      stopped = true;
      throw new ExecutionFailure("budget_exceeded", id);
    }
    spent += held;
    const before = metric.budgetCny ?? 0;
    const pending = metric.reservedCny ?? 0;
    metric.budgetCny = before + held;
    metric.reservedCny = pending + held;
    metric.requests++;
    try {
      persist();
    } catch {
      spent -= held;
      metric.requests--;
      metric.budgetCny = before;
      metric.reservedCny = pending;
      throw new ExecutionFailure("checkpoint_failed", id);
    }
    return () => {
      const usage = metric.usage;
      if (!usage) return;
      const hit = metric.cachedInputTokens ?? 0;
      const actual =
        ((usage.input - hit) * rates.input +
          hit * rates.cached +
          usage.output * rates.output) /
        1e6;
      spent += actual - held;
      metric.budgetCny = before + actual;
      metric.reservedCny = pending || undefined;
    };
  };
}
export type Reserve = ReturnType<typeof workflowBudget>;
