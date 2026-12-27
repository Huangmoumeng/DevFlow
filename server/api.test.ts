import assert from "node:assert/strict";
import { listenForTest, stopHttpServer } from "../scripts/test-server.ts";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import {
  createServer,
  get,
  type RequestListener,
  type ServerResponse,
} from "node:http";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import {
  example,
  staticStep,
  parseFrame,
  type Run,
  type RunEvent,
} from "../shared/flow.ts";
import { createApp } from "./app.ts";
import { verifiedPatchSchema } from "../shared/patch.ts";
import { catalogSchema } from "../shared/models.ts";
import { feedbackFlow, templates, toolFlow } from "../shared/templates.ts";
import { replaceStep } from "../shared/replace.ts";
import type { AgentContext } from "./runtime.ts";
import { demoContract } from "../shared/contract.ts";
import { buildProject } from "../shared/project.ts";

const flow = { task: "API test", steps: [example.steps[0]], links: [] };

test("contract review sends implementation evidence and outlines without overwriting test or documentation results", async (t) => {
  const job = buildProject("standard", "test");
  let audit = "",
    summary = "";
  const api = await setup(t, async (req, res) => {
    let raw = "";
    for await (const data of req) raw += data;
    const { messages } = JSON.parse(raw);
    const input = JSON.parse(messages.at(-1).content);
    const role = messages[0].content.split("团队的")[1].split("。")[0];
    if (role === "接口契约") return reply(res, JSON.stringify(demoContract));
    if (role.endsWith("需求分析"))
      return reply(res, JSON.stringify({ summary: "ok", items: ["scope"] }));
    if (input.context.split?.phase === "plan")
      return reply(
        res,
        JSON.stringify({ tasks: [{ title: "a", scope: "a", dependsOn: [] }] }),
      );
    if (input.context.split)
      return reply(res, "摘要：ok\nimplementation-sample");
    if (role.endsWith("验收"))
      return reply(res, JSON.stringify({ passed: true, feedback: "ok" }));
    if (role === "代码审查") audit = JSON.stringify(input);
    if (role === "交付汇总") summary = JSON.stringify(input);
    reply(
      res,
      role.endsWith("测试设计") || role.endsWith("文档编写")
        ? "## test-outline\nfull-regression-suite"
        : "ok",
    );
  });
  const start = await readRun(await api.request("runs", "POST", job));
  assert.equal(start.terminal.type, "paused");
  const [saved] = await api.history();
  const events = await savedEvents(
    await api.request("runs/" + saved.id + "/approval", "POST", approve(saved)),
  );
  assert.match(audit, /implementation-sample/);
  assert.match(audit, /test-outline/);
  assert.doesNotMatch(audit, /full-regression-suite/);
  assert.match(summary, /full-regression-suite/);
  assert.equal(
    events.filter((e) => e.text?.includes("full-regression-suite")).length,
    3,
  );
});

test("expanded full stack draft persists and both design gates join after approval and restart", async (t) => {
  const template = (name: string) =>
    templates.find((t) => t.name === name)!.flow;
  const front = replaceStep(
    template("全栈功能开发"),
    "n3",
    template("前端页面开发"),
  );
  const { flow, active: backend } = replaceStep(
    front.flow,
    "n4",
    template("后端接口设计"),
  );
  let review:
    { context: AgentContext; upstream: Record<string, string> } | undefined;
  const api = await setup(t, async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const { messages } = JSON.parse(raw);
    const input = JSON.parse(messages.at(-1).content);
    const label = messages[0].content.split("团队的")[1].split("。")[0];
    if (label === "代码审查") review = input;
    if (label === "需求分析" || label === "接口契约")
      return reply(
        res,
        JSON.stringify({ summary: label, items: ["contract"] }),
      );
    if (label === "页面验收" || label === "接口验收")
      return reply(
        res,
        JSON.stringify({
          passed: input.context.round === 2,
          feedback: "check",
        }),
      );
    reply(res, label + input.context.round);
  });
  assert.equal(flow.steps.length, 15);
  assert.equal((await api.request("flow", "PUT", flow)).status, 200);
  const paused = await readRun(await api.request("runs", "POST", flow));
  assert.equal(paused.terminal.type, "paused");
  await api.restart();
  assert.deepEqual((await api.draft()).flow, JSON.parse(JSON.stringify(flow)));
  const [run] = await api.history();
  const done = await savedEvents(
    await api.request("runs/" + run.id + "/approval", "POST", approve(run)),
  );
  assert.equal(done.filter((e) => e.type === "skip").length, 2);
  assert.deepEqual(
    Object.values(review!.upstream).sort(),
    ["测试设计1", "测试设计1", "文档编写1"].sort(),
  );
  assert.equal(review!.context.ancestors?.[front.active].output, "前端开发2");
  assert.equal(review!.context.ancestors?.[backend].output, "后端开发2");
  assert.ok(done.some((e) => e.id === "n6" && e.type === "done"));
  assert.equal((await api.history())[0].flow.steps.length, 15);
});

test("tool planning rejects ordinary text, unknown tools, extra arguments and parallel requests before approval", async (t) => {
  const tool = (name: string, args: object = {}) => ({
    id: crypto.randomUUID(),
    type: "function",
    function: { name, arguments: JSON.stringify(args) },
  });
  let requested: ReturnType<typeof tool>[] = [];
  const api = await setup(t, (req, res) => {
    req.resume();
    if (!requested.length) return reply(res, '{"name":"text_stats"}');
    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify({
        id: "fake",
        model: "local",
        object: "chat.completion",
        choices: [
          {
            index: 0,
            finish_reason: "tool_calls",
            message: {
              role: "assistant",
              content: null,
              tool_calls: requested,
            },
          },
        ],
      }),
    );
  });
  for (requested of [
    [],
    [tool("other")],
    [tool("check_json", { value: 42 })],
    [tool("text_stats"), tool("text_stats")],
  ]) {
    const run = await readRun(await api.request("runs", "POST", toolFlow));
    assert.equal(run.terminal.type, "failed");
    assert.equal(run.events.at(-1)?.code, "invalid_tool");
    assert.equal(
      run.events.some((e) => e.receipt || e.call || e.type === "pause"),
      false,
    );
  }
});

test("sandbox timeout is attributed to the worker node; rejection never starts it", async (t) => {
  const api = await setup(t);
  const flow = structuredClone(toolFlow);
  flow.steps[0].script = "while (true) {}";
  for (const choice of ["reject", "approve"]) {
    await readRun(await api.request("runs", "POST", flow));
    const [run] = await api.history();
    const result = await readRun(
      await api.request("runs/" + run.id + "/approval", "POST", {
        ...approve(run),
        choice,
      }),
    );
    if (choice === "reject") {
      assert.equal(result.terminal.type, "saved");
      assert.equal(
        result.events.some((e) => e.id === "n3"),
        false,
      );
    } else {
      assert.equal(result.terminal.type, "failed");
      assert.equal(result.events.at(-1)?.code, "sandbox_timeout");
      assert.equal(result.events.at(-1)?.nodeId, "n3");
    }
    assert.equal(
      result.events.some((e) => e.receipt),
      false,
    );
  }
});

test("native model tool calls require approval, persist across restart and audit only one execution", async (t) => {
  let calls = 0;
  let tools: string[] = [];
  const api = await setup(t, async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    calls++;
    tools = JSON.parse(raw).tools.map(
      (e: { function: { name: string } }) => e.function.name,
    );
    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify({
        id: "fake",
        model: "local",
        object: "chat.completion",
        choices: [
          {
            index: 0,
            finish_reason: "tool_calls",
            message: {
              role: "assistant",
              content: null,
              tool_calls: [
                {
                  id: "one",
                  type: "function",
                  function: {
                    name: "run_javascript",
                    arguments: JSON.stringify({
                      code: "return [input.task,6*7]",
                    }),
                  },
                },
              ],
            },
          },
        ],
      }),
    );
  });
  const paused = await readRun(await api.request("runs", "POST", toolFlow));
  assert.equal(paused.terminal.type, "paused");
  assert.deepEqual(tools, ["text_stats", "check_json", "run_javascript"]);
  assert.equal(
    paused.events.some((e) => e.receipt),
    false,
  );
  assert.equal(paused.events.find((e) => e.call)?.call?.name, "run_javascript");
  await api.restart();
  const [run] = await api.history();
  const route = "runs/" + run.id;
  const body = approve(run);
  await assertApiError(
    await api.request(route + "/approval", "POST", {
      ...body,
      code: "return 0",
    }),
    400,
  );
  const done = await savedEvents(
    await api.request(route + "/approval", "POST", body),
  );
  const result = done.find((e) => e.receipt)!;
  assert.deepEqual(JSON.parse(result.text!), [toolFlow.task, 42]);
  assert.equal(done[0].approval?.callHash, result.receipt?.callHash);
  assert.equal(calls, 1);
  await assertApiError(
    await api.request(route + "/approval", "POST", body),
    409,
  );
  assert.deepEqual(
    await savedEvents(await api.request(route + "/events?attempt=2")),
    done,
  );
  assert.equal(
    (await api.history())[0].events.filter((e) => e.receipt).length,
    1,
  );
});

const approvalFlow = templates.find((t) => t.name === "需求与验收")!.flow;
test("fork at a historical version reuses only the prefix, never copies approvals or overwrites the original", async (t) => {
  let calls = 0;
  const api = await setup(t, (req, res) => {
    req.resume();
    calls++;
    reply(res, JSON.stringify({ summary: "a", items: ["b"] }));
  });
  await readRun(await api.request("runs", "POST", approvalFlow));
  const [waiting] = await api.history();
  const route = "runs/" + waiting.id;
  await savedEvents(
    await api.request(route + "/approval", "POST", approve(waiting)),
  );
  const [original] = await api.history();
  const index = original.checkpoint!.index!;
  const fork = (seq: number, revision = index.revision) =>
    api.request(route + "/fork", "POST", { revision, seq });
  const before = calls;
  const first = index.entries[0].seq;
  await assertApiError(await fork(first, index.revision - 1), 409);
  await assertApiError(await fork(999), 409);
  for (const v of index.entries.slice(1))
    await assertApiError(await fork(v.seq), 409);
  const newRun = await readRun(await fork(first));
  assert.equal(newRun.terminal.type, "paused");
  assert.notEqual(newRun.terminal.runId, original.id);
  assert.deepEqual(
    newRun.events.map((e) => e.type),
    ["done", "pause"],
  );
  assert.equal(calls, before);
  const [copy, unchanged] = await api.history();
  assert.deepEqual(unchanged, original);
  assert.deepEqual(copy.checkpoint?.base, { runId: original.id, seq: first });
  assert.equal(copy.metrics?.requests, 0);
  await savedEvents(
    await api.request("runs/" + copy.id + "/approval", "POST", approve(copy)),
  );
  assert.equal(calls, before + 2);
});
test("legacy checkpoint upgrades on resume without repeating a committed node", async (t) => {
  const api = await setup(t);
  const run = {
    id: crypto.randomUUID(),
    created: 1,
    mode: "demo",
    flow,
    checkpoint: { attempt: 1 },
    events: [
      { id: "n1", type: "done", text: "old" },
      { type: "error", text: "interrupted" },
    ],
  };
  const db = new DatabaseSync(api.database);
  try {
    db.prepare("INSERT INTO docs VALUES (?,?)").run(
      run.id,
      JSON.stringify(run),
    );
  } finally {
    db.close();
  }
  const events = await savedEvents(
    await api.request("runs/" + run.id + "/resume", "POST", { attempt: 1 }),
  );
  assert.deepEqual(
    events.map((e) => e.type),
    ["finish"],
  );
  const [saved] = await api.history();
  assert.equal(saved.checkpoint?.index?.version, 2);
  assert.equal(saved.checkpoint?.index?.entries[0].attempt, 1);
});
function approve(run: Run) {
  return {
    attempt: run.checkpoint!.attempt,
    revision: run.checkpoint!.index!.revision,
    nodeId: run.events.at(-1)!.id,
    choice: "approve",
    comment: "保留 403 用例",
  };
}
test("contract repair and approval survive restart, SSE replay and downstream model requests", async (t) => {
  const sent: AgentContext[] = [];
  const api = await setup(t, async (req, res) => {
    let data = "";
    for await (const chunk of req) data += chunk;
    const body = JSON.parse(data);
    const input = JSON.parse(body.messages.at(-1).content);
    sent.push(input.context);
    if (sent.length === 1)
      return reply(res, JSON.stringify({ ...demoContract, objects: [] }));
    if (sent.length === 2) return reply(res, JSON.stringify(demoContract));
    reply(res, JSON.stringify({ summary: "done", items: ["ok"] }));
  });
  const job = structuredClone(approvalFlow);
  job.steps[0].format = "contract";
  const paused = await readRun(await api.request("runs", "POST", job));
  assert.equal(paused.terminal.type, "paused");
  assert.ok(sent[1].repair?.issue.includes("objects"));
  const [saved] = await api.history();
  await api.restart();
  const path = "runs/" + saved.id;
  const post = (contract: unknown) =>
    api.request(path + "/approval", "POST", { ...approve(saved), contract });
  await assertApiError(await post({ ...demoContract, enums: [] }), 400);
  const contract = { ...demoContract, summary: "approved revision" };
  const events = await savedEvents(await post(contract));
  assert.deepEqual(events[0].contract, contract);
  assert.equal(sent.length, 4);
  for (const ctx of sent.slice(2)) assert.deepEqual(ctx.contract, contract);
  await api.restart();
  assert.deepEqual(
    (await savedEvents(await api.request(path + "/events?attempt=2")))[0]
      .contract,
    contract,
  );
  const [done] = await api.history();
  assert.deepEqual(
    done.events.filter((e) => e.contract).map((e) => e.contract),
    [demoContract, contract],
  );
});
test("approval persists across restart, releases the worker and disallows stale or duplicate decisions", async (t) => {
  const requests: string[] = [];
  const api = await setup(t, async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    requests.push(body);
    reply(
      res,
      JSON.stringify({ summary: "scope", items: ["review permissions"] }),
    );
  });
  const pause = await readRun(await api.request("runs", "POST", approvalFlow));
  assert.equal(pause.terminal.type, "paused");
  assert.equal(requests.length, 1);
  const [saved] = await api.history();
  const route = "runs/" + saved.id;
  assert.equal(saved.events.at(-1)?.type, "pause");
  assert.equal(saved.checkpoint?.index?.version, 2);
  assert.equal(saved.checkpoint?.index?.entries.length, 1);
  assert.equal((await (await api.request("runs/active")).json()).run, null);
  await savedEvents(await api.run());
  await api.restart();
  assert.deepEqual(
    await readRun(await api.request(route + "/events?attempt=1")),
    pause,
  );
  const body = approve(saved);
  const post = (changes = {}) =>
    api.request(route + "/approval", "POST", { ...body, ...changes });
  await assertApiError(await api.request(route + "/resume", "POST", {}), 409);
  await assertApiError(await post({ nodeId: "n3" }), 409);
  await assertApiError(await post({ revision: body.revision + 1 }), 409);
  await assertApiError(await post({ attempt: 2 }), 409);
  await assertApiError(await post({ choice: "reject", comment: " " }), 400);
  await assertApiError(await post({ flow }), 400);
  await assertApiError(await post({ contract: demoContract }), 400);
  const results = await Promise.all([post(), post()]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  const events = await savedEvents(results.find((r) => r.status === 200)!);
  assert.equal(events[0].approval?.comment, body.comment);
  assert.deepEqual(
    events
      .filter((e) => e.type === "start")
      .map((e) => e.id)
      .sort(),
    ["n3", "n4"],
  );
  assert.equal(requests.length, 4);
  for (const raw of requests.slice(2)) {
    const payload = JSON.parse(JSON.parse(raw).messages.at(-1).content);
    assert.match(payload.upstream.n2, /保留 403 用例/);
    assert.equal(payload.context.ancestors.n1.output.summary, "scope");
  }
  await assertApiError(await post(), 409);
  const done = (await api.history()).find((r) => r.id === saved.id)!;
  assert.equal(done.checkpoint!.attempt, 2);
  assert.deepEqual(
    done.checkpoint!.index!.entries[0],
    saved.checkpoint!.index!.entries[0],
  );
  assert.equal(done.checkpoint!.index!.entries.length, 4);
  assert.deepEqual(
    await readRun(await api.request(route + "/events?attempt=1")),
    pause,
  );
  assert.deepEqual(
    await savedEvents(
      await api.request(
        route + "/events?attempt=2&afterSeq=" + (body.revision + 1),
      ),
    ),
    events,
  );
});
test("rejection is durable, needs no source or provider, and never schedules the next node", async (t) => {
  const api = await setup(t);
  const f = templates.find((t) => t.name === "代码审查与回归")!.flow;
  const review = { files: [source], allowModel: false };
  const first = await readRun(
    await api.request("runs", "POST", { ...f, review }),
  );
  assert.equal(first.terminal.type, "paused");
  const [saved] = await api.history();
  const route = "runs/" + saved.id;
  const body = approve(saved);
  await assertApiError(
    await api.request(route + "/approval", "POST", body),
    409,
  );
  await assertApiError(
    await api.request(route + "/approval", "POST", {
      ...body,
      review: { ...review, files: [{ ...source, text: "changed" }] },
    }),
    409,
  );
  const events = await savedEvents(
    await api.request(route + "/approval", "POST", {
      ...body,
      choice: "reject",
      comment: "需要复核行号",
    }),
  );
  assert.deepEqual(
    events.map((e) => e.type),
    ["done", "finish"],
  );
  assert.equal(events[0].approval?.choice, "reject");
  const { runs } = await api.metrics();
  assert.equal(runs.started, 2);
  assert.equal(runs.paused, 1);
  assert.equal(runs.rejected, 1);
  assert.equal(runs.saved, 0);
  assert.equal(runs.busyRejected, 0);
  await api.restart();
  assert.equal((await api.history())[0].checkpoint?.files, undefined);
  await assertApiError(await api.request(route + "/resume", "POST", {}), 409);
  await assertApiError(
    await api.request(route + "/approval", "POST", body),
    409,
  );
});
test("two sequential approvals have separate revisions and cannot be bypassed", async (t) => {
  const api = await setup(t);
  const gate = approvalFlow.steps[1];
  const flow = {
    task: "two",
    steps: [gate, { ...gate, id: "n5" }],
    links: [{ source: gate.id, target: "n5" }],
  };
  const first = await readRun(await api.request("runs", "POST", flow));
  assert.equal(first.terminal.type, "paused");
  const [r] = await api.history();
  const path = "runs/" + r.id + "/approval";
  const second = await readRun(await api.request(path, "POST", approve(r)));
  assert.equal(second.terminal.type, "paused");
  assert.equal(second.events.at(-1)?.id, "n5");
  const [pending] = await api.history();
  assert.ok(approve(pending).revision > approve(r).revision);
  await assertApiError(await api.request(path, "POST", approve(r)), 409);
  await savedEvents(await api.request(path, "POST", approve(pending)));
  assert.equal(
    (await api.history())[0].events.filter((e) => e.approval).length,
    2,
  );
});
test("changed checkpoint outputs cannot be reused even with a current revision", async (t) => {
  const api = await setup(t);
  await readRun(await api.request("runs", "POST", approvalFlow));
  const [r] = await api.history();
  const db = new DatabaseSync(api.database);
  try {
    r.events.find((e) => e.type === "done")!.text = "stale";
    db.prepare("UPDATE docs SET body=? WHERE id=?").run(
      JSON.stringify({ version: 1, data: r }),
      r.id,
    );
  } finally {
    db.close();
  }
  await assertApiError(
    await api.request("runs/" + r.id + "/approval", "POST", approve(r)),
    409,
  );
});

