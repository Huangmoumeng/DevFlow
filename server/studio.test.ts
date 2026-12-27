import assert from "node:assert/strict";
import test from "node:test";
import { example, type Run } from "../shared/flow.ts";
import { summarizeMetrics } from "../shared/metrics.ts";
import { initialRun, isBusy, runReducer } from "../web/studio/run-state.ts";
import { prepareRun } from "../web/studio/run-request.ts";
import { signature } from "../web/studio/use-workflow-editor.ts";

const subscription = { runId: crypto.randomUUID(), attempt: 1 };
const begin = {
  type: "begin",
  snapshot: example,
  reused: [],
  resume: false,
} as const;
const started = runReducer(initialRun, { ...begin, reused: [] });
const streaming = runReducer(started, {
  type: "connection",
  subscription,
  retrying: false,
});
const metrics = summarizeMetrics([], 42);
const saved = { type: "saved", runId: subscription.runId, metrics } as const;

test("P4.2 finish alone cannot unlock the editor or publish an export", () => {
  const finish = runReducer(streaming, {
    type: "event",
    event: { type: "finish" },
  });
  assert.ok(isBusy(finish));
  assert.equal(finish.savedRunId, undefined);
  assert.equal(runReducer(finish, saved), finish);
  const terminal = runReducer(finish, { type: "terminal" });
  assert.ok(isBusy(terminal));
  assert.equal(terminal.subscription, null);
  const confirmed = runReducer(terminal, saved);
  assert.equal(isBusy(confirmed), false);
  assert.equal(confirmed.savedRunId, subscription.runId);
  assert.equal(confirmed.lastMetrics, metrics);
  assert.deepEqual(streaming.events, []);
});

test("P4.2 save failure clears stale results, persisted execution failure keeps its own usage", () => {
  const previous = runReducer(
    runReducer(streaming, { type: "terminal" }),
    saved,
  );
  const next = runReducer(previous, { ...begin, reused: [] });
  assert.equal(next.savedRunId, undefined);
  assert.equal(next.lastMetrics, undefined);
  const terminal = runReducer(next, { type: "terminal" });
  const failure = runReducer(terminal, { type: "failed" });
  assert.equal(failure.lastMetrics, undefined);
  assert.equal(failure.savedRunId, undefined);
  assert.equal(isBusy(failure), false);
  const failedMetrics = summarizeMetrics([], 61);
  const failed = runReducer(terminal, {
    type: "failed",
    metrics: failedMetrics,
  });
  assert.equal(failed.lastMetrics, failedMetrics);
  assert.equal(failed.savedRunId, undefined);
});

test("P4.2 lost stream retains the subscription, late cancellation cannot affect the next attempt", () => {
  const cancelling = runReducer(streaming, { type: "cancel", subscription });
  const retry = runReducer(cancelling, {
    type: "connection",
    subscription,
    retrying: true,
  });
  assert.equal(retry.cancelling, true);
  assert.ok(isBusy(retry));
  const offline = runReducer(retry, { type: "failed" });
  assert.equal(offline.phase, "disconnected");
  assert.equal(offline.cancelling, false);
  assert.equal(isBusy(offline), false);
  assert.equal(
    runReducer(offline, { type: "reset" }).subscription,
    subscription,
  );
  const connecting = runReducer(offline, { type: "reconnect" });
  assert.ok(isBusy(connecting));
  const next = { ...subscription, attempt: 2 };
  const current = runReducer(connecting, {
    type: "connection",
    subscription: next,
    retrying: false,
  });
  const pending = runReducer(current, { type: "cancel", subscription: next });
  assert.equal(
    runReducer(pending, { type: "cancelFailed", subscription }),
    pending,
  );
  assert.equal(
    runReducer(pending, { type: "cancelFailed", subscription: next })
      .cancelling,
    false,
  );
});

test("P4.2 approval resume uses the saved flow and counts unique completed nodes", () => {
  const prior: Run = {
    id: subscription.runId,
    mode: "demo",
    created: 1,
    flow: { ...example, task: "历史需求" },
    events: [
      { type: "done", id: "n1", round: 1 },
      { type: "done", id: "n1", round: 2 },
      { type: "start", id: "n2" },
      { type: "pause", id: "n2" },
    ],
  };
  const paused = runReducer(runReducer(streaming, { type: "terminal" }), {
    ...saved,
    waiting: prior,
  });
  assert.equal(paused.waiting, prior);
  const observation = prepareRun(
    {
      mode: "demo",
      catalog: { models: [] },
      selection: { files: [], candidates: [], skipped: 0 },
    },
    { prior },
  );
  assert.ok(observation);
  const { snapshot, reused, resume } = observation;
  assert.deepEqual(reused, prior.events.slice(0, 2));
  const resumed = runReducer(paused, {
    type: "begin",
    snapshot,
    reused,
    resume,
  });
  assert.equal(resumed.snapshot, prior.flow);
  assert.equal(resumed.resumed, 1);
  assert.equal(resumed.waiting, undefined);
  assert.equal(resumed.lastMetrics, undefined);
  assert.equal(resumed.savedRunId, undefined);
});

test("P4.2 canvas comparison ignores key order but detects edits and coordinates", () => {
  const reordered = {
    steps: example.steps,
    links: example.links,
    task: example.task,
  };
  assert.equal(signature(reordered), signature(example));
  const edited = structuredClone(example);
  edited.steps[0].position.x++;
  assert.notEqual(signature(edited), signature(example));
  assert.notEqual(
    signature({ ...example, task: "新需求" }),
    signature(example),
  );
});
