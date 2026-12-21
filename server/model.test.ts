import { createServer } from "node:http";
import { listenForTest, stopHttpServer } from "../scripts/test-server.ts";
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
  const url = await listenForTest(server);
  try {
    process.env.OPENAI_BASE_URL = url + "/v1";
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
    await stopHttpServer(server);
  }
});