test("round checkpoints survive restart and SSE replays the decision, latest artifact and skipped branch", async (t) => {
  captureFailures(t);
  const calls: string[] = [];
  const inputs: { context: AgentContext; upstream: Record<string, string> }[] =
    [];
  const api = await setup(t, async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const { messages } = JSON.parse(raw);
    const input = JSON.parse(messages.at(-1).content);
    const label = feedbackFlow.steps.find((s) =>
      messages[0].content.includes("团队的" + s.label),
    )!.label;
    const key = label + input.context.round;
    calls.push(key);
    inputs.push(input);
    const outputs: Record<string, string> = {
      接口契约1: JSON.stringify({ summary: "contract", items: ["content"] }),
      前端开发1: "bad field",
      后端开发1: "unchanged",
      联调验收1: JSON.stringify({
        passed: false,
        feedback: "use content",
        targets: ["n2"],
      }),
      前端开发2: "fixed",
      联调验收2:
        calls.filter((v) => v === key).length === 1
          ? '{"passed":"true"}'
          : JSON.stringify({ passed: true, feedback: "ok" }),
      交付汇总1: "ready",
    };
    reply(res, outputs[key] ?? "unexpected");
  });
  const first = await readRun(
    await api.request("runs", "POST", {
      ...feedbackFlow,
      execution: { repairLimit: 0 },
    }),
  );
  assert.equal(first.terminal.type, "failed");
  assert.equal(first.events.at(-1)?.code, "invalid_output");
  assert.equal(first.events.at(-1)?.nodeId, "n4");
  assert.equal(
    first.events.find((e) => e.id === "n1" && e.type === "done")?.artifact
      ?.summary,
    "contract",
  );
  const revision = inputs[calls.indexOf("前端开发2")];
  assert.equal(revision.context.feedback, "use content");
  assert.equal(revision.context.previous, "bad field");
  assert.equal(revision.context.shared, feedbackFlow.context);
  assert.equal(revision.context.ancestors, undefined);
  await api.restart();
  const id = first.terminal.runId;
  const second = await savedEvents(
    await api.request("runs/" + id + "/resume", "POST", { attempt: 1 }),
  );
  assert.deepEqual(
    second.filter((e) => e.type === "start").map((e) => e.id),
    ["n4", "n5"],
  );
  assert.equal(second.find((e) => e.branch)?.branch, "pass");
  assert.equal(second.find((e) => e.type === "skip")?.id, "n6");
  assert.equal(calls.length, 8);
  assert.equal(calls.filter((k) => k === "前端开发2").length, 1);
  assert.deepEqual(inputs.at(-2)?.upstream, { n2: "fixed", n3: "unchanged" });
  assert.deepEqual(inputs.at(-2)?.context.ancestors?.n2, {
    label: "前端开发",
    source: "upstream.n2",
  });
  const ancestors = inputs.at(-1)?.context.ancestors;
  assert.ok(ancestors);
  assert.equal(ancestors.n2.output, "fixed");
  assert.deepEqual(ancestors.n1.output, {
    summary: "contract",
    items: ["content"],
  });
  assert.deepEqual(ancestors.n4.output, { passed: true, feedback: "ok" });
  assert.equal(ancestors.n6, undefined);
  assert.deepEqual((await api.history())[0].events, [
    ...first.events,
    ...second,
  ]);
  assert.deepEqual(
    await savedEvents(await api.request("runs/" + id + "/events?attempt=2")),
    second,
  );
  assert.equal(calls.length, 8);
});

async function listen(handler: RequestListener) {
  const server = createServer(handler);
  const url = await listenForTest(server);
  return { url, stop: () => stopHttpServer(server) };
}

async function setup(
  t: TestContext,
  model?: RequestListener,
  timeoutMs?: number,
  overrides: NodeJS.ProcessEnv = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "devflow-api-"));
  const env: NodeJS.ProcessEnv = { ...overrides, DEVFLOW_DATA_DIR: dir };
  const fake = model && (await listen(model));
  if (fake) {
    if (timeoutMs) env.OPENAI_TIMEOUT_MS = String(timeoutMs);
    env.OPENAI_API_KEY = "local-only";
    env.OPENAI_BASE_URL = fake.url + "/v1";
    env.OPENAI_MODEL ??= "local";
  }
  async function start() {
    const { app, close } = createApp(env);
    const server = await listen(app);
    return {
      url: server.url,
      async stop() {
        await server.stop();
        close();
      },
    };
  }
  let api = await start();
  t.after(async () => {
    await api.stop();
    await fake?.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  function request(path: string, method = "GET", body?: unknown, headers = {}) {
    return fetch(api.url + "/api/" + path, {
      method,
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    });
  }
  async function read(path: string) {
    const response = await request(path);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    return response.json();
  }
  return {
    get url() {
      return api.url;
    },
    database: join(dir, "devflow.sqlite"),
    request,
    draft: () => read("flow"),
    metrics: () => read("metrics"),
    history: (): Promise<Run[]> => read("runs"),
    run: () => request("runs", "POST", flow),
    async restart() {
      await api.stop();
      api = await start();
    },
  };
}

async function readRun(response: Response) {
  assert.equal(response.status, 200);
  assert.match(
    response.headers.get("content-type") ?? "",
    /^text\/event-stream/,
  );
  const frames = (await response.text()).split("\n\n");
  assert.equal(frames.pop(), "", "missing SSE frame terminator");
  const base = Number(response.headers.get("x-after-seq"));
  const events = frames
    .filter((f) => !f.startsWith(":"))
    .map((frame, i) => {
      const { seq, runId, attempt, event } = parseFrame(frame);
      assert.equal(seq, base + i + 1);
      assert.equal(runId, response.headers.get("x-run-id"));
      assert.equal(attempt, Number(response.headers.get("x-run-attempt")));
      return event;
    });
  const terminal = events.pop()!;
  assert.ok(
    terminal.type === "saved" ||
      terminal.type === "failed" ||
      terminal.type === "paused",
  );
  assert.match(terminal.runId, /^[a-f0-9-]{36}$/);
  assert.ok(
    events.every((event) =>
      [
        "start",
        "repair",
        "split",
        "done",
        "skip",
        "pause",
        "finish",
        "error",
      ].includes(event.type),
    ),
  );
  return { events: events as RunEvent[], terminal };
}

async function savedEvents(response: Response) {
  const { events, terminal } = await readRun(response);
  assert.equal(terminal.type, "saved");
  assert.equal(events.at(-1)?.type, "finish");
  return events;
}

function reply(
  res: ServerResponse,
  content = "local result",
  finishReason = "stop",
  output?: number,
) {
  res.setHeader("Content-Type", "application/json");
  res.end(
    JSON.stringify({
      id: "local",
      object: "chat.completion",
      model: "local",
      created: 1,
      usage:
        output === undefined
          ? undefined
          : {
              prompt_tokens: 100,
              completion_tokens: output,
              total_tokens: 100 + output,
            },
      choices: [
        {
          index: 0,
          message: { role: "assistant", content },
          finish_reason: finishReason,
        },
      ],
    }),
  );
}

const budgetJob = {
  task: "提炼一项需求",
  steps: [{ ...example.steps[0], maxOutputTokens: 20480 }],
  links: [],
  execution: {
    dynamicTokens: true,
    retryTruncated: true,
    thinkingEffort: "high",
    costBudget: { limit: 1, input: 2, cached: 0.04, output: 8 },
  },
};
test("truncated calls adapt once, keep reasoning enabled and charge both responses", async (t) => {
  const requests: any[] = [];
  const api = await setup(
    t,
    async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      requests.push(JSON.parse(body));
      if (requests.length === 1) return reply(res, "partial", "length", 8192);
      reply(res, "完成", "stop", 1500);
    },
    undefined,
    { OPENAI_MODEL: "deepseek-v4.1-flash-1017" },
  );
  const result = await readRun(await api.request("runs", "POST", budgetJob));
  assert.equal(result.terminal.type, "saved");
  assert.equal(requests.length, 2);
  assert.ok(requests[0].max_tokens < 20480);
  assert.equal(requests[1].max_tokens, 20480);
  for (const req of requests) {
    assert.equal(req.thinking.type, "enabled");
    assert.equal(req.reasoning_effort, "high");
  }
  assert.doesNotMatch(JSON.stringify(requests[1]), /partial/);
  const m = (await api.history())[0].metrics!;
  assert.deepEqual(
    [m.inputTokens, m.outputTokens, m.requests, m.retries],
    [200, 9692, 2, 1],
  );
  assert.equal(m.nodes[0].truncated, true);
  assert.equal(m.nodes[1].truncationRetry, true);
  assert.ok(Math.abs(m.budgetCny! - (200 * 2 + 9692 * 8) / 1e6) < 1e-10);
});
test("missing usage keeps the reservation and blocks a retry even after restart", async (t) => {
  captureFailures(t);
  let calls = 0;
  const api = await setup(t, (req, res) => {
    req.resume();
    calls++;
    reply(res, "partial", "length");
  });
  const job = {
    ...budgetJob,
    execution: {
      ...budgetJob.execution,
      dynamicTokens: false,
      costBudget: { ...budgetJob.execution.costBudget, limit: 0.25 },
    },
  };
  const first = await readRun(await api.request("runs", "POST", job));
  assert.equal(first.events.at(-1)?.code, "budget_exceeded");
  const [record] = await api.history();
  const held = record.metrics?.nodes[0].reservedCny;
  assert.ok(held && held > 0.16);
  await api.restart();
  const second = await readRun(
    await api.request("runs/" + record.id + "/resume", "POST", {
      attempt: 1,
      revision: record.checkpoint!.index!.revision,
    }),
  );
  assert.equal(second.events.at(-1)?.code, "budget_exceeded");
  assert.equal(calls, 1);
  assert.equal((await api.history())[0].metrics?.budgetCny, held);
});

