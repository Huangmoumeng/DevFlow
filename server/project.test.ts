import test from "node:test";
import assert from "node:assert/strict";
import { buildProject, configureProject } from "../shared/project.ts";
import {
  type RunEvent,
  flowSchema,
  modelRole,
  runEventSchema,
  splitRole,
} from "../shared/flow.ts";
import { execute, type Agent } from "./engine.ts";
import { ExecutionFailure } from "./failures.ts";
import { inspectSnippets } from "./snippets.ts";
import { demoContract } from "../shared/contract.ts";
import { splitInstruction } from "./split.ts";

test("cross-node string unions compare exact values only in intact typed blocks", () => {
  const item = (nodeId: string, members: string, complete = true) => ({
    nodeId,
    round: 1,
    part: 1,
    complete,
    passages: [
      "说明\n\u0060\u0060\u0060ts\nexport type Visibility = " +
        members +
        ";\n\u0060\u0060\u0060",
    ],
  });
  const source = item("n1", "'A'|'B'");
  assert.equal(
    inspectSnippets([
      source,
      item("n2", "'B'|'A'"),
      item("n3", "'B'|'a'", false),
      item("n4", "'B'|string"),
      item("n1", "'B'|'C'"),
    ])?.contractDifferences,
    undefined,
  );
  const result = inspectSnippets([source, item("n2", "'a'|'b'")]);
  assert.deepEqual(result?.contractDifferences, [
    {
      name: "Visibility",
      kind: "union",
      left: { nodeId: "n1", round: 1, part: 1, line: 3 },
      right: { nodeId: "n2", round: 1, part: 1, line: 3 },
    },
  ]);
});

test("cross-node container differences require a locally declared object or explicit structure", () => {
  const snippet = (nodeId: string, code: string) => ({
    nodeId,
    round: 2,
    part: 1,
    complete: true,
    passages: ["\u0060\u0060\u0060ts\n" + code + "\n\u0060\u0060\u0060"],
  });
  const api = snippet("n1", "interface Detail { messages: Message[] }");
  const web = snippet(
    "n2",
    "interface Detail { messages: Page<Message> }\ninterface Page<T>{items:T[]}",
  );
  assert.deepEqual(
    inspectSnippets([api, web])?.contractDifferences?.map((d) => [
      d.name,
      d.kind,
    ]),
    [["Detail.messages", "container"]],
  );
  assert.equal(
    inspectSnippets([
      api,
      snippet("n2", "type Detail = { messages: Unknown<Message> }"),
    ])?.contractDifferences,
    undefined,
  );
});
test("scope hints distinguish split development tasks from single deliveries and other roles", () => {
  const part = {
    phase: "part" as const,
    index: 0,
    titles: ["common", "list"],
    current: { title: "common", scope: "API" },
    completed: [],
  };
  assert.match(splitInstruction(part, "web"), /公共层只列/);
  assert.match(splitInstruction(part, "api"), /事务只展开/);
  const revision = splitInstruction({ ...part, revision: "direct" }, "web");
  assert.match(revision, /已有且仍被调用的函数实现/);
  assert.doesNotMatch(revision, /60 行/);
  assert.doesNotMatch(splitInstruction(part, "custom"), /60 行/);
  assert.doesNotMatch(
    splitInstruction({ ...part, titles: ["common"] }, "api"),
    /60 行/,
  );
});

test("syntax checks flag empty JSX expressions and incorrect tags, but ignore fragments", () => {
  const raw = [
    "摘要：测试",
    "\u0060\u0060\u0060tsx",
    "<Form onSave={/* TODO */} />",
    "\u0060\u0060\u0060",
    "\u0060\u0060\u0060ts",
    "const value=<span>ok</span>",
    "\u0060\u0060\u0060",
    "\u0060\u0060\u0060js",
    "const ok = 1;",
    "\u0060\u0060\u0060",
  ].join("\n");
  const item = {
    nodeId: "n1",
    round: 2,
    part: 1,
    complete: true,
    passages: [raw],
  };
  const scan = inspectSnippets([item, { ...item, complete: false }]);
  assert.equal(scan?.checked, 3);
  assert.deepEqual(
    scan?.issues.map((i) => [i.kind, i.line]),
    [
      ["syntax", 3],
      ["jsx_tag", 6],
    ],
  );
  assert.equal(inspectSnippets([{ ...item, complete: false }]), undefined);
});

