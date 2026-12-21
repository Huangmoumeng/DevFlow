import test from "node:test";
import assert from "node:assert/strict";
import {
  contractSchema,
  demoContract,
  contractTypes,
} from "../shared/contract.ts";
import { buildProject } from "../shared/project.ts";
import {
  runEventSchema,
  type RunEvent,
  validateGraph,
} from "../shared/flow.ts";
import { execute, type Agent } from "./engine.ts";
import { ExecutionFailure } from "./failures.ts";
import { inspectSnippets } from "./snippets.ts";

test("a single branch is compared to approved enum values and array shapes without parsing excerpts", () => {
  const sample = {
    nodeId: "n3",
    round: 1,
    part: 1,
    complete: true,
    passages: [
      "\u0060\u0060\u0060ts\ntype State = 'OPEN'|'CLOSED';\ninterface Page { items: { id:number } }\n\u0060\u0060\u0060",
    ],
  };
  const contract = structuredClone(demoContract);
  contract.objects.push({
    name: "Page",
    fields: [{ name: "items", type: "Item[]?" }],
  });
  const scan = inspectSnippets(
    [sample, { ...sample, complete: false }],
    contract,
  );
  assert.deepEqual(
    scan?.contractDrift?.map((d) => [d.name, d.line]),
    [
      ["State", 2],
      ["Page.items", 3],
    ],
  );
  assert.equal(scan?.contractDifferences, undefined);
});

test("type export keeps enum literals inert and distinguishes nullable arrays from optional keys", () => {
  const c = structuredClone(demoContract);
  const literal = 'x";\n injected';
  c.enums[0].values.push(literal);
  c.objects[0].fields.push({ name: "states", type: "State[]?" });
  const text = contractTypes(contractSchema.parse(c));
  assert.ok(text.includes(JSON.stringify(literal)));
  assert.ok(!text.includes(literal));
  assert.ok(text.includes('"states": ContractTypes["State"][] | null;'));
  assert.ok(text.includes('"GET /api/items": ContractTypes["Item"][];'));
});
test("contracts validate references, unique routes and enum literals", () => {
  const c = structuredClone(demoContract);
  assert.ok(contractSchema.safeParse(c).success);
  c.objects[0].fields[0].type = "Unknown[]";
  assert.ok(!contractSchema.safeParse(c).success);
  c.objects[0].fields[0].type = "State[]?";
  c.enums[0].values.push("open");
  assert.ok(!contractSchema.safeParse(c).success);
  c.enums[0].values.pop();
  assert.ok(contractSchema.safeParse(c).success);
  c.endpoints[0].path += "/:id";
  c.endpoints.push({ ...c.endpoints[0], path: "/api/items/{item}" });
  assert.ok(!contractSchema.safeParse(c).success);
  const f = buildProject("standard", "test");
  f.steps.find((s) => s.label === "前端需求分析")!.format = "contract";
  assert.throws(() => validateGraph(f), /一份/);
});
test("approval overrides reach active descendants after pause and never revive superseded contract JSON", async () => {
  const flow = buildProject("standard", "test");
  const events: RunEvent[] = [];
  const updated = { ...demoContract, summary: "approved" };
  const agent: Agent = async (s, _t, u, _sig, _m, c) => {
    if (s.format === "contract") return JSON.stringify(demoContract);
    assert.deepEqual(c?.contract, updated, s.label);
    assert.ok(!JSON.stringify([u, c]).includes(demoContract.summary));
    if (s.format) return JSON.stringify({ summary: "ok", items: ["ok"] });
    if (s.role === "condition")
      return JSON.stringify({ passed: true, feedback: "ok" });
    return "ok";
  };
  const run = () =>
    execute(
      flow,
      agent,
      (e) => events.push(runEventSchema.parse(e)),
      new AbortController().signal,
      undefined,
      [...events],
    );
  await run();
  assert.equal(events.at(-1)?.type, "pause");
  events.push({
    type: "done",
    id: "n2",
    text: "ok",
    approval: { at: 1, choice: "approve", comment: "accepted" },
    contract: updated,
  });
  await run();
  assert.equal(events.at(-1)?.type, "finish");
});
function reviewFixture() {
  const flow = buildProject("standard", "test");
  const web = flow.steps.find((s) => s.role === "web")!,
    gate = flow.steps.find((s) => s.label === "页面验收")!;
  const keep = new Set([
    web.id,
    gate.id,
    ...flow.links.filter((l) => l.source === gate.id).map((l) => l.target),
  ]);
  flow.steps = flow.steps.filter((s) => keep.has(s.id));
  flow.links = flow.links.filter(
    (l) => keep.has(l.source) && keep.has(l.target),
  );
  flow.execution!.splitLimit = 4;
  return { flow, web, gate };
}

