import { test } from "node:test";
import assert from "node:assert/strict";
import { callHash, invokeTool } from "./tools.ts";
import { toolFlow } from "../shared/templates.ts";
import { validFlowSchema } from "../shared/flow.ts";
import { execute } from "./engine.ts";
const input = {
  task: "test",
  context: "scope",
  upstream: { n1: '{"id":42}', n2: "a\nb" },
};
const signal = new AbortController().signal;
function js(code: string, abort = signal) {
  const call = { name: "run_javascript" as const, code };
  return invokeTool(call, input, callHash(call), abort);
}
test("local registry validates requests and binds approval to exact arguments", async () => {
  for (const raw of [
    { name: "unknown" },
    { name: "text_stats", extra: 1 },
    { name: "run_javascript", code: " " },
    { name: "run_javascript", code: "a".repeat(8001) },
  ]) {
    await assert.rejects(invokeTool(raw, input, "invalid", signal), {
      code: "invalid_tool",
    });
  }
  const call = { name: "run_javascript" as const, code: "return 1;" };
  await assert.rejects(
    invokeTool({ ...call, code: "return 2;" }, input, callHash(call), signal),
    { code: "tool_approval" },
  );
  for (const name of ["text_stats", "check_json"] as const) {
    const result = await invokeTool(
      { name },
      input,
      callHash({ name }),
      signal,
    );
    assert.deepEqual(
      JSON.parse(result.text).n2,
      name === "text_stats" ? { characters: 3, lines: 2 } : { valid: false },
    );
    assert.ok(result.receipt.bytes > 0);
  }
  await assert.rejects(
    invokeTool(
      call,
      { ...input, context: "x".repeat(65536) },
      callHash(call),
      signal,
    ),
    { code: "tool_size" },
  );
});
test("QuickJS guest gets only JSON inputs and a fresh global scope", async () => {
  const r = await js(
    "globalThis.previous=42;return [typeof process,typeof require,typeof fetch,typeof WebSocket,typeof Deno,JSON.parse(input.upstream.n1).id,input.context]",
  );
  assert.deepEqual(JSON.parse(r.text), [
    "undefined",
    "undefined",
    "undefined",
    "undefined",
    "undefined",
    42,
    "scope",
  ]);
  assert.equal(
    (await js("return typeof globalThis.previous")).text,
    '"undefined"',
  );
});
test("guest limits, sanitized exceptions and cancellation stop the worker", async () => {
  await assert.rejects(js("while(true){}"), { code: "sandbox_timeout" });
  await assert.rejects(js("return 'a'.repeat(9000)"), { code: "tool_size" });
  await assert.rejects(js("throw Error('private detail')"), {
    code: "sandbox_error",
    message: "沙箱执行失败，请检查同步脚本、返回值及内存用量",
  });
  await assert.rejects(js("return 'x'.repeat(16*1024*1024)"), {
    code: "sandbox_error",
  });
  const controller = new AbortController();
  const pending = js("while(true){}", controller.signal);
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
});
test("sandbox cannot bypass approval; manual mode does not invoke a model", async () => {
  const flow = structuredClone(toolFlow);
  flow.steps[0].script = "return 42";
  assert.equal(
    validFlowSchema.safeParse({
      ...flow,
      links: [{ source: "n1", target: "n3" }],
    }).success,
    false,
  );
  assert.equal(
    validFlowSchema.safeParse({
      ...flow,
      steps: flow.steps.map((s) =>
        s.role === "tool" ? { ...s, modelId: crypto.randomUUID() } : s,
      ),
    }).success,
    false,
  );
  let calls = 0;
  const events: import("../shared/flow.ts").RunEvent[] = [];
  const run = () =>
    execute(
      flow,
      async () => {
        calls++;
        return "bad";
      },
      (e) => events.push(e),
      signal,
      undefined,
      events.slice(),
    );
  await run();
  assert.equal(events.at(-1)?.type, "pause");
  assert.equal(
    events.some((e) => e.receipt),
    false,
  );
  events.push({
    id: "n2",
    type: "done",
    text: "fake",
    approval: { choice: "approve", at: 1, comment: "" },
  });
  await assert.rejects(run(), { code: "tool_approval" });
  assert.equal(calls, 0);
});
