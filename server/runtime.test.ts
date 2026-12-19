import { test } from "node:test";
import assert from "node:assert/strict";
import { execute, type Agent } from "./engine.ts";
import { feedbackFlow } from "../shared/templates.ts";
import {
  flowSchema,
  validFlowSchema,
  type Flow,
  type RunEvent,
} from "../shared/flow.ts";

const artifact = JSON.stringify({ summary: "schema", items: ["content"] });
const decision = (passed: boolean, targets?: string[]) =>
  JSON.stringify({ passed, feedback: passed ? "ok" : "align fields", targets });
function template(limit: number) {
  const flow = structuredClone(feedbackFlow);
  flow.steps[3].maxRevisions = limit;
  return flow;
}
async function simulate(flow: Flow, agent: Agent) {
  const log: RunEvent[] = [];
  await execute(flow, agent, (e) => log.push(e), AbortSignal.timeout(5000));
  return log;
}
test("a failing gate is bounded, skips the opposite arm, and joins only the selected path", async () => {
  for (const limit of [0, 1, 3]) {
    const flow = template(limit);
    flow.steps.push(
      { ...flow.steps[4], id: "n7" },
      { ...flow.steps[4], id: "n8" },
      { ...flow.steps[1], id: "n9" },
    );
    flow.links.push(
      { source: "n5", target: "n7" },
      { source: "n7", target: "n8" },
      { source: "n6", target: "n8" },
    );
    const calls: string[] = [];
    let joined: unknown;
    let visible: string[] = [];
    const events = await simulate(
      flow,
      async (s, _task, inputs, _signal, _metrics, ctx) => {
        calls.push(s.id);
        if (s.id === "n8") {
          joined = inputs;
          visible = Object.keys(ctx!.ancestors!).sort();
        }
        if (s.role === "condition") return decision(false);
        return s.format ? artifact : s.id;
      },
    );
    assert.deepEqual(joined, { n6: "n6" });
    assert.deepEqual(visible, ["n1", "n2", "n3", "n4", "n6"]);
    assert.equal(calls.filter((id) => id === "n4").length, limit + 1);
    for (const id of ["n2", "n3"])
      assert.equal(calls.filter((k) => k === id).length, limit + 1);
    assert.deepEqual(
      events.filter((e) => e.type === "skip").map((e) => e.id),
      ["n5", "n7"],
    );
    assert.deepEqual(
      events.filter((e) => e.branch).map((e) => e.branch),
      ["fail"],
    );
    assert.equal(events.at(-1)?.type, "finish");
  }
});
test("only requested drafts change across rounds and latest context reaches delivery", async () => {
  const calls: string[] = [];
  const contexts: unknown[] = [];
  const log = await simulate(
    template(3),
    async (s, _task, _inputs, _signal, _metrics, c) => {
      calls.push(s.id + ":" + c!.round);
      if (s.role === "condition")
        return c!.round === 3
          ? decision(true)
          : decision(false, [c!.round === 1 ? "n2" : "n3"]);
      if (s.id === "n5") contexts.push(c?.ancestors);
      return s.format ? artifact : s.id + "-v" + c!.round;
    },
  );
  assert.deepEqual(calls.sort(), [
    "n1:1",
    "n2:1",
    "n2:2",
    "n3:1",
    "n3:3",
    "n4:1",
    "n4:2",
    "n4:3",
    "n5:1",
  ]);
  assert.match(JSON.stringify(contexts), /n2-v2/);
  assert.match(JSON.stringify(contexts), /n3-v3/);
  assert.doesNotMatch(JSON.stringify(contexts), /n[23]-v1/);
  assert.equal(log.find((e) => e.branch)?.round, 3);
});
test("invalid artifacts, decisions and unauthorized revision targets stop before routing", async () => {
  for (const bad of [
    "not JSON",
    decision(false, ["n1"]),
    decision(false, ["n2", "n2"]),
    decision(true, ["n3"]),
    '{"passed":false,"feedback":""}',
    '{"passed":"true","feedback":"ok"}',
  ]) {
    const calls: string[] = [];
    await assert.rejects(
      simulate(template(2), async (s) => {
        calls.push(s.id);
        return s.format ? artifact : s.role === "condition" ? bad : s.id;
      }),
      { code: "invalid_output", nodeId: "n4" },
    );
    assert.deepEqual(calls.sort(), ["n1", "n2", "n3", "n4"]);
  }
  await assert.rejects(
    simulate(template(1), async () =>
      JSON.stringify({ summary: "empty", items: [] }),
    ),
    { code: "invalid_output", nodeId: "n1" },
  );
});
test("invalid exits, unmanaged revisions and fan-out on a revised input are rejected", () => {
  for (const limit of [-1, 0.5, 4])
    assert.equal(flowSchema.safeParse(template(limit)).success, false);
  const flow = template(1);
  const invalid = (g: Flow) =>
    assert.equal(validFlowSchema.safeParse(g).success, false);
  invalid({ ...flow, links: flow.links.slice(0, -1) });
  invalid({ ...flow, links: [...flow.links, { source: "n2", target: "n5" }] });
  invalid({
    ...flow,
    links: [...flow.links, { source: "n1", target: "n5", branch: "pass" }],
  });
  flow.steps[1].maxRevisions = 1;
  invalid(flow);
});
test("cancellation from feedback stops the next review and both exits", async () => {
  const controller = new AbortController();
  const calls: string[] = [];
  await assert.rejects(
    execute(
      template(3),
      async (s, _t, _i, _sig, _m, ctx) => {
        calls.push(s.id);
        if (ctx?.feedback) controller.abort();
        return s.format
          ? artifact
          : s.role === "condition"
            ? decision(false, ["n2"])
            : s.id;
      },
      () => {},
      controller.signal,
    ),
  );
  assert.deepEqual(calls.slice(-2), ["n4", "n2"]);
});
