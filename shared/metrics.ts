import { z } from "zod";
import { tokenLimitSchema } from "./tokens.ts";

const duration = z.number().nonnegative();
const count = z.number().int().nonnegative();
export const nodeMetricSchema = z.object({
  nodeId: z.string(),
  splitStage: z.enum(["plan", "part"]).optional(),
  partNumber: z.number().int().positive().optional(),
  repair: z.number().int().min(1).max(2).optional(),
  formatMode: z.enum(["schema", "prompt", "unsupported"]).optional(),
  formatIssue: z.string().max(300).optional(),
  extracted: z.boolean().optional(),
  textFallback: z.boolean().optional(),
  round: z.number().int().min(1).max(4).optional(),
  model: z.string().optional(),
  maxOutputTokens: tokenLimitSchema.optional(),
  reasoningTokens: count.optional(),
  cachedInputTokens: count.optional(),
  truncated: z.literal(true).optional(),
  thinkingDisabled: z.boolean().optional(),
  thinkingEffort: z.enum(["low", "high", "max"]).optional(),
  truncationRetry: z.literal(true).optional(),
  budgetCny: duration.optional(),
  reservedCny: duration.optional(),
  durationMs: duration,
  requests: count,
  usage: z.object({ input: count, output: count }).optional(),
  estimatedUsd: duration.optional(),
  jsonCompliant: z.boolean().optional(),
  citationsValid: z.boolean().optional(),
  outcome: z.enum(["done", "error"]),
});
type Attempt = z.infer<typeof nodeMetricSchema>;
// Transient between the adapter and summarizeMetrics. Persist flat per-attempt rows.
export type NodeMetric = Attempt & { priorTruncation?: Attempt };
export type ModelMetrics = Omit<
  NodeMetric,
  "nodeId" | "durationMs" | "outcome"
>;
export const runMetricsSchema = z.object({
  durationMs: duration,
  nodes: z.array(nodeMetricSchema),
  inputTokens: count,
  outputTokens: count,
  measuredResponses: count,
  requests: count,
  retries: count,
  budgetCny: duration.optional(),
  estimatedUsd: duration.optional(),
});
export type RunMetrics = z.infer<typeof runMetricsSchema>;

export function summarizeMetrics(
  nodes: NodeMetric[],
  durationMs: number,
): RunMetrics {
  nodes = nodes.flatMap(({ priorTruncation: first, ...last }) =>
    first
      ? [
          { ...first, round: last.round },
          {
            ...last,
            durationMs: Math.max(0, last.durationMs - first.durationMs),
          },
        ]
      : [last],
  );
  const charged = nodes.reduce((total, n) => total + (n.budgetCny ?? 0), 0);
  const priced = nodes.flatMap((node) =>
    node.estimatedUsd === undefined ? [] : [node.estimatedUsd],
  );
  return {
    nodes,
    durationMs,
    ...(charged ? { budgetCny: charged } : {}),
    inputTokens: nodes.reduce((sum, node) => sum + (node.usage?.input ?? 0), 0),
    outputTokens: nodes.reduce(
      (sum, node) => sum + (node.usage?.output ?? 0),
      0,
    ),
    measuredResponses: nodes.filter((node) => node.usage).length,
    requests: nodes.reduce((sum, node) => sum + node.requests, 0),
    retries: nodes.reduce(
      (sum, node) =>
        sum +
        Math.max(
          0,
          node.requests - (node.repair || node.truncationRetry ? 0 : 1),
        ),
      0,
    ),
    estimatedUsd: priced.length
      ? priced.reduce((sum, value) => sum + value, 0)
      : undefined,
  };
}