test("a truncated gate lets the other branch commit an in-flight revision before stopping", async () => {
  const flow = buildProject("standard", "test");
  const history: RunEvent[] = [];
  let notified!: () => void;
  const started = new Promise<void>((resolve) => (notified = resolve));
  const agent: Agent = async (s, _t, _u, _sig, _m, c) => {
    if (s.format === "contract") return JSON.stringify(demoContract);
    if (s.format) return JSON.stringify({ summary: "ok", items: ["ok"] });
    if (c?.split?.phase === "plan")
      return JSON.stringify({
        tasks: [
          { title: "a", scope: "one", dependsOn: [] },
          { title: "b", scope: "two", dependsOn: [1] },
        ],
      });
    if (c?.split?.phase === "part") {
      if (s.role === "api" && c.round === 2) {
        notified();
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
      return "part";
    }
    if (s.label === "页面验收") {
      await started;
      throw new ExecutionFailure("truncated", s.id);
    }
    if (s.label === "接口验收")
      return JSON.stringify({ passed: false, feedback: "fix", parts: [1] });
    return "ok";
  };
  const run = () =>
    execute(
      flow,
      agent,
      (e) => history.push(runEventSchema.parse(e)),
      new AbortController().signal,
      undefined,
      [...history],
      () => true,
    );
  await run();
  history.push({
    type: "done",
    id: "n2",
    approval: { choice: "approve", comment: "", at: 1 },
    text: "ok",
  });
  await assert.rejects(run(), (e: ExecutionFailure) => e.code === "truncated");
  assert.deepEqual(
    history.flatMap((e) =>
      e.round === 2 && e.split?.phase === "part" ? [e.split.index] : [],
    ),
    [0],
  );
});

test("missing dependency metadata, partial evidence and mixed profiles all keep full replanning", async () => {
  for (const scenario of ["legacy", "partial", "different", "unspecified"]) {
    const { flow, gate } = reviewFixture();
    if (scenario === "partial") gate.reviewChars = 1;
    if (scenario === "different") gate.modelId = crypto.randomUUID();
    const calls: string[] = [];
    const agent: Agent = async (s, _t, _u, _sig, _m, c) => {
      if (c?.split?.phase === "plan") {
        calls.push("plan");
        return JSON.stringify({
          tasks: ["1", "2"].map((title) => ({
            title,
            scope: title,
            dependsOn: scenario === "legacy" ? undefined : [],
          })),
        });
      }
      if (c?.split?.phase === "part") {
        calls.push(String(c.split.index));
        return "full output";
      }
      if (s.role === "condition") {
        if (c?.round === 1)
          assert.equal(c.partCount, scenario === "unspecified" ? 2 : undefined);
        return JSON.stringify({
          passed: c?.round === 2,
          feedback: "review",
          parts: [],
        });
      }
      return "done";
    };
    await execute(
      flow,
      agent,
      () => {},
      new AbortController().signal,
      undefined,
      [],
      () => true,
    );
    assert.deepEqual(calls, ["plan", "0", "1", "plan", "0", "1"], scenario);
  }
});
test("partial revision preserves independent items, refreshes transitive consumers and resumes without a new plan", async () => {
  const { flow, web } = reviewFixture();
  const events: RunEvent[] = [];
  const calls: string[] = [];
  let fail = true;
  const agent: Agent = async (s, _t, _u, _sig, _m, c) => {
    const split = c?.split;
    if (split?.phase === "plan") {
      calls.push("plan");
      return JSON.stringify({
        tasks: [[], [], [2], [3]].map((dependsOn, i) => ({
          title: "t" + i,
          scope: "test",
          dependsOn,
        })),
      });
    }
    if (split?.phase === "part") {
      const id = c!.round + "." + (split.index + 1);
      calls.push(id);
      if (c?.round === 2) {
        assert.equal(split.previousPart?.passages[0], "1." + (split.index + 1));
        assert.equal(c.previous, undefined);
        if (split.index === 1) assert.equal(split.revision, "direct");
        if (split.index >= 2) {
          assert.equal(split.revision, "dependent");
          assert.equal(split.dependencies?.[0].passages[0], "2." + split.index);
        }
        if (split.index === 2 && fail) {
          fail = false;
          throw new ExecutionFailure("truncated", s.id);
        }
      }
      return id;
    }
    if (s.role === "condition") {
      if (c?.round === 1) {
        assert.equal(c.partCount, 4);
        return JSON.stringify({
          passed: false,
          feedback: "fix second",
          parts: c.repair ? [2] : [5],
        });
      }
      assert.deepEqual(
        c?.evidence?.map((e) => e.passages[0]),
        ["1.1", "2.2", "2.3", "2.4"],
      );
      return JSON.stringify({ passed: true, feedback: "ok" });
    }
    return "done";
  };
  const run = () =>
    execute(
      flow,
      agent,
      (e) => events.push(runEventSchema.parse(e)),
      new AbortController().signal,
      undefined,
      [...events],
      () => true,
    );
  await assert.rejects(run(), (e: ExecutionFailure) => e.code === "truncated");
  events.push({
    type: "error",
    text: "truncated",
    code: "truncated",
    nodeId: web.id,
  });
  await run();
  assert.equal(events.at(-1)?.type, "finish");
  assert.equal(events.filter((e) => e.type === "repair").length, 1);
  assert.equal(
    events.filter((e) => e.split?.phase === "part" && e.split.reusedFrom)
      .length,
    1,
  );
  assert.deepEqual(calls, [
    "plan",
    "1.1",
    "1.2",
    "1.3",
    "1.4",
    "2.2",
    "2.3",
    "2.3",
    "2.4",
  ]);
});
