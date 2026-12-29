import { test } from "node:test";
import assert from "node:assert/strict";
import { execute, type Agent } from "./engine.ts";
import { feedbackFlow } from "../shared/templates.ts";
import {
  flowSchema,
  validFlowSchema,
  validateGraph,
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
test("long workflows and dense dependency graphs have no fixed node or edge cap", async () => {
  const steps = Array.from({ length: 40 }, (_, i) => ({
    ...feedbackFlow.steps[1],
    id: "n" + i,
  }));
  const links = steps
    .slice(1)
    .flatMap((step, i) =>
      steps
        .slice(Math.max(0, i - 1), i + 1)
        .map((parent) => ({ source: parent.id, target: step.id })),
    );
  assert.ok(links.length > 66);
  const flow = validFlowSchema.parse({ task: "deep", steps, links });
  const log = await simulate(flow, async (step) => step.id);
  assert.equal(log.filter((e) => e.type === "done").length, 40);
  assert.equal(log.at(-1)?.type, "finish");
  assert.throws(
    () =>
      validateGraph({
        ...flow,
        links: [...links, { source: "n39", target: "n0" }],
      }),
    /循环/,
  );
});
test("a single review can send more than twelve inputs back for revision", async () => {
  const { steps, links } = template(1);
  const inputs = Array.from({ length: 15 }, (_, i) => ({
    ...steps[1],
    id: "ninput-" + i,
  }));
  const flow = validFlowSchema.parse({
    task: "wide",
    steps: [...inputs, ...steps.slice(3)],
    links: [
      ...inputs.map((s) => ({ source: s.id, target: "n4" })),
      ...links.filter((e) => e.branch),
    ],
  });
  const log = await simulate(flow, async (s, _t, _i, _sig, _m, ctx) =>
    s.role !== "condition"
      ? s.id
      : ctx?.round === 1
        ? decision(
            false,
            inputs.map((s) => s.id),
          )
        : decision(true),
  );
  assert.equal(
    log.filter((e) => e.type === "done" && e.round === 2).length,
    16,
  );
  assert.equal(log.at(-1)?.type, "finish");
});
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
        if (s.role === "condition")
          return JSON.stringify({
            passed: false,
            feedback: "align fields " + (ctx?.round ?? 1),
          });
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
test("repairing a condition never routes until strict validation and does not repeat its parents", async () => {
  const events: RunEvent[] = [];
  const seen: string[] = [];
  await execute(
    { ...template(1), execution: { allowTextFallback: true } },
    async (step, _task, _inputs, _signal, _m, c) => {
      seen.push(step.id);
      if (step.format) return artifact;
      if (step.role !== "condition") return "ok";
      const n = seen.filter((i) => i === step.id).length;
      if (n === 1) return decision(false, ["n1"]);
      if (n === 2) {
        assert.match(c!.repair!.issue, /targets\[0\]/);
        return "请不要通过 " + decision(true);
      }
      assert.match(c!.repair!.issue, /JSON/);
      return decision(true);
    },
    (e) => events.push(e),
    new AbortController().signal,
    undefined,
    [],
    () => true,
  );
  assert.deepEqual(seen.sort(), ["n1", "n2", "n3", "n4", "n4", "n4", "n5"]);
  assert.deepEqual(
    events.filter((e) => e.id === "n4").map((e) => e.type),
    ["start", "repair", "repair", "done"],
  );
  assert.equal(events.filter((e) => e.branch === "pass").length, 1);
  assert.equal(
    events.filter((e) => e.type === "repair").every((e) => e.round === 1),
    true,
  );
});

test("single fenced artifacts can be extracted while multiple objects and arrays cannot be salvaged", async () => {
  const job = { task: "contract", steps: [feedbackFlow.steps[0]], links: [] };
  const log = await simulate(
    job,
    async () => "\x60\x60\x60json\n" + artifact + "\n\x60\x60\x60",
  );
  assert.equal(log[1].extracted, true);
  assert.deepEqual(log[1].artifact, JSON.parse(artifact));
  for (const bad of [
    artifact + "\n" + artifact,
    "解释 [" + artifact + "]",
    JSON.stringify({ summary: "ok", items: [" "] }),
  ]) {
    await assert.rejects(
      simulate(job, async () => bad),
      (err) =>
        err instanceof Error && /JSON|items\[0\].*不能为空/.test(err.message),
    );
  }
});

test("cancelling at a repair event prevents a second model request", async () => {
  const controller = new AbortController();
  let calls = 0;
  await assert.rejects(
    execute(
      template(0),
      async () => {
        calls++;
        return "invalid";
      },
      (e) => {
        if (e.type === "repair") controller.abort();
      },
      controller.signal,
      undefined,
      [],
      () => true,
    ),
  );
  assert.equal(calls, 1);
});

test("repeated repair diagnostics stop before the configured revision limit", async () => {
  const calls: string[] = [];
  await assert.rejects(
    simulate(
      template(3),
      async (step, _task, _upstream, _signal, _metrics, context) => {
        calls.push(step.id + ":" + (context?.round ?? 1));
        if (step.format) return artifact;
        if (step.role === "condition") return decision(false, ["n2"]);
        return step.id;
      },
    ),
    { code: "repair_loop", nodeId: "n4" },
  );
  assert.deepEqual(
    calls.filter((call) => call.startsWith("n4:")),
    ["n4:1", "n4:2"],
  );
  assert.equal(
    calls.some((call) => call.startsWith("n5:")),
    false,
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