test("project modes expand both templates, preserve model choice and leave approval manual", () => {
  const id = crypto.randomUUID();
  for (const mode of ["quick", "standard", "deep"] as const) {
    const flow = buildProject(mode, "  售后  ", id);
    assert.deepEqual(flowSchema.parse(flow), flow);
    assert.equal(flow.task, "售后");
    const failTargets = flow.links
      .filter((l) => l.branch === "fail")
      .map((l) => l.target);
    assert.equal(failTargets.length, mode === "quick" ? 1 : 2);
    for (const id of failTargets)
      assert.match(
        flow.steps.find((s) => s.id === id)!.prompt,
        /最小复现用例.*发布风险/,
      );
    assert.equal(flow.steps.length, mode === "quick" ? 6 : 15);
    assert.equal(
      flow.steps.filter((s) => s.role === "approval").length,
      mode === "quick" ? 0 : 1,
    );
    assert.equal(
      flow.steps.filter((s) => s.role === "condition").length,
      mode === "quick" ? 1 : 2,
    );
    assert.deepEqual(
      flow.steps
        .filter(splitRole)
        .map((s) => s.role)
        .sort(),
      ["api", "web"],
    );
    for (const s of flow.steps) {
      assert.equal(s.modelId, modelRole(s) ? id : undefined);
      if (modelRole(s))
        assert.ok(s.maxOutputTokens! > 0 && s.maxOutputTokens! <= 20480);
    }
    assert.equal(
      flow.execution?.splitLimit,
      mode === "quick" ? undefined : mode === "standard" ? 3 : 4,
    );
  }
});
test("project overrides stay bound to the preview and distinguish pinned defaults from inherited models", () => {
  const first = crypto.randomUUID(),
    second = crypto.randomUUID();
  const preview = buildProject("standard", "草稿");
  const find = (name: string) =>
    preview.steps.find((s) => s.label === name)!.id;
  const overrides = new Map([
    [find("前端需求分析"), second],
    [find("后端需求分析"), ""],
    [find("人工审批"), first],
  ]);
  for (const model of [first, "", second]) {
    const next = configureProject(preview, " 工单 ", model, overrides);
    assert.equal(next.task, "工单");
    assert.deepEqual(
      next.steps.map((s) => s.id),
      preview.steps.map((s) => s.id),
    );
    for (const step of next.steps) {
      const selected =
        step.label === "前端需求分析"
          ? second
          : step.label === "后端需求分析" || !modelRole(step)
            ? undefined
            : model || undefined;
      assert.equal(step.modelId, selected, step.label);
    }
    assert.deepEqual(flowSchema.parse(next), next);
  }
  assert.ok(preview.steps.every((s) => !s.modelId));
  assert.equal(preview.task, "草稿");
});
test("expanded review reads only visible, current same-profile bodies after approval and revision", async () => {
  const flow = buildProject("standard", "客服工单");
  const web = flow.steps.find((s) => s.role === "web")!;
  const api = flow.steps.find((s) => s.role === "api")!;
  api.modelId = crypto.randomUUID();
  const history: RunEvent[] = [];
  const agent: Agent = async (s, t, u, signal, m, ctx) => {
    if (s.format === "contract") return JSON.stringify(demoContract);
    if (s.format)
      return JSON.stringify({ summary: "contract", items: ["ticket"] });
    if (ctx?.split?.phase === "plan")
      return JSON.stringify({
        tasks: [{ title: "工单", scope: "权限", dependsOn: [] }],
      });
    if (ctx?.split) return "摘要：简报\n" + s.role + "-body-" + ctx.round;
    if (s.role === "condition") {
      return JSON.stringify({
        passed: s.label === "接口验收" || ctx!.round === 2,
        feedback: "修正时区",
        targets: [],
      });
    }
    if (s.role === "review") {
      assert.deepEqual(
        ctx!.evidence?.map((e) => [e.nodeId, e.round]),
        [[web.id, 2]],
      );
      assert.match(JSON.stringify(ctx), /web-body-2/);
      assert.doesNotMatch(JSON.stringify(ctx), /web-body-1|api-body/);
    } else assert.equal(ctx?.evidence, undefined);
    return "完成";
  };
  const run = async () =>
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
  const pause = history.at(-1)!;
  assert.equal(pause.type, "pause");
  history.push({
    type: "done",
    id: pause.id,
    text: "已确认",
    approval: { choice: "approve", comment: "", at: 1 },
  });
  await run();
  const review = history.find((e) => e.reviewCoverage?.audit);
  assert.deepEqual(
    [review?.reviewCoverage?.full, review?.reviewCoverage?.withheld],
    [1, 1],
  );
  assert.equal(history.at(-1)?.type, "finish");
});
test("a truncated split drains work already dispatched, blocks fresh parts and reuses the sibling on resume", async () => {
  const flow = buildProject("standard", "支持重试");
  flow.steps = flow.steps.filter(splitRole);
  flow.links = [];
  const history: RunEvent[] = [];
  const calls: string[] = [];
  let fail = true;
  let release!: () => void;
  const sent = new Promise<void>((resolve) => (release = resolve));
  const agent: Agent = async (s, t, u, signal, m, ctx) => {
    const split = ctx!.split!;
    if (split.phase === "plan")
      return JSON.stringify({
        tasks: [
          { title: "公共", scope: "类型", dependsOn: [] },
          { title: "业务", scope: "实现", dependsOn: [1] },
        ],
      });
    calls.push(s.role + split.index);
    if (fail && s.role === "api") {
      await sent;
      throw new ExecutionFailure("truncated", s.id);
    }
    if (fail && s.role === "web") {
      release();
      await new Promise((r) => setTimeout(r, 40));
    }
    return "摘要：完成\n可复用代码";
  };
  const run = () =>
    execute(
      flow,
      agent,
      (e) => history.push(e),
      new AbortController().signal,
      undefined,
      [...history],
      () => true,
    );
  await assert.rejects(run(), (e: ExecutionFailure) => e.code === "truncated");
  assert.equal(history.filter((e) => e.split?.phase === "part").length, 1);
  assert.deepEqual([...calls].sort(), ["api0", "web0"]);
  fail = false;
  history.push({ type: "error", code: "truncated", text: "length" });
  await run();
  assert.deepEqual(calls.sort(), ["api0", "api0", "api1", "web0", "web1"]);
  assert.equal(history.at(-1)?.type, "finish");
});
