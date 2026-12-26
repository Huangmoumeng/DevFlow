import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { example, type RunEvent, type RunStreamEvent } from "../shared/flow.ts";
import { resumeFlow, runFlow, watchRun } from "../web/api.ts";

const finish = { type: "finish" } as const;
const saved = {
  type: "saved",
  runId: "f47ac10b-58cc-4372-a567-0e02b2c3d479",
} as const;

function frame(event: RunStreamEvent, seq: number, attempt = 1) {
  return (
    "id: " +
    seq +
    "\ndata: " +
    JSON.stringify({ ...event, runId: saved.runId, attempt, seq }) +
    "\n\n"
  );
}
function headers(after = 0, attempt = 1) {
  return {
    "X-Run-Id": saved.runId,
    "X-Run-Attempt": String(attempt),
    "X-After-Seq": String(after),
  };
}

function stream(t: TestContext, events: RunStreamEvent[], close = true) {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const bytes = new TextEncoder().encode(
        events.map((e, i) => frame(e, i + 1)).join(""),
      );
      // Split inside the final frame, before its terminating blank line.
      controller.enqueue(bytes.slice(0, -1));
      controller.enqueue(bytes.slice(-1));
      if (close) controller.close();
    },
  });
  let first = true;
  t.mock.method(globalThis, "fetch", async () => {
    if (!first)
      return Response.json({ error: "无法确认保存状态" }, { status: 404 });
    first = false;
    return new Response(body, { headers: headers() });
  });
}

test("client requires durable pause acknowledgement before enabling approval", async (t) => {
  stream(
    t,
    [
      { type: "pause", id: "n1" },
      { type: "paused", runId: saved.runId },
    ],
    false,
  );
  const events: RunEvent[] = [];
  await runFlow(example, (e) => events.push(e));
  assert.deepEqual(events, [{ type: "pause", id: "n1" }]);
});
test("client rejects a paused acknowledgement after finish", async (t) => {
  stream(t, [finish, { type: "paused", runId: saved.runId }]);
  await assert.rejects(
    runFlow(example, () => {}),
    /无法确认/,
  );
});
test("client reconnects with the last contiguous sequence and discards duplicates and partial frames", async (t) => {
  const start = { type: "start", id: "n1" } as const;
  const done = { type: "done", id: "n1", text: "已完成" } as const;
  const calls: string[] = [];
  const responses = [
    new Response(frame(start, 1) + frame(done, 2).slice(0, -1), {
      headers: headers(),
    }),
    new Response(frame(finish, 3), { headers: headers(1) }),
    new Response(
      ": keep-alive\n\n" + frame(start, 1) + frame(done, 2) + frame(finish, 3),
      { headers: headers(1) },
    ),
    new Response(frame(saved, 4), { headers: headers(3) }),
  ];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    calls.push((init.method ?? "GET") + " " + url);
    return responses.shift();
  });
  const seen: RunEvent[] = [];
  const states: boolean[] = [];
  await runFlow(example, (e) => seen.push(e), undefined, {
    onConnection: (_, retry) => states.push(retry),
  });
  const url = "GET /api/runs/" + saved.runId + "/events?attempt=1&afterSeq=";
  assert.deepEqual(calls, ["POST /api/runs", url + "1", url + "1", url + "3"]);
  assert.deepEqual(seen, [start, done, finish]);
  assert.deepEqual(states, [false, true, false, true, false, true, false]);
});

test("P4.1 resume recovers a lost saved frame without resubmitting or replaying finish", async (t) => {
  const calls: string[] = [];
  const states: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    calls.push((init.method ?? "GET") + " " + url);
    if (calls.length === 1) {
      assert.equal(JSON.parse(String(init.body)).attempt, 1);
      return new Response(frame(finish, 7, 2), { headers: headers(6, 2) });
    }
    return new Response(frame(finish, 7, 2) + frame(saved, 8, 2), {
      headers: headers(7, 2),
    });
  });
  await resumeFlow(
    saved.runId,
    1,
    (event) => states.push(event.type),
    undefined,
    {
      onConnection: (sub, retrying) =>
        states.push(sub.attempt + (retrying ? ":retry" : ":open")),
      onTerminal: (stage) => states.push(stage ?? "saved"),
    },
  );
  assert.deepEqual(calls, [
    "POST /api/runs/" + saved.runId + "/resume",
    "GET /api/runs/" + saved.runId + "/events?attempt=2&afterSeq=7",
  ]);
  assert.deepEqual(states, ["2:open", "finish", "2:retry", "2:open", "saved"]);
});

test("P4.1 an older attempt cannot acknowledge the current subscription", async (t) => {
  const events: string[] = [];
  t.mock.method(
    globalThis,
    "fetch",
    async () =>
      new Response(frame(finish, 7, 2) + frame(saved, 8, 1), {
        headers: headers(6, 2),
      }),
  );
  await assert.rejects(
    watchRun({ runId: saved.runId, attempt: 2 }, (e) => events.push(e.type), {
      onTerminal: () => events.push("terminal"),
    }),
    /无法确认/,
  );
  assert.deepEqual(events, ["finish"]);
});

test("client rejects cross-run acknowledgements even after finish", async (t) => {
  const wrong = frame(saved, 2).replace(saved.runId, crypto.randomUUID());
  t.mock.method(
    globalThis,
    "fetch",
    async () => new Response(frame(finish, 1) + wrong, { headers: headers() }),
  );
  await assert.rejects(
    runFlow(example, () => {}),
    /无法确认/,
  );
});

test(
  "client accepts saved without waiting for EOF and emits execution events only",
  { timeout: 3000 },
  async (t) => {
    stream(t, [finish, saved], false);
    const seen: RunEvent[] = [];
    await runFlow(example, (e) => seen.push(e));
    assert.deepEqual(seen, [finish]);
  },
);

test("client rejects a clean EOF after finish without a save acknowledgement", async (t) => {
  stream(t, [finish]);
  await assert.rejects(
    runFlow(example, () => {}),
    /无法确认保存状态/,
  );
});

test("client rejects saved without finish", async (t) => {
  stream(t, [saved]);
  await assert.rejects(
    runFlow(example, () => {}),
    /无法确认保存状态/,
  );
});

test("client shows a persistence failure even after finish", async (t) => {
  stream(t, [
    finish,
    {
      type: "failed",
      stage: "persistence",
      runId: "f47ac10b-58cc-4372-a567-0e02b2c3d479",
      text: "保存失败",
    },
  ]);
  await assert.rejects(
    runFlow(example, () => {}),
    /保存失败/,
  );
});

test("client waits for the final failure when execution and persistence both fail", async (t) => {
  stream(t, [
    { type: "error", text: "执行失败" },
    {
      type: "failed",
      stage: "persistence",
      runId: "f47ac10b-58cc-4372-a567-0e02b2c3d479",
      text: "执行失败；运行记录也未能保存",
    },
  ]);
  await assert.rejects(
    runFlow(example, () => {}),
    /运行记录也未能保存/,
  );
});
