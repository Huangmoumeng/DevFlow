import type { Response } from "express";
import type { Run } from "../shared/flow.ts";
import { summarizeMetrics } from "../shared/metrics.ts";
import type { ExecutionFailure } from "./failures.ts";

export type AttemptResult =
  | "saved"
  | "paused"
  | "rejected"
  | "persistence_failed"
  | ExecutionFailure["code"];

const windowSize = 256;
export function latencyWindow() {
  const values: number[] = [];
  let next = 0;
  return {
    add(ms: number) {
      values[next] = ms;
      next = (next + 1) % windowSize;
    },
    snapshot() {
      const sorted = values.toSorted((a, b) => a - b);
      const rank = (p: number) =>
        sorted.length
          ? Number(sorted[Math.ceil(p * sorted.length) - 1].toFixed(2))
          : null;
      return { samples: sorted.length, p50Ms: rank(0.5), p95Ms: rank(0.95) };
    },
  };
}

// One accumulator per configured account, never keyed by URLs, run IDs or model names.
export function ownerMetrics(logRuns: boolean) {
  const http = {
    active: 0,
    completed: 0,
    disconnected: 0,
    clientErrors: 0,
    serverErrors: 0,
    streams: 0,
  };
  const runs = {
    active: 0,
    started: 0,
    saved: 0,
    paused: 0,
    rejected: 0,
    cancelled: 0,
    failed: 0,
    busyRejected: 0,
  };
  const model = {
    requests: 0,
    retries: 0,
    measuredResponses: 0,
    inputTokens: 0,
    outputTokens: 0,
    pricedResponses: 0,
  };
  let estimatedUsd = 0;
  const failures = new Map<AttemptResult, number>();
  const apiLatency = latencyWindow();
  const savedLatency = latencyWindow();
  const attemptLatency = latencyWindow();
  return {
    observeHttp(res: Response) {
      const start = performance.now();
      http.active++;
      res.once("close", () => {
        http.active--;
        if (!res.writableFinished) {
          http.disconnected++;
          return;
        }
        http.completed++;
        if (res.statusCode >= 500) http.serverErrors++;
        else if (res.statusCode >= 400) http.clientErrors++;
        if (
          String(res.getHeader("content-type")).startsWith("text/event-stream")
        )
          http.streams++;
        else apiLatency.add(performance.now() - start);
      });
    },
    busy() {
      runs.busyRejected++;
    },
    begin(run: Run) {
      const start = performance.now();
      const priorNodes = run.metrics?.nodes.length ?? 0;
      runs.started++;
      runs.active++;
      return (result: AttemptResult) => {
        const elapsed = performance.now() - start;
        runs.active--;
        attemptLatency.add(elapsed);
        if (
          result === "saved" ||
          result === "paused" ||
          result === "rejected" ||
          result === "cancelled"
        ) {
          runs[result]++;
          if (result === "saved") savedLatency.add(elapsed);
        } else {
          runs.failed++;
          failures.set(result, (failures.get(result) ?? 0) + 1);
        }
        // Stored metrics include earlier attempts. Never re-charge a replayed prefix.
        const delta = summarizeMetrics(
          run.metrics?.nodes.slice(priorNodes) ?? [],
          elapsed,
        );
        model.requests += delta.requests;
        model.retries += delta.retries;
        model.measuredResponses += delta.measuredResponses;
        model.inputTokens += delta.inputTokens;
        model.outputTokens += delta.outputTokens;
        model.pricedResponses += delta.nodes.filter(
          (n) => n.estimatedUsd !== undefined,
        ).length;
        estimatedUsd += delta.estimatedUsd ?? 0;
        if (logRuns)
          console.info(
            JSON.stringify({
              level: "info",
              event: "run.attempt_finished",
              runId: run.id,
              attempt: run.checkpoint?.attempt ?? 1,
              result,
              durationMs: Math.round(elapsed),
              requests: delta.requests,
              retries: delta.retries,
              inputTokens: delta.inputTokens,
              outputTokens: delta.outputTokens,
            }),
          );
      };
    },
    snapshot() {
      return {
        windowSize,
        http: { ...http, nonStreamLatency: apiLatency.snapshot() },
        runs: {
          ...runs,
          failureCodes: Object.fromEntries(failures),
          attemptLatency: attemptLatency.snapshot(),
          savedLatency: savedLatency.snapshot(),
        },
        model: {
          ...model,
          estimatedUsd: model.pricedResponses ? estimatedUsd : null,
        },
      };
    },
  };
}
