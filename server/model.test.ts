import { createServer } from "node:http";
import { once } from "node:events";
import assert from "node:assert/strict";
import { test } from "node:test";
import { example } from "../shared/flow.ts";
import { modelAgent } from "./engine.ts";

test("model adapter sends the task and upstream results to a local chat endpoint", async () => {
  let input = "";
  const server = createServer(async (req, res) => {
    for await (const chunk of req) input += chunk;
    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify({
        id: "test",
        object: "chat.completion",
        created: 1,
        model: "local",
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: "checked" },
            finish_reason: "stop",
          },
        ],
      }),
    );
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    process.env.OPENAI_BASE_URL = "http://127.0.0.1:" + address.port + "/v1";
    process.env.OPENAI_API_KEY = "test-only";
    process.env.OPENAI_MODEL = "local";
    const run = modelAgent();
    const result = await run(
      example.steps[3],
      "review this",
      { n2: "client draft" },
      AbortSignal.timeout(5000),
    );
    assert.equal(result, "checked");
    assert.match(input, /client draft/);
    assert.match(input, /review this/);
  } finally {
    server.close();
  }
});