test("parallel requests share the cap, drain the paid branch, then reuse it after restart", async (t) => {
  captureFailures(t);
  let calls = 0;
  const api = await setup(t, (req, res) => {
    req.resume();
    calls++;
    setTimeout(() => reply(res, "完成", "stop", 100), 100);
  });
  const job = {
    ...budgetJob,
    steps: [...budgetJob.steps, { ...budgetJob.steps[0], id: "n2" }],
    execution: {
      ...budgetJob.execution,
      dynamicTokens: false,
      costBudget: { ...budgetJob.execution.costBudget, limit: 0.25 },
    },
  };
  const first = await readRun(await api.request("runs", "POST", job));
  assert.equal(first.events.at(-1)?.code, "budget_exceeded");
  assert.equal(first.events.filter((e) => e.type === "done").length, 1);
  assert.equal(calls, 1);
  const [record] = await api.history();
  assert.equal(record.metrics?.requests, 1);
  await api.restart();
  const second = await readRun(
    await api.request("runs/" + record.id + "/resume", "POST", {
      attempt: 1,
      revision: record.checkpoint!.index!.revision,
    }),
  );
  assert.equal(second.terminal.type, "saved");
  assert.equal(calls, 2);
  assert.equal((await api.history())[0].metrics?.budgetCny, 0.002);
});

test("auto retry stops after a second truncation, without sending DeepSeek options to another model", async (t) => {
  captureFailures(t);
  const bodies: string[] = [];
  const api = await setup(t, async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    bodies.push(body);
    reply(res, "partial", "length", 128);
  });
  const result = await readRun(
    await api.request("runs", "POST", {
      ...budgetJob,
      steps: [{ ...budgetJob.steps[0], maxOutputTokens: 128 }],
    }),
  );
  assert.equal(result.events.at(-1)?.code, "truncated");
  assert.equal(bodies.length, 2);
  for (const body of bodies) {
    assert.equal(JSON.parse(body).max_tokens, 128);
    assert.doesNotMatch(body, /reasoning_effort|"thinking"/);
  }
  const m = (await api.history())[0].metrics!;
  assert.equal(m.nodes.filter((n) => n.truncated).length, 2);
  assert.equal(m.outputTokens, 256);
});

const contractJob = {
  task: "接口契约",
  steps: [feedbackFlow.steps[0]],
  links: [],
};
const validContract = JSON.stringify({
  summary: "接口契约",
  items: ["GET /tasks"],
});

test("structured: native schema, indexed repair prompt, safe SSE replay and cumulative metrics", async (t) => {
  const requests: {
    response_format?: {
      type: string;
      json_schema: {
        strict: boolean;
        schema: { additionalProperties: boolean };
      };
    };
    messages: { content: string }[];
  }[] = [];
  const api = await setup(
    t,
    async (req, res) => {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      requests.push(JSON.parse(raw));
      reply(
        res,
        requests.length === 1
          ? '{"summary":"ok","items":["ok",{"field":"private-bad-response"}]}'
          : "说明\n" + validContract + "\n以上为契约。",
        "stop",
        17,
      );
    },
    undefined,
    { OPENAI_INPUT_USD_PER_MTOK: "1", OPENAI_OUTPUT_USD_PER_MTOK: "2" },
  );
  const events = await savedEvents(
    await api.request("runs", "POST", contractJob),
  );
  assert.equal(requests.length, 2);
  const fmt = requests[0].response_format!;
  assert.equal(fmt.type, "json_schema");
  assert.equal(fmt.json_schema.strict, true);
  assert.equal(fmt.json_schema.schema.additionalProperties, false);
  const repair = JSON.parse(requests[1].messages[1].content).context.repair;
  assert.match(repair.issue, /items\[1\].*字符串/);
  assert.match(repair.previous, /private-bad-response/);
  assert.doesNotMatch(requests[1].messages[0].content, /private-bad-response/);
  assert.deepEqual(
    events.map((e) => e.type),
    ["start", "repair", "done", "finish"],
  );
  assert.equal(events[1].text, repair.issue);
  assert.equal(events[2].extracted, true);
  assert.deepEqual(events[2].artifact, JSON.parse(validContract));
  const [saved] = await api.history();
  assert.equal(saved.metrics?.requests, 2);
  assert.equal(saved.metrics?.retries, 1);
  assert.equal(saved.metrics?.outputTokens, 34);
  assert.equal(saved.metrics?.inputTokens, 200);
  assert.equal(saved.metrics?.measuredResponses, 2);
  assert.equal(saved.metrics?.estimatedUsd, 0.000268);
  assert.equal(saved.metrics?.nodes[1].repair, 1);
  assert.equal(saved.metrics?.nodes[1].formatMode, "schema");
  assert.equal(saved.checkpoint?.index?.entries.length, 1);
  assert.doesNotMatch(
    JSON.stringify([events, saved]),
    /private-bad-response|local-only/,
  );
  await api.restart();
  assert.deepEqual(
    await savedEvents(
      await api.request("runs/" + saved.id + "/events?attempt=1"),
    ),
    events,
  );
  assert.equal(requests.length, 2);
});

test("structured: only unsupported response formats downgrade, once per model in this execution", async (t) => {
  const formats: (string | undefined)[] = [];
  const api = await setup(t, async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const f = JSON.parse(raw).response_format;
    formats.push(f?.type);
    if (f) {
      res.writeHead(400, { "Content-Type": "application/json" });
      return res.end(
        JSON.stringify({
          error: {
            message: "Unsupported response_format json_schema",
            type: "invalid_request_error",
          },
        }),
      );
    }
    reply(res, validContract);
  });
  const job = {
    ...contractJob,
    steps: [contractJob.steps[0], { ...contractJob.steps[0], id: "n2" }],
    links: [{ source: "n1", target: "n2" }],
  };
  await savedEvents(await api.request("runs", "POST", job));
  assert.deepEqual(formats, ["json_schema", undefined, undefined]);
  const [run] = await api.history();
  assert.equal(run.metrics?.requests, 3);
  assert.deepEqual(
    run.metrics?.nodes.map((n) => n.formatMode),
    ["unsupported", "unsupported"],
  );
  await savedEvents(
    await api.request("runs", "POST", {
      ...contractJob,
      execution: { promptOnly: true },
    }),
  );
  assert.equal(formats.length, 4);
  assert.equal(formats[3], undefined);
});

test("structured: strict by default, two repairs at most; unexpected fields and replies remain private", async (t) => {
  const logs = captureFailures(t);
  let count = 0;
  const api = await setup(t, (_req, res) => {
    count++;
    reply(
      res,
      JSON.stringify({
        summary: "secret-value",
        items: ["ok"],
        "private-field": "private-content",
      }),
    );
  });
  for (const repairLimit of [-1, 3, 0.5]) {
    await assertApiError(
      await api.request("runs", "POST", {
        ...contractJob,
        execution: { repairLimit },
      }),
      400,
    );
  }
  const { terminal, events } = await readRun(
    await api.request("runs", "POST", contractJob),
  );
  assert.equal(terminal.type, "failed");
  assert.equal(events.at(-1)?.code, "invalid_output");
  assert.match(events.at(-1)!.text!, /未定义字段.*2 次/);
  assert.equal(count, 3);
  assert.deepEqual(
    events.map((e) => e.type),
    ["start", "repair", "repair", "error"],
  );
  assert.doesNotMatch(
    JSON.stringify([terminal, events, await api.history(), logs]),
    /secret-value|private-field|private-content|local-only/,
  );
});

test("structured: text fallback is explicit and never bypasses conditions, tools or split plans", async (t) => {
  captureFailures(t);
  const execution = { allowTextFallback: true, repairLimit: 1, splitLimit: 2 };
  const api = await setup(t, (_req, res) => reply(res, "普通文字"));
  const events = await savedEvents(
    await api.request("runs", "POST", { ...contractJob, execution }),
  );
  const done = events.find((e) => e.type === "done")!;
  assert.equal(done.textFallback, true);
  assert.equal(done.artifact, undefined);
  assert.equal(done.text, "普通文字");
  const gate = {
    ...feedbackFlow,
    steps: feedbackFlow.steps.map((s) =>
      s.role === "web" || s.role === "api" ? { ...s, role: "custom" } : s,
    ),
  };
  for (const [job, code] of [
    [gate, "invalid_output"],
    [toolFlow, "invalid_tool"],
    [{ ...contractJob, steps: [example.steps[1]] }, "invalid_plan"],
  ] as const) {
    const result = await readRun(
      await api.request("runs", "POST", { ...job, execution }),
    );
    assert.equal(result.terminal.type, "failed");
    assert.equal(result.events.at(-1)?.code, code);
    assert.ok(
      result.events.every(
        (e) => !e.decision && !e.call && !e.branch && !e.split,
      ),
    );
  }
});

test("structured: no format retries on generic 400, authentication, truncation, refusal or empty response", async (t) => {
  captureFailures(t);
  let count = 0;
  const api = await setup(t, (_req, res) => {
    count++;
    if (count < 3) {
      res.writeHead(count === 1 ? 400 : 401, {
        "Content-Type": "application/json",
      });
      return res.end(
        JSON.stringify({
          error: {
            message: count === 1 ? "Invalid input" : "unsupported json_schema",
          },
        }),
      );
    }
    if (count === 5) return reply(res, "blocked", "content_filter");
    reply(res, count === 3 ? "partial" : "", count === 3 ? "length" : "stop");
  });
  for (const code of [
    "execution_failed",
    "unauthorized",
    "truncated",
    "empty_response",
    "refused",
  ]) {
    const result = await readRun(
      await api.request("runs", "POST", {
        ...contractJob,
        execution: { allowTextFallback: true },
      }),
    );
    assert.equal(result.events.at(-1)?.code, code);
    assert.equal(result.events.length, 2);
  }
  assert.equal(count, 5);
});

test("a truncated decision reuses split bodies after restart without leaking them to delivery or replaying work", async (t) => {
  captureFailures(t);
  let parts = 0,
    plans = 0;
  const gates: unknown[] = [];
  const budgets: number[] = [];
  const thinking: unknown[] = [];
  const deliveries: string[] = [];
  const api = await setup(
    t,
    async (req, res) => {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw);
      thinking.push(body.thinking?.type);
      const { context, upstream } = JSON.parse(body.messages[1].content);
      if (context.split?.phase === "plan") {
        plans++;
        return reply(
          res,
          JSON.stringify({ tasks: [{ title: "列表", scope: "权限" }] }),
        );
      }
      if (context.split) {
        parts++;
        return reply(res, "摘要：列表\n正文证据：仅本人可见");
      }
      if (context.candidates) {
        gates.push(context.evidence);
        budgets.push(body.max_tokens ?? body.max_completion_tokens);
        if (gates.length === 1) return reply(res, "partial", "length", 2048);
        return reply(
          res,
          JSON.stringify({ passed: true, targets: [], feedback: "通过" }),
        );
      }
      if (!Object.keys(upstream).length) return reply(res, validContract);
      deliveries.push(raw);
      reply(res, "交付");
    },
    undefined,
    { OPENAI_MODEL: "deepseek-v4.1-flash-1017" },
  );
  const job = { ...feedbackFlow, execution: { splitLimit: 2, repairLimit: 0 } };
  const first = await readRun(await api.request("runs", "POST", job));
  assert.equal(first.terminal.type, "failed");
  assert.equal(first.events.at(-1)?.code, "truncated");
  const [record] = await api.history();
  assert.equal(record.metrics?.nodes.at(-1)?.truncated, true);
  await api.restart();
  const path = "runs/" + record.id;
  const events = await savedEvents(
    await api.request(path + "/resume", "POST", {
      attempt: 1,
      revision: record.checkpoint!.index!.revision,
      outputOverride: {
        nodeId: "n4",
        maxOutputTokens: 16000,
        disableThinking: true,
      },
    }),
  );
  assert.deepEqual(budgets, [2048, 16000]);
  assert.deepEqual(thinking, [
    ...Array(6).fill(undefined),
    "disabled",
    undefined,
  ]);
  assert.deepEqual([plans, parts, deliveries.length], [2, 2, 1]);
  assert.doesNotMatch(deliveries[0], /正文证据/);
  const output = "摘要：列表\n正文证据：仅本人可见";
  const expected = ["n2", "n3"].map((nodeId) => ({
    nodeId,
    round: 1,
    part: 1,
    complete: true,
    passages: [output],
  }));
  assert.deepEqual(gates, [expected, expected]);
  const coverage = {
    parts: 2,
    full: 2,
    excerpts: 0,
    withheld: 0,
    chars: output.length * 2,
  };
  assert.deepEqual(events.find((e) => e.decision)?.reviewCoverage, coverage);
  await api.restart();
  assert.deepEqual(
    (await api.history())[0].events.find((e) => e.decision)?.reviewCoverage,
    coverage,
  );
  assert.deepEqual(
    await savedEvents(await api.request(path + "/events?attempt=2")),
    events,
  );
  assert.equal(gates.length, 2);
});

test("long contracts, feedback and task scopes survive validation, revision, storage and replay without repairs", async (t) => {
  const artifact = {
    summary: "摘".repeat(2200),
    items: Array.from({ length: 23 }, (_, i) => i + "项".repeat(1600)),
  };
  const tasks = Array.from({ length: 8 }, (_, i) => ({
    title: i + "标题".repeat(45),
    scope: "目标".repeat(550),
  }));
  const feedback = "修改".repeat(1200);
  const summary = "验收".repeat(400);
  const stages: string[] = [];
  let forwarded = false;
  const api = await setup(t, async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const { messages } = JSON.parse(raw);
    const { context, upstream } = JSON.parse(messages[1].content);
    const { split, round } = context;
    if (split) {
      stages.push(split.phase + round);
      if (split.phase === "plan") return reply(res, JSON.stringify({ tasks }));
      return reply(res, "摘要：" + summary + "\n实现");
    }
    if (context.candidates) {
      forwarded = upstream.n2.includes(summary);
      return reply(
        res,
        JSON.stringify({
          passed: round === 2,
          feedback,
          targets: round === 1 ? ["n2"] : [],
        }),
      );
    }
    if (
      messages[0].content.includes("接口契约") &&
      !Object.keys(upstream).length
    )
      return reply(res, JSON.stringify(artifact));
    reply(res, "完成");
  });
  const job = {
    ...feedbackFlow,
    task: "需".repeat(4500),
    context: "境".repeat(4300),
    execution: { instructions: "统".repeat(2200), splitLimit: 8 },
    steps: feedbackFlow.steps.map((s) =>
      s.id === "n3" ? { ...s, role: "custom", prompt: "例".repeat(3300) } : s,
    ),
  };
  assert.equal((await api.request("flow", "PUT", job)).status, 200);
  const events = await savedEvents(await api.request("runs", "POST", job));
  assert.equal(
    events.some((e) => e.type === "repair"),
    false,
  );
  assert.equal(stages.filter((s) => s === "part2").length, 8);
  assert.equal(stages.filter((s) => s === "plan2").length, 1);
  assert.ok(forwarded);
  assert.deepEqual(events.find((e) => e.artifact)?.artifact, artifact);
  assert.equal(events.find((e) => e.decision)?.decision?.feedback, feedback);
  const plan = events.find(
    (e) => e.round === 2 && e.split?.phase === "plan",
  )?.split;
  assert.ok(plan?.phase === "plan");
  assert.deepEqual(plan.plan.tasks, tasks);
  await api.restart();
  assert.deepEqual((await api.draft()).flow, job);
  const [saved] = await api.history();
  assert.deepEqual(saved.events, events);
  assert.deepEqual(
    await savedEvents(
      await api.request("runs/" + saved.id + "/events?attempt=1"),
    ),
    events,
  );
});

