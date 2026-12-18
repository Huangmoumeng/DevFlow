import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { example, type RunEvent, type RunStreamEvent } from "../shared/flow.ts";
import { runFlow } from "../web/api.ts";

const finish = { type: "finish" } as const;
const saved = {
  type: "saved",
  runId: "f47ac10b-58cc-4372-a567-0e02b2c3d479",
} as const;

function stream(t: TestContext, events: RunStreamEvent[], close = true) {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const bytes = new TextEncoder().encode(
        events.map((e) => "data: " + JSON.stringify(e) + "\n\n").join(""),
      );
      // Split inside the final frame, before its terminating blank line.
      controller.enqueue(bytes.slice(0, -1));
      controller.enqueue(bytes.slice(-1));
      if (close) controller.close();
    },
  });
  t.mock.method(globalThis, "fetch", async () => new Response(body));
}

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
