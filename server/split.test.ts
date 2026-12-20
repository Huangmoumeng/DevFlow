import test from "node:test";
import assert from "node:assert/strict";
import {
  example,
  splitRole,
  validateGraph,
  type RunEvent,
  currentEvents,
  nodeStatus,
} from "../shared/flow.ts";
import { feedbackFlow } from "../shared/templates.ts";
import { execute, type Agent } from "./engine.ts";

const execution = { splitLimit: 3 };
const plan = (title: string) =>
  JSON.stringify({ tasks: [{ title, scope: "用户登录" }] });

test("split branches join on summaries, only targeted branches replan on feedback", async () => {
  const events: RunEvent[] = [];
  const requests: string[] = [];
  const agent: Agent = async (
    step,
    _task,
    upstream,
    _signal,
    _metrics,
    ctx,
  ) => {
    const split = ctx!.split;
    if (split) {
      requests.push([step.role, ctx!.round, split.phase].join(":"));
      if (ctx!.round === 2) {
        assert.match(ctx!.previous!, /web-1/);
        assert.equal(ctx!.feedback, "修订表单");
        if (split.phase === "plan") {
          assert.deepEqual(
            split.priorVersion?.map((e) => e.passages),
            [["摘要：web-1\nimplementation"]],
          );
        }
      }
      return split.phase === "plan"
        ? plan(step.role)
        : "摘要：" + step.role + "-" + ctx!.round + "\nimplementation";
    }
    if (step.id === "n1")
      return JSON.stringify({ summary: "contract", items: ["login"] });
    if (step.role === "condition") {
      assert.match(upstream.n2, new RegExp("web-" + ctx!.round));
      assert.match(upstream.n3, /api-1/);
      assert.doesNotMatch(JSON.stringify(ctx!.ancestors), /implementation/);
      assert.deepEqual(
        ctx!.evidence?.map((e) => [e.nodeId, e.round, e.complete]),
        [
          ["n2", ctx!.round, true],
          ["n3", 1, true],
        ],
      );
      assert.match(
        ctx!.evidence![0].passages[0],
        new RegExp("web-" + ctx!.round + "\\nimplementation"),
      );
      return JSON.stringify(
        ctx!.round === 1
          ? { passed: false, feedback: "修订表单", targets: ["n2"] }
          : { passed: true, feedback: "ok", targets: [] },
      );
    }
    assert.equal(ctx?.evidence, undefined);
    assert.doesNotMatch(JSON.stringify(ctx), /implementation/);
    return "report";
  };
  await execute(
    { ...feedbackFlow, execution },
    agent,
    (e) => events.push(e),
    new AbortController().signal,
    undefined,
    [],
    () => true,
  );
  assert.deepEqual(requests.sort(), [
    "api:1:part",
    "api:1:plan",
    "web:1:part",
    "web:1:plan",
    "web:2:part",
    "web:2:plan",
  ]);
  assert.equal(events.filter((e) => e.split).length, 6);
  assert.equal(events.at(-1)?.type, "finish");
});

test("cancellation after one subtask stops remaining calls; its checkpoint is reusable", async () => {
  const controller = new AbortController();
  const job = { execution, task: "登录", steps: [example.steps[1]], links: [] };
  const saved: RunEvent[] = [];
  const calls: string[] = [];
  const agent: Agent = async (
    _step,
    _task,
    _upstream,
    _signal,
    _metrics,
    ctx,
  ) => {
    const split = ctx!.split!;
    if (split.phase === "plan") {
      calls.push("plan");
      return JSON.stringify({
        tasks: [
          { title: "表单", scope: "字段" },
          { title: "错误", scope: "重试" },
        ],
      });
    }
    calls.push("part" + split.index);
    return "x".repeat(800);
  };
  await assert.rejects(
    execute(
      job,
      agent,
      (e) => {
        saved.push(e);
        if (e.split?.phase === "part") controller.abort();
      },
      controller.signal,
      undefined,
      [],
      () => true,
    ),
  );
  assert.deepEqual(calls, ["plan", "part0"]);
  saved.push({ type: "error", code: "cancelled", text: "cancelled" });
  assert.equal(nodeStatus(saved, "n2", false), "interrupted");
  const next: RunEvent[] = [];
  await execute(
    job,
    agent,
    (e) => next.push(e),
    new AbortController().signal,
    undefined,
    saved,
    () => true,
  );
  assert.deepEqual(calls, ["plan", "part0", "part1"]);
  const merged = currentEvents([...saved, ...next]);
  assert.equal(merged.filter((e) => e.split).length, 3);
  assert.equal(merged.at(-2)?.type, "done");
  assert.ok(merged.at(-2)!.text!.length < 1200);
  assert.equal(next.at(-1)?.type, "finish");
});