test("split work survives SSE replay and restart; resume only calls the unfinished part and downstream", async (t) => {
  const calls: { phase: string; limit: number; data: string }[] = [];
  let fail = true;
  const api = await setup(t, async (req, res) => {
    let body = "";
    for await (const c of req) body += c;
    const request = JSON.parse(body);
    const data = request.messages[1].content;
    const { split } = JSON.parse(data).context as AgentContext;
    const phase =
      split?.phase === "part"
        ? "part" + split.index
        : (split?.phase ?? "downstream");
    calls.push({
      phase,
      limit: request.max_tokens ?? request.max_completion_tokens,
      data,
    });
    if (phase === "plan")
      return reply(
        res,
        JSON.stringify({
          tasks: [
            { title: "登录", scope: "表单验证", dependsOn: [] },
            { title: "任务", scope: "任务列表", dependsOn: [1] },
          ],
        }),
        "stop",
        12,
      );
    if (phase === "part0")
      return reply(res, "摘要：登录 POST /login\n完整实现细节", "stop", 40);
    if (phase === "part1" && fail) {
      fail = false;
      return reply(res, "partial", "length", 1000);
    }
    reply(
      res,
      phase === "part1" ? "摘要：GET /tasks\n其他实现细节" : "验收",
      "stop",
      20,
    );
  });
  const job = {
    task: "看板",
    steps: [{ ...example.steps[1], maxOutputTokens: 1000 }, example.steps[3]],
    links: [{ source: "n2", target: "n4" }],
    execution: { splitLimit: 2, instructions: "采用 Vue 3" },
  };
  const first = await readRun(await api.request("runs", "POST", job));
  assert.equal(first.terminal.type, "failed");
  assert.equal(first.events.at(-1)?.code, "truncated");
  assert.deepEqual(
    first.events.map((e) => e.type),
    ["start", "split", "split", "error"],
  );
  const [record] = await api.history();
  assert.equal(record.checkpoint?.index?.entries.length, 0);
  await api.restart();
  const path = "runs/" + record.id;
  const replay = await readRun(
    await api.request(path + "/events?attempt=1&afterSeq=1"),
  );
  assert.deepEqual(replay.events, first.events.slice(1));
  const completion = await savedEvents(
    await api.request(path + "/resume", "POST", {
      attempt: 1,
      revision: record.checkpoint!.index!.revision,
      outputOverride: { nodeId: "n2", maxOutputTokens: 3000 },
    }),
  );
  assert.deepEqual(
    completion.map((e) => e.type),
    ["start", "split", "done", "start", "done", "finish"],
  );
  assert.deepEqual(
    calls.map((c) => c.phase),
    ["plan", "part0", "part1", "part1", "downstream"],
  );
  assert.deepEqual(
    calls.map((c) => c.limit),
    [1000, 1000, 1000, 3000, 4096],
  );
  assert.match(calls[3].data, /POST \/login/);
  assert.match(calls[4].data, /GET \/tasks/);
  assert.match(calls[4].data, /POST \/login/);
  assert.match(calls[2].data, /完整实现细节/);
  assert.deepEqual(
    JSON.parse(calls[3].data).context.split,
    JSON.parse(calls[2].data).context.split,
  );
  assert.doesNotMatch(calls[4].data, /实现细节/);
  const [saved] = await api.history();
  assert.deepEqual(
    saved.metrics?.nodes.map((n) => n.splitStage),
    ["plan", "part", "part", "part", undefined],
  );
  assert.equal(saved.metrics?.outputTokens, 1092);
  assert.equal(saved.checkpoint?.index?.entries.length, 2);
  assert.equal(saved.events.filter((e) => e.split?.phase === "part").length, 2);
  await api.restart();
  assert.deepEqual((await api.history())[0], saved);
  const index = saved.checkpoint!.index!;
  const fork = await savedEvents(
    await api.request(path + "/fork", "POST", {
      seq: index.entries[0].seq,
      revision: index.revision,
    }),
  );
  assert.equal(fork.filter((e) => e.type === "split").length, 3);
  assert.deepEqual(
    calls.slice(5).map((c) => c.phase),
    ["downstream"],
  );
});

test("queue test plan repairs a forward reference, survives repeated provider 503s and resumes after restart", async (t) => {
  captureFailures(t);
  let attempts = 0,
    plans = 0,
    produced = 0;
  const observed: unknown[] = [];
  const api = await setup(t, async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const { messages } = JSON.parse(raw);
    const { split, repair } = JSON.parse(messages[1].content).context;
    if (split.phase === "plan") {
      plans++;
      if (repair) observed.push(repair.issue);
      return reply(
        res,
        JSON.stringify({
          tasks: [
            { title: "规则", scope: "消息去重", dependsOn: [] },
            { title: "用例", scope: "重试", dependsOn: [repair ? 1 : 2] },
          ],
        }),
      );
    }
    if (split.index === 0) {
      produced++;
      return reply(res, "摘要：规则已定\n按租户和编号去重");
    }
    attempts++;
    observed.push(split.dependencies);
    if (attempts <= 2) {
      res.writeHead(503, {
        "Content-Type": "application/json",
        "Retry-After": "0.01",
      });
      res.end(JSON.stringify({ error: { message: "temporary" } }));
      return;
    }
    reply(res, "摘要：完成测试设计");
  });
  const job = {
    task: "队列消费",
    steps: [{ ...example.steps[0], role: "test", split: true }],
    links: [],
    execution: { splitLimit: 2, repairLimit: 1 },
  };
  const first = await readRun(await api.request("runs", "POST", job));
  assert.equal(first.terminal.type, "failed");
  assert.equal(first.events.filter((e) => e.type === "repair").length, 1);
  assert.match(String(observed[0]), /dependsOn.*之前/);
  assert.equal(attempts, 2);
  await api.restart();
  const route = "runs/" + first.terminal.runId;
  const events = await savedEvents(
    await api.request(route + "/resume", "POST", { attempt: 1 }),
  );
  assert.deepEqual([attempts, plans, produced], [3, 2, 1]);
  assert.deepEqual(observed[1], observed[2]);
  assert.deepEqual(observed[1], observed[3]);
  assert.match(JSON.stringify(observed[3]), /按租户和编号去重/);
  assert.deepEqual(
    await savedEvents(await api.request(route + "/events?attempt=2")),
    events,
  );
  assert.equal(attempts, 3);
});

test("split plan validation rejects invalid, duplicate or excessive tasks before any execution", async (t) => {
  const item = { title: "登录", scope: "表单" };
  const invalid = [
    "invalid",
    ...[
      [],
      [item, item],
      [{ ...item, dependsOn: [1] }],
      [item, { ...item, title: "B", dependsOn: [1, 1] }],
      [item, { ...item, title: "B", dependsOn: [3] }],
      [item, { ...item, title: "B", dependsOn: [0] }],
      [item, { ...item, title: "B", dependsOn: ["1"] }],
      [item, { ...item, title: "B" }, { ...item, title: "C" }],
      [{ ...item, tool: "run" }],
    ].map((tasks) => JSON.stringify({ tasks })),
  ];
  let calls = 0;
  const api = await setup(t, (_req, res) =>
    reply(res, invalid[calls++] ?? "unexpected"),
  );
  const job = {
    task: "测试",
    steps: [example.steps[2]],
    links: [],
    execution: { splitLimit: 2, repairLimit: 0 },
  };
  for (const splitLimit of [1, -1, 2.5]) {
    await assertApiError(
      await api.request("runs", "POST", { ...job, execution: { splitLimit } }),
      400,
    );
  }
  for (const _ of invalid) {
    const { terminal, events } = await readRun(
      await api.request("runs", "POST", job),
    );
    assert.equal(terminal.type, "failed");
    assert.equal(events.at(-1)?.code, "invalid_plan");
    assert.equal(events.length, 2);
  }
  assert.equal(calls, invalid.length);
});

test("workflow settings persist and apply to every model role, overriding the server timeout", async (t) => {
  const prompts: string[] = [];
  const api = await setup(
    t,
    async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      prompts.push(JSON.parse(body).messages[0].content);
      await new Promise((resolve) => setTimeout(resolve, 75));
      reply(res);
    },
    20,
  );
  const execution = {
    callSeconds: 240,
    runMinutes: 20,
    instructions: "使用 Vue 3，本轮只做登录",
  };
  const job = {
    task: "用户登录",
    execution,
    steps: example.steps.slice(0, 2),
    links: example.links.slice(0, 1),
  };
  for (const invalid of [
    { callSeconds: 0 },
    { callSeconds: 1801 },
    { runMinutes: 0 },
    { runMinutes: 1441 },
    { runMinutes: 1.1 },
    { instructions: 42 },
    { other: true },
  ]) {
    assert.equal(
      (await api.request("flow", "PUT", { ...job, execution: invalid })).status,
      400,
    );
  }
  assert.equal((await api.request("flow", "PUT", job)).status, 200);
  await api.restart();
  assert.deepEqual((await api.draft()).flow, job);
  await savedEvents(await api.request("runs", "POST", job));
  assert.equal(prompts.length, 2);
  for (const [i, prompt] of prompts.entries()) {
    assert.ok(prompt.includes(execution.instructions));
    assert.ok(prompt.includes(job.steps[i].prompt));
  }
  assert.deepEqual((await api.history())[0].flow.execution, execution);
});

test("output limits use role defaults, environment and per-node overrides on the same model", async (t) => {
  const sent: number[] = [];
  const handler: RequestListener = async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const data = JSON.parse(body);
    sent.push(data.max_tokens ?? data.max_completion_tokens);
    reply(
      res,
      data.messages[0].content.includes("联调验收")
        ? JSON.stringify({ passed: true, feedback: "ok" })
        : "ok",
    );
  };
  const api = await setup(t, handler);
  const job = structuredClone(feedbackFlow);
  delete job.steps[0].format;
  await savedEvents(await api.request("runs", "POST", job));
  assert.deepEqual(sent, [4096, 8192, 8192, 2048, 4096]);
  const custom = await setup(t, handler, undefined, {
    OPENAI_MAX_OUTPUT_TOKENS: "5500",
  });
  assert.equal(
    (await (await custom.request("models")).json()).defaultMaxOutputTokens,
    5500,
  );
  job.steps[1].maxOutputTokens = 3200;
  await savedEvents(await custom.request("runs", "POST", job));
  assert.deepEqual(sent.slice(5).sort(), [3200, 5500, 5500, 5500, 5500]);
  for (const limit of [-1, 0, 2.2, "42", null]) {
    await assertApiError(
      await custom.request("flow", "PUT", {
        ...flow,
        steps: [{ ...flow.steps[0], maxOutputTokens: limit }],
      }),
      400,
    );
  }
  await assertApiError(
    await custom.request("flow", "PUT", {
      ...flow,
      steps: [{ ...staticStep, maxOutputTokens: 2048 }],
    }),
    400,
  );
});

test("a resumed output budget applies only to the failed node, survives restart and keeps earlier hashes", async (t) => {
  const logs = captureFailures(t);
  const limits: number[] = [];
  const settings: unknown[] = [];
  const endpoint = await listen(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const data = JSON.parse(body);
    const limit = data.max_tokens ?? data.max_completion_tokens;
    limits.push(limit);
    settings.push([
      data.thinking?.type,
      data.messages[0].content.includes("最小前端示例"),
    ]);
    if (limits.length === 2 || limits.length === 3)
      return reply(res, "private fragment", "length", limit);
    reply(res, "result", "stop", 42);
  });
  t.after(() => endpoint.stop());
  const api = await setup(t);
  const name = "test";
  const created = await api.request("models", "POST", {
    name,
    model: "deepseek-flash",
    apiKey: "fixture-only",
    baseUrl: endpoint.url + "/v1",
    maxOutputTokens: 3000,
  });
  const profile = catalogSchema.parse(await created.json()).models[0];
  assert.equal(profile.maxOutputTokens, 3000);
  const job = {
    task: "test",
    steps: example.steps.slice(0, 3).map((s, i) => ({
      ...s,
      modelId: profile.id,
      ...(i === 1 ? { maxOutputTokens: 1600 } : {}),
    })),
    links: [
      { source: "n1", target: "n2" },
      { source: "n2", target: "n3" },
    ],
  };
  const { events, terminal } = await readRun(
    await api.request("runs", "POST", job),
  );
  assert.equal(terminal.type, "failed");
  assert.match(events.at(-1)!.text!, /已输出 1600 Token.*上限 1600 Token/);
  const [first] = await api.history();
  const route = "runs/" + first.id + "/resume";
  const params = { attempt: 1, revision: first.checkpoint!.index!.revision };
  const limit = (maxOutputTokens: number, nodeId = "n2") => ({
    outputOverride: { nodeId, maxOutputTokens },
  });
  await assertApiError(
    await api.request(route, "POST", { ...params, ...limit(0) }),
    400,
  );
  await assertApiError(
    await api.request(route, "POST", { ...params, ...limit(6000, "n1") }),
    409,
  );
  await assertApiError(
    await api.request(route, "POST", { ...params, ...limit(6000, "n3") }),
    409,
  );
  await assertApiError(
    await api.request(route, "POST", { ...params, ...limit(6000), flow: job }),
    400,
  );
  await assertApiError(await api.request(route, "POST", limit(6000)), 400);
  const second = await readRun(
    await api.request(route, "POST", {
      ...params,
      outputOverride: {
        nodeId: "n2",
        maxOutputTokens: 6000,
        disableThinking: true,
        conciseFrontend: true,
      },
    }),
  );
  assert.equal(second.terminal.type, "failed");
  await assertApiError(
    await api.request(route, "POST", { ...params, ...limit(8000) }),
    409,
  );
  await api.restart();
  const update = await api.request("models/" + profile.id, "PUT", {
    name,
    maxOutputTokens: 4600,
  });
  assert.equal(
    catalogSchema.parse(await update.json()).models[0].maxOutputTokens,
    4600,
  );
  const done = await savedEvents(
    await api.request(route, "POST", { attempt: 2 }),
  );
  assert.ok(!done.some((e) => e.id === "n1"));
  assert.deepEqual(limits, [3000, 1600, 6000, 6000, 4600]);
  assert.deepEqual(settings, [
    [undefined, false],
    [undefined, false],
    ["disabled", true],
    ["disabled", true],
    [undefined, false],
  ]);
  const [final] = await api.history();
  assert.equal(final.id, first.id);
  assert.deepEqual(final.flow, first.flow);
  assert.deepEqual(
    final.checkpoint?.index?.entries[0],
    first.checkpoint?.index?.entries[0],
  );
  assert.deepEqual(
    final.metrics?.nodes.map((n) => n.maxOutputTokens),
    limits,
  );
  assert.deepEqual(
    final.metrics?.nodes.map((n) => n.usage?.output),
    [42, 1600, 6000, 42, 42],
  );
  assert.doesNotMatch(
    JSON.stringify({ final, logs }),
    /fixture-only|private fragment/,
  );
});

