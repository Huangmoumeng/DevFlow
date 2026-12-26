import assert from "node:assert/strict";
import { test } from "node:test";
import {
  connectionIssue,
  currentEvents,
  declined,
  example,
  nodeStatus,
  validateGraph,
  type RunEvent,
} from "../shared/flow.ts";
import { getDraft, getHistory, saveDraft, runFlow } from "../web/api.ts";

test("connection checks agree with server validation for every pair on the example graph", () => {
  for (const { id: source } of example.steps)
    for (const { id: target } of example.steps) {
      const edge = { source, target };
      const issue = connectionIssue(example.links, edge);
      const validate = () =>
        validateGraph({ ...example, links: [...example.links, edge] });
      if (issue) assert.throws(validate);
      else assert.doesNotThrow(validate);
    }
  assert.match(
    connectionIssue(example.links, { source: "n1", target: "n1" })!,
    /自身/,
  );
  assert.match(
    connectionIssue(example.links, { source: "n4", target: "n1" })!,
    /循环/,
  );
  assert.match(
    connectionIssue(example.links, { source: "n1", target: "n2" })!,
    /重复/,
  );
  assert.equal(
    connectionIssue(example.links, { source: "n2", target: "n3" }),
    undefined,
  );
});

test("completed siblings stay done while active and unstarted nodes settle on failure or cancellation", () => {
  const events: RunEvent[] = [
    { type: "start", id: "n1" },
    { type: "done", id: "n1", text: "ok" },
    { type: "start", id: "n2" },
    { type: "start", id: "n3" },
  ];
  const states = (running: boolean) =>
    example.steps.map((step) => nodeStatus(events, step.id, running));
  assert.deepEqual(states(true), ["done", "start", "start", "waiting"]);
  const stopped = ["done", "interrupted", "interrupted", "skipped"];
  assert.deepEqual(states(false), stopped);
  events.push({ type: "error", nodeId: "n2", text: "failed" });
  assert.deepEqual(states(true), stopped);
  assert.deepEqual(states(false), stopped);
});

test("P4.1 resuming keeps committed siblings but drops old failures and pending starts", () => {
  const events: RunEvent[] = [
    { type: "done", id: "n1", text: "plan" },
    { type: "start", id: "n2" },
    { type: "done", id: "n3", text: "api" },
    { type: "error", nodeId: "n2", code: "cancelled", text: "cancelled" },
  ];
  assert.equal(nodeStatus(currentEvents(events), "n2", false), "interrupted");
  const replay = currentEvents([...events, { type: "start", id: "n2" }]);
  assert.deepEqual(replay, [events[0], events[2], { type: "start", id: "n2" }]);
  assert.deepEqual(
    example.steps.map((s) => nodeStatus(replay, s.id, true)),
    ["done", "start", "done", "waiting"],
  );
  assert.equal(events.length, 4);
});

test("P4.1 approval refusal remains visible after finish and downstream nodes stay skipped", () => {
  const events: RunEvent[] = [{ type: "pause", id: "gate" }];
  assert.equal(nodeStatus(events, "gate", false), "paused");
  assert.equal(nodeStatus(events, "next", false), "waiting");
  events.push(
    {
      type: "done",
      id: "gate",
      approval: { choice: "reject", comment: "revise", at: 1 },
    },
    { type: "finish" },
  );
  const visible = currentEvents(events);
  assert.equal(declined(visible), true);
  assert.equal(nodeStatus(visible, "gate", false), "declined");
  assert.equal(nodeStatus(visible, "next", false), "skipped");
});

test("client rejects invalid draft, mode, history, cursor and save responses", async (t) => {
  const cycle = {
    ...example,
    links: [...example.links, { source: "n4", target: "n1" }],
  };
  const responses = [
    Response.json({ flow: cycle, mode: "demo" }),
    Response.json({ flow: example, mode: "unknown" }),
    Response.json([{ id: "broken" }]),
    Response.json([], { headers: { "X-Next-Cursor": crypto.randomUUID() } }),
    Response.json({ saved: false }),
    new Response("not JSON", { status: 500 }),
    Response.json({ error: "游标已失效" }, { status: 400 }),
  ];
  t.mock.method(globalThis, "fetch", async () => responses.shift());
  await assert.rejects(getDraft(), /格式错误/);
  await assert.rejects(getDraft(), /格式错误/);
  await assert.rejects(getHistory(), /格式错误/);
  await assert.rejects(getHistory(), /分页/);
  await assert.rejects(saveDraft(example), /格式错误/);
  await assert.rejects(getDraft(), /格式错误/);
  await assert.rejects(getHistory(), /游标已失效/);
});

test("invalid streams cannot pass malformed events to the UI", async (t) => {
  const runId = crypto.randomUUID();
  t.mock.method(
    globalThis,
    "fetch",
    async () =>
      new Response(
        "id: 1\ndata: " +
          JSON.stringify({
            runId,
            attempt: 1,
            seq: 1,
            type: "done",
            id: "n1",
          }) +
          "\n\n",
        {
          headers: {
            "X-Run-Id": runId,
            "X-Run-Attempt": "1",
            "X-After-Seq": "0",
          },
        },
      ),
  );
  const seen: RunEvent[] = [];
  await assert.rejects(
    runFlow(example, (e) => seen.push(e)),
    /无法确认/,
  );
  assert.deepEqual(seen, []);
});