test("large mixed plans forward only direct dependencies, bound excerpts and keep unrelated scopes out", async () => {
  const tasks = Array.from({ length: 24 }, (_, i) => ({
    title: "步骤" + (i + 1),
    scope: "独立范围-" + (i + 1) + "-" + "例".repeat(900),
    dependsOn: i === 23 ? [3, 1] : i === 2 ? [2] : [],
  }));
  for (const handoffChars of [0, 320, 12000]) {
    let calls = 0;
    const step = { ...example.steps[0], role: "test" as const, split: true };
    const job = {
      task: "队列重试与死信",
      steps: [step],
      links: [],
      execution: { splitLimit: 24, handoffChars },
    };
    await execute(
      job,
      async (_s, _t, _u, _signal, _metrics, ctx) => {
        const split = ctx!.split!;
        if (split.phase === "plan") return JSON.stringify({ tasks });
        calls++;
        assert.equal(split.current.scope, tasks[split.index].scope);
        const deps = tasks[split.index].dependsOn;
        assert.deepEqual(
          split.completed.map((line) => Number(line.split(".")[0])),
          deps,
        );
        const sent = split.dependencies ?? [];
        assert.deepEqual(
          sent.map((e) => e.part),
          handoffChars ? deps : [],
        );
        assert.ok(
          sent.flatMap((e) => e.passages).join("").length <= handoffChars,
        );
        if (split.index === 23) {
          assert.doesNotMatch(JSON.stringify(split), /独立范围-2-|正文标记-2-/);
          if (handoffChars)
            assert.equal(sent[0].complete, handoffChars === 12000);
        }
        return "摘要：步骤完成\n正文标记-" + calls + "-" + "细节".repeat(1000);
      },
      () => {},
      new AbortController().signal,
      undefined,
      [],
      () => true,
    );
    assert.equal(calls, 24);
  }
});

test("only text roles can opt in, with front and backend defaults and a per-node opt-out", () => {
  const web = example.steps[1];
  for (const role of [
    "plan",
    "review",
    "docs",
    "custom",
    "test",
    "web",
    "api",
  ] as const) {
    const step = { ...web, role };
    assert.equal(splitRole(step), role === "web" || role === "api");
    assert.ok(splitRole({ ...step, split: true }));
    assert.equal(splitRole({ ...step, split: false }), false);
  }
  for (const role of [
    "approval",
    "condition",
    "toolPlan",
    "tool",
    "static",
  ] as const)
    assert.ok(!splitRole({ ...web, role, split: true }));
  const job = {
    task: "x",
    steps: [{ ...web, format: "artifact" as const, split: true }],
    links: [],
  };
  assert.throws(() => validateGraph(job), /仅普通文本/);
  assert.throws(
    () => validateGraph({ ...job, execution: { handoffChars: -1 } }),
    /子任务正文预算/,
  );
});

test("no decomposition for structured roles or disabled model handling", async () => {
  const agent: Agent = async (
    step,
    _task,
    _upstream,
    _signal,
    _metric,
    ctx,
  ) => {
    assert.equal(ctx?.split, undefined);
    return step.format
      ? JSON.stringify({ summary: "ok", items: ["ok"] })
      : "plain";
  };
  for (const enabled of [false, true]) {
    const step = enabled
      ? { ...example.steps[1], format: "artifact" as const }
      : example.steps[1];
    await execute(
      { execution, task: "test", steps: [step], links: [] },
      agent,
      () => {},
      new AbortController().signal,
      undefined,
      [],
      () => enabled,
    );
  }
});