test("ordinary resume reads the edited model limit; clearing the field restores role defaults", async (t) => {
  captureFailures(t);
  const limits: number[] = [];
  const provider = await listen(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const data = JSON.parse(raw);
    limits.push(data.max_tokens ?? data.max_completion_tokens);
    reply(res, "test", limits.length === 1 ? "length" : "stop");
  });
  t.after(() => provider.stop());
  const api = await setup(t);
  const name = "local";
  const response = await api.request("models", "POST", {
    name,
    model: "local",
    apiKey: "test-only",
    baseUrl: provider.url + "/v1",
    maxOutputTokens: 1500,
  });
  const profile = catalogSchema.parse(await response.json()).models[0];
  const job = { ...flow, steps: [{ ...flow.steps[0], modelId: profile.id }] };
  const { terminal } = await readRun(await api.request("runs", "POST", job));
  assert.equal(terminal.type, "failed");
  const path = "models/" + profile.id;
  await assertApiError(
    await api.request(path, "PUT", { name, maxOutputTokens: -1 }),
    400,
  );
  assert.equal(
    (await api.request(path, "PUT", { name, maxOutputTokens: 5000 })).status,
    200,
  );
  await savedEvents(
    await api.request("runs/" + terminal.runId + "/resume", "POST", {
      attempt: 1,
    }),
  );
  assert.equal((await api.request(path, "PUT", { name })).status, 200);
  await savedEvents(await api.request("runs", "POST", job));
  assert.deepEqual(limits, [1500, 5000, 4096]);
});

test("configured models persist separately, route parallel steps and isolate keys and costs", async (t) => {
  const api = await setup(t);
  const calls: string[] = [];
  const endpoints = await Promise.all(
    ["alpha", "beta"].map((model) =>
      listen(async (req, res) => {
        let raw = "";
        for await (const chunk of req) raw += chunk;
        calls.push(
          [
            model,
            req.url,
            JSON.parse(raw).model,
            req.headers.authorization,
          ].join(" "),
        );
        res.setHeader("Content-Type", "application/json");
        res.end(
          JSON.stringify({
            id: "local",
            object: "chat.completion",
            model,
            created: 1,
            choices: [
              {
                index: 0,
                message: { role: "assistant", content: "result " + model },
                finish_reason: "stop",
              },
            ],
            usage: {
              prompt_tokens: 100,
              completion_tokens: 50,
              total_tokens: 150,
            },
          }),
        );
      }),
    ),
  );
  t.after(async () => {
    for (const endpoint of endpoints) await endpoint.stop();
  });
  for (const [i, model] of ["alpha", "beta"].entries()) {
    const response = await api.request("models", "POST", {
      name: model,
      model,
      apiKey: "private-" + model,
      baseUrl: endpoints[i].url + "/v1/",
      inputRate: i + 1,
      outputRate: 2,
    });
    assert.equal(response.status, 201);
    assert.doesNotMatch(await response.text(), /private-|apiKey/);
  }
  const catalog = async () =>
    catalogSchema.parse(await (await api.request("models")).json()).models;
  const profiles = await catalog();
  const steps = example.steps
    .slice(0, 2)
    .map((step, i) => ({ ...step, modelId: profiles[i].id }));
  const job = { ...flow, steps };
  const path = "models/" + profiles[0].id;
  assert.equal((await api.request("flow", "PUT", job)).status, 200);
  await assertApiError(await api.request(path, "DELETE", {}), 409);
  await assertApiError(
    await api.request(path, "PUT", {
      name: "other",
      baseUrl: endpoints[1].url,
    }),
    400,
  );
  assert.equal(
    (
      await api.request(path, "PUT", {
        name: "renamed",
        inputRate: 1,
        outputRate: 2,
      })
    ).status,
    200,
  );
  await api.restart();
  assert.equal((await catalog())[0].name, "renamed");
  assert.deepEqual((await api.draft()).flow, job);
  const events = await savedEvents(await api.request("runs", "POST", job));
  assert.deepEqual(calls.sort(), [
    "alpha /v1/chat/completions alpha Bearer private-alpha",
    "beta /v1/chat/completions beta Bearer private-beta",
  ]);
  const [record] = await api.history();
  assert.equal(record.mode, "model");
  assert.equal(record.defaultMode, "demo");
  assert.deepEqual(record.metrics!.nodes.map((n) => n.model).sort(), [
    "alpha",
    "beta",
  ]);
  assert.equal(record.metrics!.estimatedUsd, 0.0005);
  assert.doesNotMatch(
    JSON.stringify([events, record, await api.draft()]),
    /private-|apiKey|baseUrl/,
  );
  const db = new DatabaseSync(api.database);
  try {
    for (const row of db.prepare("SELECT profile,secret FROM models").all()) {
      assert.doesNotMatch(String(row.profile), /private-|apiKey/);
      assert.ok(!Buffer.from(row.secret as Uint8Array).includes("private-"));
    }
  } finally {
    db.close();
  }
  await api.request("flow", "PUT", flow);
  assert.equal((await api.request(path, "DELETE", {})).status, 200);
  await assertApiError(await api.request("runs", "POST", job), 409);
  await assertApiError(await api.request("flow", "PUT", job), 409);
  assert.equal(calls.length, 2);
});

test("model profiles reject unsafe addresses, invalid settings, duplicates and static bindings", async (t) => {
  const api = await setup(t);
  const profile = {
    name: "test",
    model: "foo",
    apiKey: "private-test",
    baseUrl: "https://example.com/v1",
  };
  for (const baseUrl of [
    "http://example.com/v1",
    "file:///tmp/a",
    "https://user:pass@example.com",
    "https://example.com/?key=x",
    "https://example.com/#key",
  ]) {
    await assertApiError(
      await api.request("models", "POST", { ...profile, baseUrl }),
      400,
    );
  }
  for (const patch of [
    { apiKey: " " },
    { model: "" },
    { inputRate: -1 },
    { maxOutputTokens: 0 },
    { maxOutputTokens: 123.5 },
    { maxOutputTokens: "512" },
    { id: crypto.randomUUID() },
  ])
    await assertApiError(
      await api.request("models", "POST", { ...profile, ...patch }),
      400,
    );
  await assertApiError(
    await api.request("models", "POST", profile, {
      "Sec-Fetch-Site": "cross-site",
    }),
    403,
  );
  const result = await api.request("models", "POST", profile);
  const {
    models: [{ id }],
  } = catalogSchema.parse(await result.json());
  await assertApiError(await api.request("models", "POST", profile), 409);
  await assertApiError(
    await api.request("flow", "PUT", {
      ...flow,
      steps: [{ ...staticStep, modelId: id }],
    }),
    400,
  );
});

test("mixed review confirms source sharing, resumes with rotated credentials and routes patch to original profile", async (t) => {
  const logs = captureFailures(t);
  const api = await setup(t);
  const calls: string[] = [];
  const model = await listen(async (req, res) => {
    calls.push(String(req.headers.authorization));
    let body = "";
    for await (const part of req) body += part;
    const input = JSON.parse(JSON.parse(body).messages.at(-1).content);
    if (calls.length === 1) return reply(res, "bad");
    reply(
      res,
      JSON.stringify(
        input.target
          ? { ...input.target, replacement: "const n = 2;" }
          : { findings: [{ file: 1, start: 1, end: 1, note: "ok" }] },
      ),
    );
  });
  t.after(model.stop);
  const profile = {
    name: "configured",
    model: "sample",
    apiKey: "private-old",
    baseUrl: model.url + "/v1",
  };
  const {
    models: [{ id }],
  } = catalogSchema.parse(
    await (await api.request("models", "POST", profile)).json(),
  );
  const review = {
    files: [{ path: "demo.ts", text: "const n = 1;" }],
    allowModel: true,
  };
  const job = {
    ...flow,
    steps: [example.steps[0], { ...example.steps[1], modelId: id }],
    links: [example.links[0]],
    review,
  };
  await assertApiError(
    await api.request("runs", "POST", {
      ...job,
      review: { ...review, allowModel: false },
    }),
    403,
  );
  const { terminal } = await readRun(await api.request("runs", "POST", job));
  assert.equal(terminal.type, "failed");
  assert.equal(
    (
      await api.request("models/" + id, "PUT", {
        name: "rotated",
        apiKey: "private-new",
      })
    ).status,
    200,
  );
  await api.restart();
  const route = "runs/" + terminal.runId;
  await assertApiError(
    await api.request(route + "/resume", "POST", {
      review: { ...review, allowModel: false },
    }),
    403,
  );
  const resumed = await savedEvents(
    await api.request(route + "/resume", "POST", { review }),
  );
  assert.deepEqual(
    resumed.map((e) => e.id),
    ["n2", "n2", undefined],
  );
  const patch = {
    kind: "suggest",
    source: review.files[0],
    nodeId: "n2",
    citationIndex: 0,
    allowModel: true,
  };
  await assertApiError(
    await api.request(route + "/patch", "POST", {
      ...patch,
      allowModel: false,
    }),
    403,
  );
  assert.equal(
    (await api.request(route + "/patch", "POST", patch)).status,
    200,
  );
  assert.deepEqual(calls, [
    "Bearer private-old",
    "Bearer private-new",
    "Bearer private-new",
  ]);
  assert.doesNotMatch(JSON.stringify([logs, await api.history()]), /private-/);
});

test("400 rejects invalid drafts and runs without overwriting data", async (t) => {
  const api = await setup(t);
  assert.deepEqual(await api.draft(), { flow: example, mode: "demo" });
  const saved = await api.request("flow", "PUT", flow);
  assert.equal(saved.status, 200);
  assert.deepEqual(await saved.json(), { saved: true });
  const cycle = { ...flow, links: [{ source: "n1", target: "n1" }] };
  for (const [path, method] of [
    ["flow", "PUT"],
    ["runs", "POST"],
  ]) {
    for (const invalid of [{ ...flow, task: " " }, cycle]) {
      const response = await api.request(path, method, invalid);
      assert.equal(response.status, 400);
      assert.match(
        (await response.json()).error,
        invalid === cycle ? /循环/ : /需求/,
      );
    }
  }
  assert.deepEqual(await api.draft(), { flow, mode: "demo" });
  assert.deepEqual(await api.history(), []);
});

test("403 blocks foreign hosts, cross-site writes and non-JSON requests", async (t) => {
  const api = await setup(t);
  // Node fetch overrides Host, so exercise this guard with the HTTP client.
  const req = get(api.url + "/api/flow", {
    headers: { Host: "foreign.invalid" },
  });
  const [response] = await once(req, "response");
  response.resume();
  assert.equal(response.statusCode, 403);
  for (const headers of [
    { "Sec-Fetch-Site": "cross-site" },
    { "Content-Type": "text/plain" },
  ]) {
    assert.equal((await api.request("flow", "PUT", flow, headers)).status, 403);
    assert.equal(
      (await api.request("runs", "POST", flow, headers)).status,
      403,
    );
  }
  assert.deepEqual(await api.draft(), { flow: example, mode: "demo" });
  assert.deepEqual(await api.history(), []);
});

test("demo SSE follows dependencies and persists separately from the draft across restart", async (t) => {
  const api = await setup(t);
  assert.equal((await api.request("flow", "PUT", flow)).status, 200);
  const snapshot = {
    task: "different task",
    steps: example.steps.slice(0, 2),
    links: example.links.slice(0, 1),
  };
  const { events: stream, terminal } = await readRun(
    await api.request("runs", "POST", snapshot),
  );
  assert.equal(terminal.type, "saved");
  assert.deepEqual(
    stream.map((e) => [e.type, e.id]),
    [
      ["start", "n1"],
      ["done", "n1"],
      ["start", "n2"],
      ["done", "n2"],
      ["finish", undefined],
    ],
  );
  assert.match(stream[3].text!, /上游节点：n1/);
  await api.restart();
  assert.deepEqual(await api.draft(), { flow, mode: "demo" });
  const history = await api.history();
  assert.equal(history.length, 1);
  assert.deepEqual(history[0].flow, snapshot);
  assert.equal(history[0].mode, "demo");
  assert.equal(history[0].id, terminal.runId);
  assert.deepEqual(history[0].events, stream);
});

