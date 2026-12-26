import assert from "node:assert/strict";
import test from "node:test";
import { classifyRun, p95 } from "../scripts/load-metrics.ts";

test("P3.4 P95 uses nearest rank without inventing latency for empty buckets", () => {
  assert.equal(p95([]), null);
  assert.equal(p95([3.14159]), 3.14);
  assert.equal(p95(Array.from({ length: 20 }, (_, i) => 20 - i)), 19);
  assert.equal(p95(Array.from({ length: 30 }, (_, i) => i + 1)), 29);
});

test("P3.4 distinguishes a busy slot from a different conflict and incomplete runs", () => {
  const headers = new Headers({
    "x-run-id": "r1",
    "content-type": "text/event-stream; charset=utf-8",
  });
  const frames = ["start", "done", "finish", "saved"].map((type, i) => ({
    type,
    seq: i + 1,
    attempt: 1,
    runId: "r1",
    id: "n1",
  }));
  const parse = (events: typeof frames) =>
    classifyRun(
      200,
      headers,
      events.map((e) => "data: " + JSON.stringify(e) + "\n\n").join(""),
      ["n1"],
    );
  assert.deepEqual(parse(frames), { kind: "saved", id: "r1" });
  assert.deepEqual(
    classifyRun(409, headers, '{"error":"已有工作流在运行"}', ["n1"]),
    { kind: "busy" },
  );
  assert.throws(() =>
    classifyRun(409, headers, '{"error":"模型已删除"}', ["n1"]),
  );
  assert.throws(() => parse(frames.slice(0, -1)));
  for (const patch of [
    { seq: 6 },
    { runId: "r2" },
    { type: "failed" },
    { attempt: 2 },
  ])
    assert.throws(() =>
      parse([...frames.slice(0, -1), { ...frames[3], ...patch }]),
    );
  assert.throws(() =>
    parse(frames.map((e) => (e.type === "done" ? { ...e, id: "n2" } : e))),
  );
});