async function pendingModel(t: TestContext) {
  let pending: ServerResponse | undefined;
  const api = await setup(t, (req, res) => {
    req.resume();
    if (pending) reply(res);
    else pending = res;
  });
  assert.equal((await api.draft()).mode, "model");
  const first = await api.run();
  await t.waitFor(() => assert.ok(pending), { timeout: 5000 });
  assert.equal(pending!.req.url, "/v1/chat/completions");
  return { api, first, pending: pending! };
}
test("P4.4 submissions share one slot within an app but not between apps", async (t) => {
  const { api, first, pending } = await pendingModel(t);
  try {
    const other = await setup(t);
    for (const path of [
      "runs",
      "runs/invalid/fork",
      "runs/invalid/resume",
      "runs/invalid/approval",
    ]) {
      await assertApiError(await api.request(path, "POST", {}), 409);
    }
    await savedEvents(await other.run());
    assert.equal((await other.metrics()).runs.busyRejected, 0);
    assert.equal((await api.metrics()).runs.busyRejected, 4);
    assert.equal((await api.metrics()).runs.active, 1);
  } finally {
    reply(pending);
    await savedEvents(first);
  }
  assert.equal((await api.metrics()).runs.active, 0);
});
test("P3.5 metrics separate active attempts, busy submissions and completed SSE responses", async (t) => {
  const { api, first, pending } = await pendingModel(t);
  const active = await api.metrics();
  assert.equal(active.runs.active, 1);
  assert.equal(active.runs.started, 1);
  assert.equal(active.http.active, 1);
  assert.equal(active.runs.savedLatency.p95Ms, null);
  assert.equal(active.http.completed, 1);
  assert.equal((await api.request("health")).status, 200);
  assert.deepEqual((await api.metrics()).http, active.http);
  await assertApiError(await api.run(), 409);
  reply(pending, "private stub output", "stop", 25);
  await savedEvents(first);
  const metrics = await api.metrics();
  assert.equal(metrics.runs.active, 0);
  assert.equal(metrics.runs.started, 1);
  assert.equal(metrics.runs.saved, 1);
  assert.equal(metrics.runs.busyRejected, 1);
  assert.equal(metrics.runs.savedLatency.samples, 1);
  assert.ok(metrics.runs.savedLatency.p95Ms > 0);
  assert.equal(metrics.http.completed, 3);
  assert.equal(metrics.http.active, 0);
  assert.equal(metrics.http.streams, 1);
  assert.equal(metrics.http.clientErrors, 1);
  assert.equal(metrics.http.nonStreamLatency.samples, 2);
  assert.ok(metrics.process.uptimeSec >= 0 && metrics.process.rssBytes > 0);
  assert.equal(metrics.model.outputTokens, 25);
  assert.equal(metrics.model.estimatedUsd, null);
  assert.doesNotMatch(
    JSON.stringify(metrics),
    /local-only|private stub|API test|devflow-api-|127\.0\.0\.1/,
  );
  assert.ok(!JSON.stringify(metrics).includes(first.headers.get("x-run-id")!));
  await api.restart();
  const fresh = await api.metrics();
  assert.equal(fresh.runs.started, 0);
  assert.equal(fresh.model.requests, 0);
  assert.equal(fresh.http.completed, 0);
  assert.equal((await api.history()).length, 1);
});

test("P3.5 resume bills only new usage and logs safe per-attempt summaries", async (t) => {
  captureFailures(t);
  const logs: string[] = [];
  t.mock.method(console, "info", (line: string) => logs.push(line));
  let calls = 0;
  const api = await setup(
    t,
    (req, res) => {
      req.resume();
      if (++calls === 1) reply(res, "private partial", "length", 10);
      else reply(res, "private final", "stop", 40);
    },
    undefined,
    {
      DEVFLOW_LOG_RUNS: "1",
      OPENAI_INPUT_USD_PER_MTOK: "2",
      OPENAI_OUTPUT_USD_PER_MTOK: "6",
    },
  );
  const { terminal } = await readRun(await api.run());
  assert.equal(terminal.type, "failed");
  await savedEvents(
    await api.request("runs/" + terminal.runId + "/resume", "POST", {}),
  );
  const { runs, model } = await api.metrics();
  assert.equal(runs.started, 2);
  assert.equal(runs.attemptLatency.samples, 2);
  assert.equal(runs.savedLatency.samples, 1);
  assert.deepEqual(runs.failureCodes, { truncated: 1 });
  assert.equal(model.requests, 2);
  assert.equal(model.measuredResponses, 2);
  assert.equal(model.pricedResponses, 2);
  assert.equal(model.inputTokens, 200);
  assert.equal(model.outputTokens, 50);
  assert.ok(Math.abs(model.estimatedUsd - 0.0007) < 1e-10);
  assert.doesNotMatch(
    logs.join(" "),
    /local-only|private|API test|127\.0\.0\.1/,
  );
  assert.deepEqual(
    logs.map((line) => {
      const entry = JSON.parse(line);
      assert.equal(entry.event, "run.attempt_finished");
      assert.equal(entry.runId, terminal.runId);
      return [
        entry.attempt,
        entry.result,
        entry.requests,
        entry.inputTokens,
        entry.outputTokens,
      ];
    }),
    [
      [1, "truncated", 1, 100, 10],
      [2, "saved", 1, 100, 40],
    ],
  );
});

test("409 while model is pending, then releases busy and keeps only accepted runs in history", async (t) => {
  const { api, first, pending } = await pendingModel(t);
  assert.throws(
    () => createApp({ DEVFLOW_DATA_DIR: dirname(api.database) }),
    /locked/,
  );
  const conflict = await api.run();
  assert.equal(conflict.status, 409);
  assert.match((await conflict.json()).error, /运行/);
  assert.deepEqual(await api.history(), []);
  reply(pending, "first");
  const initial = await savedEvents(first);
  assert.deepEqual(initial, [
    { type: "start", id: "n1" },
    { type: "done", id: "n1", text: "first" },
    { type: "finish" },
  ]);
  const next = await savedEvents(await api.run());
  assert.equal(next[1].text, "local result");
  const history = await api.history();
  assert.deepEqual(
    history.map((run) => run.events),
    [next, initial],
  );
  assert.notEqual(history[0].id, history[1].id);
});

test("model failure emits error without finish, persists it and releases busy", async (t) => {
  const logs = captureFailures(t);
  let fail = true;
  const api = await setup(t, (req, res) => {
    req.resume();
    if (fail) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({ error: { message: "private provider details" } }),
      );
    } else reply(res);
  });
  const { events: failed, terminal } = await readRun(await api.run());
  assert.equal(terminal.type, "failed");
  assert.equal(terminal.stage, "execution");
  assert.equal(terminal.runId, (await api.history())[0].id);
  assert.equal(terminal.text, failed.at(-1)?.text);
  assert.deepEqual(failed, [
    { type: "start", id: "n1" },
    {
      type: "error",
      code: "unauthorized",
      nodeId: "n1",
      text: "模型鉴权失败（401），请检查 API 密钥",
    },
  ]);
  checkFailureLog(logs, terminal.runId, "unauthorized");
  fail = false;
  const success = await savedEvents(await api.run());
  assert.equal(success.at(-1)?.type, "finish");
  assert.deepEqual(
    (await api.history()).map((run) => run.events),
    [success, failed],
  );
});

test("disconnect keeps the model running and replay joins live delivery with no duplicates", async (t) => {
  const { api, first: response, pending } = await pendingModel(t);
  const id = response.headers.get("x-run-id");
  const path = "runs/" + id + "/events";
  const reader = response.body!.getReader();
  let frame = "";
  const decoder = new TextDecoder();
  while (!frame.includes("\n\n")) {
    const { value, done } = await reader.read();
    assert.equal(done, false);
    frame += decoder.decode(value, { stream: true });
  }
  assert.deepEqual(parseFrame(frame.trim()).event, { type: "start", id: "n1" });
  await reader.cancel();
  assert.equal((await (await api.request("runs/active")).json()).run.id, id);
  await assertApiError(await api.run(), 409);
  const tail = await api.request(path + "?afterSeq=1");
  const full = await api.request(path + "?afterSeq=0");
  reply(pending, "survived");
  const events = await savedEvents(full);
  assert.deepEqual(
    events.map((e) => e.type),
    ["start", "done", "finish"],
  );
  assert.deepEqual(await savedEvents(tail), events.slice(1));
  assert.equal((await api.history())[0].metrics?.requests, 1);
  await api.restart();
  assert.deepEqual(await savedEvents(await api.request(path)), events);
  const ack = await readRun(
    await api.request(path, "GET", undefined, { "Last-Event-ID": "3" }),
  );
  assert.deepEqual(ack, { events: [], terminal: { type: "saved", runId: id } });
  assert.equal((await api.request(path + "?afterSeq=4")).status, 204);
  for (const value of ["-1", "1.5", "5", "1&afterSeq=2", "1e10", ""])
    await assertApiError(await api.request(path + "?afterSeq=" + value), 400);
  await assertApiError(
    await api.request("runs/" + crypto.randomUUID() + "/events"),
    404,
  );
  await assertApiError(await api.request(path + "?attempt=2"), 404);
  await assertApiError(
    await api.request("runs/" + id + "/cancel", "POST", {}),
    409,
  );
  assert.equal((await (await api.request("runs/active")).json()).run, null);
});

test("explicit cancellation with no listeners persists an error, replay and manual resume stay isolated", async (t) => {
  const logs = captureFailures(t);
  const { api, first: response } = await pendingModel(t);
  const id = response.headers.get("x-run-id");
  const path = "runs/" + id;
  await response.body!.cancel();
  await assertApiError(await api.request("runs/bad/cancel", "POST", {}), 400);
  await assertApiError(
    await api.request("runs/" + crypto.randomUUID() + "/cancel", "POST", {}),
    404,
  );
  await assertApiError(
    await api.request(path + "/cancel", "POST", { attempt: 2 }),
    409,
  );
  await assertApiError(
    await api.request(
      path + "/cancel",
      "POST",
      {},
      { "sec-fetch-site": "cross-site" },
    ),
    403,
  );
  const cancel = await api.request(path + "/cancel", "POST", { attempt: 1 });
  assert.equal(cancel.status, 202);
  assert.deepEqual(await cancel.json(), { cancelling: true });
  await t.waitFor(async () => assert.equal((await api.history()).length, 1));
  assert.deepEqual((await api.history())[0].events, [
    { type: "start", id: "n1" },
    { type: "error", code: "cancelled", nodeId: "n1", text: "运行已取消" },
  ]);
  checkFailureLog(logs, (await api.history())[0].id, "cancelled");
  const [cancelled] = await api.history();
  const retry = await api.request(
    "runs/" + cancelled.id + "/resume",
    "POST",
    {},
  );
  assert.equal(retry.headers.get("x-after-seq"), "3");
  const retried = await savedEvents(retry);
  const replay = await readRun(
    await api.request(path + "/events?attempt=1&afterSeq=1"),
  );
  assert.equal(replay.terminal.type, "failed");
  assert.deepEqual(replay.events, cancelled.events.slice(1));
  assert.deepEqual(
    await savedEvents(await api.request(path + "/events?attempt=2&afterSeq=3")),
    retried,
  );
  assert.equal((await api.history())[0].checkpoint?.attempt, 2);
  const { runs, http, model } = await api.metrics();
  assert.equal(runs.started, 2);
  assert.equal(runs.cancelled, 1);
  assert.equal(runs.saved, 1);
  assert.equal(runs.failed, 0);
  assert.equal(runs.busyRejected, 0);
  assert.equal(http.disconnected, 1);
  assert.equal(model.requests, 2);
  assert.equal((await savedEvents(await api.run())).at(-1)?.type, "finish");
});

test("history uses stable newest-first cursors across inserts and draft updates", async (t) => {
  const api = await setup(t, (req, res) => {
    req.resume();
    reply(res);
  });
  const tasks = Array.from({ length: 11 }, (_, i) => "snapshot " + i);
  for (const task of tasks) {
    const stream = await savedEvents(
      await api.request("runs", "POST", { ...flow, task }),
    );
    assert.equal(stream.at(-1)?.type, "finish");
  }
  const first = await api.request("runs");
  const runs: Run[] = await first.json();
  assert.deepEqual(
    runs.map((run) => run.flow.task),
    tasks.slice(1).reverse(),
  );
  const cursor = first.headers.get("X-Next-Cursor");
  assert.equal(cursor, runs.at(-1)?.id);
  await savedEvents(await api.run());
  await api.request("flow", "PUT", flow);
  await api.restart();
  const older = await api.request("runs?before=" + cursor);
  assert.equal(older.status, 200);
  assert.equal(older.headers.get("X-Next-Cursor"), null);
  const last: Run[] = await older.json();
  assert.deepEqual(
    last.map((run) => run.flow.task),
    [tasks[0]],
  );
  for (const invalid of [
    "draft",
    "",
    crypto.randomUUID(),
    cursor + "&before=" + cursor,
  ]) {
    await assertApiError(await api.request("runs?before=" + invalid), 400);
  }
});

test("P3.5 initial checkpoint failure records HTTP 500 and releases the slot", async (t) => {
  const api = await setup(t);
  const db = new DatabaseSync(api.database);
  try {
    db.exec(`CREATE TRIGGER reject_checkpoint BEFORE INSERT ON checkpoints
      BEGIN SELECT RAISE(ABORT, 'private checkpoint error'); END;`);
    await assertApiError(await api.run(), 500);
    const { runs, http } = await api.metrics();
    assert.equal(runs.active, 0);
    assert.equal(runs.started, 1);
    assert.equal(runs.failed, 1);
    assert.deepEqual(runs.failureCodes, { checkpoint_failed: 1 });
    assert.equal(http.serverErrors, 1);
    assert.equal(http.streams, 0);
    db.exec("DROP TRIGGER reject_checkpoint");
    await savedEvents(await api.run());
    assert.equal((await api.metrics()).runs.saved, 1);
  } finally {
    db.close();
  }
});

test("SQLite write failure sends failed, logs safe metadata and releases busy", async (t) => {
  const api = await setup(t, (req, res) => {
    req.resume();
    reply(res, "sensitive model output");
  });
  const logs: string[] = [];
  t.mock.method(console, "error", (line: string) => logs.push(line));
  const db = new DatabaseSync(api.database);
  try {
    db.exec(`CREATE TRIGGER reject_run BEFORE INSERT ON docs WHEN NEW.id != 'draft'
      BEGIN SELECT RAISE(ABORT, 'private database detail'); END;`);
    const { events, terminal } = await readRun(await api.run());
    assert.deepEqual(
      events.map((e) => e.type),
      ["start", "done", "finish"],
    );
    assert.equal(terminal.type, "failed");
    assert.equal(terminal.stage, "persistence");
    const snapshot = await api.metrics();
    assert.equal(snapshot.runs.failed, 1);
    assert.equal(snapshot.runs.saved, 0);
    assert.deepEqual(snapshot.runs.failureCodes, { persistence_failed: 1 });
    const replay = await readRun(
      await api.request("runs/" + terminal.runId + "/events?afterSeq=3"),
    );
    assert.deepEqual(replay, { events: [], terminal });
    await assertApiError(
      await api.request("runs/" + terminal.runId + "/resume", "POST", {}),
      409,
    );
    assert.deepEqual(
      await readRun(
        await api.request("runs/" + terminal.runId + "/events?afterSeq=3"),
      ),
      replay,
      "Rejected resume must keep the failed persistence acknowledgement",
    );
    assert.match(terminal.text, /保存失败/);
    assert.doesNotMatch(terminal.text, /private database detail/);
    assert.deepEqual(await api.history(), []);
    assert.equal(logs.length, 1);
    const log = JSON.parse(logs[0]);
    assert.equal(log.event, "run.save_failed");
    assert.equal(log.runId, terminal.runId);
    assert.equal(log.code, "ERR_SQLITE_ERROR");
    assert.equal(typeof log.sqliteCode, "number");
    assert.doesNotMatch(
      logs[0],
      /API test|sensitive model output|private database detail|local-only/,
    );
    db.exec("DROP TRIGGER reject_run");
    await api.restart();
    const [interrupted] = await api.history();
    assert.equal(interrupted.events.at(-1)?.code, "interrupted");
    const resumed = await savedEvents(
      await api.request("runs/" + interrupted.id + "/resume", "POST", {}),
    );
    assert.deepEqual(resumed, [{ type: "finish" }]);
  } finally {
    db.close();
  }
  await savedEvents(await api.run());
  assert.equal((await api.history()).length, 2);
});

function captureFailures(t: TestContext) {
  const logs: string[] = [];
  t.mock.method(console, "error", (line: string) => logs.push(line));
  return logs;
}

function checkFailureLog(logs: string[], runId: string, code: string) {
  assert.equal(logs.length, 1);
  assert.deepEqual(JSON.parse(logs[0]), {
    level: code === "cancelled" ? "info" : "error",
    event: "run.execution_failed",
    mode: "model",
    nodeId: "n1",
    runId,
    code,
  });
}

for (const [code, message] of [
  ["rate_limited", /429/],
  ["empty_response", /有效文本/],
  ["truncated", /长度上限/],
  ["timeout", /超时/],
  ["execution_failed", /执行失败/],
] as const) {
  test(`model ${code} stops downstream work and records safe diagnostics`, async (t) => {
    const logs = captureFailures(t);
    let contacted = false;
    const api = await setup(
      t,
      (req, res) => {
        contacted = true;
        req.resume();
        if (code === "timeout") return;
        if (code === "empty_response") return reply(res, "   ");
        if (code === "truncated")
          return reply(res, "private partial output", "length");
        res.writeHead(code === "rate_limited" ? 429 : 400, {
          "Content-Type": "application/json",
          "Retry-After": "0",
        });
        res.end(
          JSON.stringify({ error: { message: "private provider details" } }),
        );
      },
      code === "timeout" ? 500 : undefined,
    );
    const snapshot = {
      task: "private task",
      steps: example.steps.slice(0, 2),
      links: example.links.slice(0, 1),
    };
    const { events, terminal } = await readRun(
      await api.request("runs", "POST", snapshot),
    );
    assert.ok(contacted);
    assert.equal(terminal.type, "failed");
    assert.equal(terminal.stage, "execution");
    assert.match(terminal.text, message);
    const stats = await api.metrics();
    assert.equal(stats.runs.failed, 1);
    assert.deepEqual(stats.runs.failureCodes, { [code]: 1 });
    assert.doesNotMatch(JSON.stringify(stats), /private|local-only/);
    if (code === "truncated")
      assert.match(terminal.text, /未报告输出用量.*4096 Token/);
    assert.deepEqual(events, [
      { type: "start", id: "n1" },
      { type: "error", code, nodeId: "n1", text: terminal.text },
    ]);
    assert.doesNotMatch(
      JSON.stringify({ events, terminal }),
      /private|local-only/,
    );
    checkFailureLog(logs, terminal.runId, code);
    const [record] = await api.history();
    assert.equal(record.id, terminal.runId);
    assert.deepEqual(record.events, events);
  });
}

test("model returning no choices is classified as an empty response at the failing node", async (t) => {
  const logs = captureFailures(t);
  let calls = 0;
  const api = await setup(t, (req, res) => {
    req.resume();
    if (++calls === 1) return reply(res);
    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify({
        id: "local",
        model: "local",
        object: "chat.completion",
        created: 1,
        choices: [],
      }),
    );
  });
  const { events, terminal } = await readRun(
    await api.request("runs", "POST", {
      ...flow,
      steps: example.steps.slice(0, 2),
      links: example.links.slice(0, 1),
    }),
  );
  assert.equal(terminal.type, "failed");
  assert.equal(events.at(-1)?.code, "empty_response");
  assert.equal(events.at(-1)?.nodeId, "n2");
  assert.equal(JSON.parse(logs[0]).nodeId, "n2");
});

async function assertApiError(response: Response, status: number) {
  assert.equal(response.status, status);
  assert.match(
    response.headers.get("content-type") ?? "",
    /^application\/json/,
  );
  const body = await response.json();
  assert.deepEqual(Object.keys(body), ["error"]);
  assert.equal(typeof body.error, "string");
  assert.doesNotMatch(body.error, /private|SQLITE|<html>/);
}

test("API errors use JSON for invalid requests, missing routes and parser failures", async (t) => {
  const api = await setup(t);
  await assertApiError(await api.request("unknown"), 404);
  await assertApiError(
    await api.request("flow", "PUT", flow, { "Sec-Fetch-Site": "cross-site" }),
    403,
  );
  await assertApiError(
    await api.request("flow", "PUT", { task: "x".repeat(270000) }),
    413,
  );
  await assertApiError(
    await fetch(api.url + "/api/runs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: '{"private":',
    }),
    400,
  );
  assert.deepEqual(await api.history(), []);
});

test("unversioned SQLite documents remain readable and new writes use v1", async (t) => {
  const api = await setup(t, (req, res) => {
    req.resume();
    reply(res);
  });
  await api.request("flow", "PUT", flow);
  await savedEvents(await api.run());
  const [latest] = await api.history();
  const old = { ...latest, id: crypto.randomUUID() };
  const db = new DatabaseSync(api.database);
  try {
    const get = db.prepare("SELECT body FROM docs WHERE id=?");
    for (const [id, data] of [
      ["draft", flow],
      [latest.id, latest],
    ] as const) {
      assert.deepEqual(JSON.parse(String(get.get(id)?.body)), {
        version: 1,
        data,
      });
    }
    const put = db.prepare("INSERT OR REPLACE INTO docs VALUES (?,?)");
    put.run("draft", JSON.stringify(example));
    put.run(old.id, JSON.stringify(old));
    await api.restart();
    assert.deepEqual(await api.draft(), { flow: example, mode: "model" });
    assert.deepEqual(await api.history(), [old, latest]);
    assert.equal((await api.request("flow", "PUT", flow)).status, 200);
    assert.deepEqual(JSON.parse(String(get.get("draft")?.body)), {
      version: 1,
      data: flow,
    });
    const unsupported = JSON.stringify({ version: 99, data: "private" });
    put.run("draft", unsupported);
    await assertApiError(await api.request("flow"), 500);
    await assertApiError(await api.request("flow", "PUT", flow), 500);
    assert.equal(get.get("draft")?.body, unsupported);
    put.run(old.id, "private bad JSON");
    await assertApiError(await api.request("runs"), 500);
  } finally {
    db.close();
  }
});

const source = {
  path: "src/example.ts",
  text: "// private source marker\r\n// TODO: verify input\r\nreturn 2;",
};

test("patch API uses durable review citations, requires fresh consent and only sends the referenced file", async (t) => {
  const logs = captureFailures(t);
  const file = {
    path: "src/value.ts",
    text: "// input\nexport const count = 1;\n",
  };
  const other = { path: "src/other.ts", text: "// unrelated private marker" };
  const calls: string[] = [];
  let response = "good";
  const api = await setup(t, async (req, res) => {
    let body = "";
    for await (const part of req) body += part;
    calls.push(body);
    const input = JSON.parse(JSON.parse(body).messages.at(-1).content);
    if (!input.target)
      return reply(
        res,
        JSON.stringify({
          findings: [
            { file: 1, start: 1, end: 1, note: "检查注释" },
            { file: 1, start: 2, end: 2, note: "将初始值改为零" },
          ],
        }),
      );
    const edit = { ...input.target, replacement: "export const count = 0;" };
    if (response === "bad digest") edit.digest = "0".repeat(64);
    if (response === "bad path") edit.path = other.path;
    if (response === "bad range") edit.start = 1;
    if (response === "bad syntax") edit.replacement = "const = ;";
    if (response === "malformed") return reply(res, "private raw reply");
    if (response === "none") return reply(res, "null");
    if (response === "truncated")
      return reply(res, "private partial output", "length");
    reply(res, JSON.stringify(edit));
  });
  const { terminal } = await readRun(
    await api.request("runs", "POST", {
      ...flow,
      review: { files: [file, other], allowModel: true },
    }),
  );
  assert.equal(terminal.type, "saved");
  const before = await api.history();
  await api.restart();
  const path = "runs/" + terminal.runId + "/patch";
  const target = { nodeId: "n1", citationIndex: 1, source: file };
  const request = { ...target, kind: "suggest", allowModel: true };
  const send = (body: unknown) => api.request(path, "POST", body);
  await assertApiError(
    await api.request(path, "POST", request, {
      "Sec-Fetch-Site": "cross-site",
    }),
    403,
  );
  await assertApiError(await send({ ...request, allowModel: false }), 403);
  await assertApiError(await send({ ...request, source: other }), 409);
  await assertApiError(
    await send({ ...request, source: { ...file, text: file.text + " " } }),
    409,
  );
  await assertApiError(
    await send({ ...request, source: { ...file, path: "../bad.ts" } }),
    400,
  );
  await assertApiError(await send({ ...request, citationIndex: 2 }), 404);
  await assertApiError(await send({ ...request, nodeId: "n9" }), 404);
  await assertApiError(await send({ ...request, digest: "0".repeat(64) }), 400);
  const manual = await send({
    ...target,
    kind: "manual",
    replacement: "export const count = 42;",
  });
  assert.equal(manual.status, 200);
  assert.equal(verifiedPatchSchema.parse(await manual.json()).origin, "manual");
  assert.equal(calls.length, 1);
  const suggested = await send(request);
  assert.equal(suggested.status, 200);
  const result = verifiedPatchSchema.parse(await suggested.json());
  assert.equal(result.edit.digest, before[0].events[1].citations![1].digest);
  assert.equal(result.origin, "model");
  assert.match(result.diff, /\+export const count = 0;/);
  assert.equal(result.syntax, "passed");
  assert.match(calls[1], /将初始值改为零/);
  assert.doesNotMatch(calls[1], /unrelated private marker|src\/other.ts/);
  for (response of [
    "bad digest",
    "bad path",
    "bad range",
    "bad syntax",
    "malformed",
    "none",
    "truncated",
  ]) {
    await assertApiError(
      await send(request),
      response === "truncated" ? 502 : 422,
    );
  }
  assert.equal(logs.length, 1);
  assert.equal(JSON.parse(logs[0]).event, "patch.model_failed");
  assert.doesNotMatch(logs[0], /private|local-only|count/);
  assert.deepEqual(await api.history(), before);
});

test("patch API supports local suggestions and rejects ordinary or incomplete runs", async (t) => {
  const api = await setup(t);
  const file = {
    path: "demo.ts",
    text: "console.log('debug');\nexport const n=1;\n",
  };
  const send = (id: string) =>
    api.request("runs/" + id + "/patch", "POST", {
      kind: "suggest",
      nodeId: "n1",
      citationIndex: 0,
      source: file,
      allowModel: false,
    });
  const { terminal } = await readRun(
    await api.request("runs", "POST", {
      ...flow,
      review: { files: [file], allowModel: false },
    }),
  );
  const result = verifiedPatchSchema.parse(
    await (await send(terminal.runId)).json(),
  );
  assert.equal(result.origin, "demo");
  assert.equal(result.edit.replacement, "");
  await assertApiError(await send(crypto.randomUUID()), 404);
  const ordinary = await readRun(await api.run());
  await assertApiError(await send(ordinary.terminal.runId), 404);
  captureFailures(t);
  const pending = await api.run();
  const id = pending.headers.get("x-run-id")!;
  await api.request("runs/" + id + "/cancel", "POST", { attempt: 1 });
  await readRun(pending);
  await assertApiError(await send(id), 409);
});

const serial = {
  ...example,
  steps: example.steps.slice(0, 3),
  links: [
    { source: "n1", target: "n2" },
    { source: "n2", target: "n3" },
  ],
};

test("manual resume retries only n3 across restarts, keeps one log and rejects stale attempts", async (t) => {
  captureFailures(t);
  const inputs: { task: string; upstream: Record<string, string> }[] = [];
  const api = await setup(t, async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    inputs.push(JSON.parse(JSON.parse(body).messages.at(-1).content));
    reply(res, [3, 4].includes(inputs.length) ? "" : "answer " + inputs.length);
  });
  const first = await readRun(await api.request("runs", "POST", serial));
  assert.equal(first.terminal.type, "failed");
  assert.equal(first.events.at(-1)?.nodeId, "n3");
  const id = first.terminal.runId;
  const resume = (body: unknown) =>
    api.request("runs/" + id + "/resume", "POST", body);
  await api.request("flow", "PUT", flow);
  await api.restart();
  await assertApiError(await api.request("runs/draft/resume", "POST", {}), 400);
  await assertApiError(
    await api.request("runs/" + crypto.randomUUID() + "/resume", "POST", {}),
    404,
  );
  await assertApiError(await resume({ flow }), 400);
  await assertApiError(
    await resume({ review: { files: [source], allowModel: true } }),
    409,
  );
  const second = await readRun(await resume({ attempt: 1 }));
  assert.equal(second.terminal.type, "failed");
  await assertApiError(await resume({ attempt: 1 }), 409);
  const third = await readRun(await resume({ attempt: 2 }));
  assert.deepEqual(third.terminal, { type: "saved", runId: id });
  assert.deepEqual(
    third.events.map((e) => e.id),
    ["n3", "n3", undefined],
  );
  await assertApiError(await resume({}), 409);
  assert.deepEqual(
    inputs.map((input) => input.upstream),
    [{}, { n1: "answer 1" }, ...Array(3).fill({ n2: "answer 2" })],
  );
  assert.ok(inputs.every((input) => input.task === serial.task));
  const history = await api.history();
  assert.equal(history.length, 1);
  assert.deepEqual(history[0].events, [
    ...first.events,
    ...second.events,
    ...third.events,
  ]);
  assert.equal(history[0].metrics?.requests, 5);
  assert.equal(history[0].checkpoint?.attempt, 3);
  assert.deepEqual((await api.draft()).flow, flow);
});

test("legacy failures and different execution modes cannot be resumed", async (t) => {
  const api = await setup(t);
  const db = new DatabaseSync(api.database);
  try {
    const put = db.prepare("INSERT INTO docs VALUES (?,?)");
    for (const record of [
      { mode: "demo" },
      { mode: "model", checkpoint: { attempt: 1 } },
    ]) {
      const id = crypto.randomUUID();
      put.run(
        id,
        JSON.stringify({
          id,
          created: Date.now(),
          flow,
          events: [{ type: "error", text: "failed" }],
          ...record,
        }),
      );
      await assertApiError(
        await api.request("runs/" + id + "/resume", "POST", {}),
        409,
      );
    }
    assert.equal((await api.history()).length, 2);
  } finally {
    db.close();
  }
});

test("parallel cancellation counts the dispatched sibling request without guessing its usage", async (t) => {
  captureFailures(t);
  const responses = new Map<string, ServerResponse>();
  const api = await setup(t, async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const prompt = JSON.parse(body).messages[0].content;
    const id = example.steps.find((s) => prompt.includes(s.prompt))!.id;
    if (id === "n1") return reply(res, "contract", "stop", 10);
    responses.set(id, res);
    if (responses.size === 2)
      reply(responses.get("n2")!, "partial", "length", 12);
    // n3 has reached the provider but never sends a response.
  });
  const run = await readRun(await api.request("runs", "POST", example));
  assert.equal(run.terminal.type, "failed");
  assert.equal(run.events.at(-1)?.code, "truncated");
  assert.equal(run.events.at(-1)?.nodeId, "n2");
  assert.equal(responses.size, 2);
  const [saved] = await api.history();
  assert.equal(saved.metrics?.requests, 3);
  assert.equal(saved.metrics?.measuredResponses, 2);
  assert.equal(saved.metrics?.outputTokens, 22);
  assert.equal(saved.metrics?.retries, 0);
  const interrupted =
    saved.metrics?.nodes.filter((n) => n.nodeId === "n3") ?? [];
  assert.equal(interrupted.length, 1);
  assert.equal(interrupted[0].outcome, "error");
  assert.equal(interrupted[0].usage, undefined);
  assert.equal(saved.checkpoint?.index?.entries.length, 1);
});

test("parallel success commits before sibling failure and is reused at the join", async (t) => {
  captureFailures(t);
  const calls: Record<string, number> = {};
  let fail: ServerResponse | undefined;
  let retry: ServerResponse | undefined;
  let joined: unknown;
  const api = await setup(t, async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const messages = JSON.parse(body).messages;
    const id = example.steps.find((s) =>
      messages[0].content.includes(s.prompt),
    )!.id;
    calls[id] = (calls[id] ?? 0) + 1;
    if (id === "n3") {
      if (calls[id] === 1) fail = res;
      else retry = res;
      return;
    }
    if (id === "n4") joined = JSON.parse(messages.at(-1).content).upstream;
    reply(res, "result " + id);
  });
  const first = await api.request("runs", "POST", example);
  const db = new DatabaseSync(api.database);
  try {
    const query = db.prepare("SELECT seq, body FROM checkpoints");
    await t.waitFor(
      () => {
        assert.ok(fail);
        const row = query.get()!;
        const snapshot: Run = JSON.parse(String(row.body)).data;
        assert.equal(row.seq, snapshot.events.length);
        assert.ok(
          snapshot.events.some((e) => e.type === "done" && e.id === "n2"),
        );
      },
      { timeout: 5000 },
    );
    reply(fail!, "");
    const { terminal } = await readRun(first);
    assert.equal(terminal.type, "failed");
    assert.equal(query.get(), undefined);
    const resume = () =>
      api.request("runs/" + terminal.runId + "/resume", "POST", {});
    const next = await resume();
    await t.waitFor(() => assert.ok(retry), { timeout: 5000 });
    await assertApiError(await resume(), 409);
    await assertApiError(await api.run(), 409);
    reply(retry!, "recovered");
    const events = await savedEvents(next);
    assert.deepEqual(
      events.filter((e) => e.type === "start").map((e) => e.id),
      ["n3", "n4"],
    );
    assert.deepEqual(calls, { n1: 1, n2: 1, n3: 2, n4: 1 });
    assert.deepEqual(joined, { n2: "result n2", n3: "recovered" });
    assert.equal(query.get(), undefined);
  } finally {
    db.close();
  }
});

test("review resume requires matching input and renewed consent and preserves committed citations", async (t) => {
  captureFailures(t);
  let calls = 0;
  const api = await setup(t, (req, res) => {
    req.resume();
    reply(
      res,
      ++calls === 2
        ? "bad"
        : JSON.stringify({
            findings: [{ file: 1, start: 2, end: 2, note: "note" }],
          }),
    );
  });
  const review = { files: [source], allowModel: true };
  const first = await readRun(
    await api.request("runs", "POST", { ...serial, review }),
  );
  assert.equal(first.terminal.type, "failed");
  const send = (input: unknown) =>
    api.request("runs/" + first.terminal.runId + "/resume", "POST", input);
  await api.restart();
  await assertApiError(await send({}), 409);
  await assertApiError(
    await send({ review: { ...review, allowModel: false } }),
    403,
  );
  for (const different of [
    { ...source, text: "changed" },
    { ...source, path: "other.ts" },
  ]) {
    await assertApiError(
      await send({ review: { ...review, files: [different] } }),
      409,
    );
  }
  assert.equal(calls, 2);
  await savedEvents(await send({ review }));
  assert.equal(calls, 4);
  const [record] = await api.history();
  assert.deepEqual(record.events[1].citations, first.events[1].citations);
  assert.ok(record.events[1].citations?.length);
  assert.doesNotMatch(JSON.stringify(record), /private source marker/);
});

test("a rejected checkpoint cannot publish done or unlock a child", async (t) => {
  captureFailures(t);
  let calls = 0;
  const api = await setup(t, (req, res) => {
    req.resume();
    reply(res, "output " + ++calls);
  });
  const db = new DatabaseSync(api.database);
  try {
    db.exec(`CREATE TRIGGER fail_checkpoint BEFORE UPDATE ON checkpoints WHEN NEW.seq=2
    BEGIN SELECT RAISE(ABORT,'private'); END;`);
    const { events, terminal } = await readRun(
      await api.request("runs", "POST", serial),
    );
    assert.equal(terminal.type, "failed");
    assert.deepEqual(
      events.map((e) => e.type),
      ["start", "error"],
    );
    assert.equal(events.at(-1)?.code, "checkpoint_failed");
    assert.equal(calls, 1);
    db.exec("DROP TRIGGER fail_checkpoint");
    const resumed = await savedEvents(
      await api.request("runs/" + terminal.runId + "/resume", "POST", {}),
    );
    assert.equal(resumed[0].id, "n1");
    assert.equal(calls, 4);
  } finally {
    db.close();
  }
});

test("read-only demo verifies line numbers and keeps source out of stored documents", async (t) => {
  const api = await setup(t);
  const request = { ...flow, review: { files: [source], allowModel: false } };
  assert.equal((await api.request("flow", "PUT", request)).status, 200);
  const events = await savedEvents(await api.request("runs", "POST", request));
  const done = events.find((e) => e.type === "done")!;
  assert.match(done.text!, /src\/example.ts:L2/);
  const [citation] = done.citations!;
  assert.equal(citation.start, 2);
  assert.equal(citation.end, 2);
  assert.match(citation.digest, /^[0-9a-f]{64}$/);
  await api.restart();
  assert.deepEqual((await api.history())[0].events, events);
  const db = new DatabaseSync(api.database);
  try {
    assert.doesNotMatch(
      JSON.stringify(db.prepare("SELECT body FROM docs").all()),
      /private source marker/,
    );
  } finally {
    db.close();
  }
});

test("review input rejects unapproved model access, unsafe paths and oversized or sensitive content", async (t) => {
  let calls = 0;
  const api = await setup(t, (req, res) => {
    calls++;
    req.resume();
    reply(res);
  });
  const send = (files: unknown[], allowModel = true) =>
    api.request("runs", "POST", { ...flow, review: { files, allowModel } });
  await assertApiError(await send([source], false), 403);
  for (const path of [
    "../outside.ts",
    "/etc/demo.ts",
    "x\\demo.ts",
    "C:/demo.ts",
    "node_modules/app.js",
    ".env",
    ".git/file.md",
    "vendor/notes.ts",
    "secrets.ts",
    "dist/bundle.js",
    "file.exe",
  ]) {
    await assertApiError(await send([{ ...source, path }]), 400);
  }
  for (const text of [
    "\x00binary",
    "token='abcdef123456'",
    "x".repeat(24577),
    "line\n".repeat(801),
  ]) {
    await assertApiError(await send([{ ...source, text }]), 400);
  }
  await assertApiError(await send([source, source]), 400);
  await assertApiError(await send([]), 400);
  await assertApiError(
    await send(
      Array.from({ length: 9 }, (_, i) => ({ ...source, path: i + ".ts" })),
    ),
    400,
  );
  await assertApiError(
    await send(
      Array.from({ length: 3 }, (_, i) => ({
        path: i + ".ts",
        text: "x".repeat(18000),
      })),
    ),
    400,
  );
  assert.equal(calls, 0);
  assert.deepEqual(await api.history(), []);
});

test("local fake model receives numbered lines and invalid references stop downstream work", async (t) => {
  const logs = captureFailures(t);
  const inputs: string[] = [];
  let end = 3;
  const api = await setup(t, async (req, res) => {
    let input = "";
    for await (const chunk of req) input += chunk;
    inputs.push(input);
    reply(
      res,
      JSON.stringify({
        findings: [{ file: 1, start: 2, end, note: "核对边界条件" }],
      }),
    );
  });
  const run = () =>
    api.request("runs", "POST", {
      ...flow,
      steps: example.steps.slice(0, 2),
      links: example.links.slice(0, 1),
      review: { files: [source], allowModel: true },
    });
  const events = await savedEvents(await run());
  assert.equal((await api.history())[0].metrics?.measuredResponses, 0);
  assert.equal((await api.history())[0].metrics?.estimatedUsd, undefined);
  assert.deepEqual(
    (await api.history())[0].metrics?.nodes.map((node) => [
      node.jsonCompliant,
      node.citationsValid,
    ]),
    [
      [true, true],
      [true, true],
    ],
  );
  const message = JSON.parse(JSON.parse(inputs[0]).messages.at(-1).content);
  assert.deepEqual(message.files[0].lines[1], [2, "// TODO: verify input"]);
  assert.equal(message.files[0].path, source.path);
  assert.match(
    JSON.parse(JSON.parse(inputs[1]).messages.at(-1).content).upstream.n1,
    /src\/example.ts:L2-L3/,
  );
  assert.equal(events[1].citations?.[0].end, 3);
  end = 900;
  const { events: failed, terminal } = await readRun(await run());
  assert.equal(terminal.type, "failed");
  assert.equal(failed.at(-1)?.code, "invalid_citation");
  assert.equal(inputs.length, 3);
  checkFailureLog(logs, terminal.runId, "invalid_citation");
  const failureMetrics = (await api.history())[0].metrics;
  assert.equal(failureMetrics?.nodes[0].jsonCompliant, true);
  assert.equal(failureMetrics.nodes[0].citationsValid, false);
  assert.doesNotMatch(
    JSON.stringify(await api.history()),
    /private source marker/,
  );
});

test("static review stays local, requires consent for downstream calls and survives restart", async (t) => {
  captureFailures(t);
  const inputs: string[] = [];
  const api = await setup(t, async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    inputs.push(body);
    reply(
      res,
      inputs.length === 1
        ? "invalid"
        : JSON.stringify({
            findings: [{ file: 1, start: 2, end: 2, note: "检查非数值" }],
          }),
    );
  });
  const local = { ...flow, steps: [staticStep] };
  const review = {
    files: [
      { path: "demo.ts", text: "// private marker\nconst failed = v === NaN;" },
    ],
    allowModel: false,
  };
  await assertApiError(await api.request("runs", "POST", local), 400);
  const events = await savedEvents(
    await api.request("runs", "POST", { ...local, review }),
  );
  assert.equal(events[1].citations?.[0].start, 2);
  assert.equal(inputs.length, 0);
  const mixed = {
    ...local,
    steps: [staticStep, example.steps[3]],
    links: [{ source: staticStep.id, target: "n4" }],
    review,
  };
  await assertApiError(await api.request("runs", "POST", mixed), 403);
  const approved = { ...review, allowModel: true };
  const { terminal } = await readRun(
    await api.request("runs", "POST", { ...mixed, review: approved }),
  );
  assert.equal(terminal.type, "failed");
  await api.restart();
  const path = "runs/" + terminal.runId + "/resume";
  await assertApiError(await api.request(path, "POST", { review }), 403);
  const resumed = await savedEvents(
    await api.request(path, "POST", { review: approved }),
  );
  assert.deepEqual(
    resumed.map((e) => e.id),
    ["n4", "n4", undefined],
  );
  assert.equal(inputs.length, 2);
  for (const raw of inputs) {
    const { messages } = JSON.parse(raw);
    assert.match(messages[0].content, /丢弃误报/);
    assert.equal(
      JSON.parse(messages.at(-1).content).upstream[staticStep.id],
      events[1].text,
    );
  }
  const run = (await api.history()).find((r) => r.id === terminal.runId)!;
  assert.deepEqual(
    run.metrics!.nodes.map((n) => [n.nodeId, n.requests]),
    [
      [staticStep.id, 0],
      ["n4", 1],
      ["n4", 1],
    ],
  );
  assert.doesNotMatch(JSON.stringify(run), /private marker/);
});

test("history stores provider usage, measured latency, estimated cost and HTTP retries", async (t) => {
  let requests = 0;
  const api = await setup(
    t,
    (req, res) => {
      req.resume();
      if (++requests === 1) {
        res.writeHead(429, {
          "Content-Type": "application/json",
          "Retry-After": "0",
        });
        res.end(JSON.stringify({ error: { message: "retry" } }));
        return;
      }
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify({
          id: "local",
          object: "chat.completion",
          model: "local",
          created: 1,
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: "result" },
              finish_reason: "stop",
            },
          ],
          usage: {
            prompt_tokens: 200,
            prompt_tokens_details: { cached_tokens: 120 },
            completion_tokens: 100,
            total_tokens: 300,
          },
        }),
      );
    },
    undefined,
    { OPENAI_INPUT_USD_PER_MTOK: "2", OPENAI_OUTPUT_USD_PER_MTOK: "6" },
  );
  await savedEvents(await api.run());
  assert.deepEqual((await api.metrics()).model, {
    requests: 2,
    retries: 1,
    measuredResponses: 1,
    inputTokens: 200,
    outputTokens: 100,
    pricedResponses: 1,
    estimatedUsd: 0.001,
  });
  await api.restart();
  const [record] = await api.history();
  const metrics = record.metrics!;
  assert.equal(requests, 2);
  assert.equal(metrics.requests, 2);
  assert.equal(metrics.retries, 1);
  assert.equal(metrics.measuredResponses, 1);
  assert.equal(metrics.inputTokens, 200);
  assert.equal(metrics.outputTokens, 100);
  assert.equal(metrics.estimatedUsd, 0.001);
  assert.equal(metrics.nodes[0].cachedInputTokens, 120);
  assert.deepEqual(metrics.nodes[0].usage, { input: 200, output: 100 });
  assert.equal(metrics.nodes[0].nodeId, "n1");
  assert.equal(metrics.nodes[0].outcome, "done");
  assert.ok(
    metrics.nodes[0].durationMs > 0 &&
      metrics.durationMs >= metrics.nodes[0].durationMs,
  );
});
