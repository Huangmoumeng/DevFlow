import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createApp } from "./app.ts";
import { listenForTest, stopHttpServer } from "../scripts/test-server.ts";

test("P3.1 health reports readiness without exposing local paths or credentials", async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), "devflow-health-"));
  const { app, close } = createApp({
    DEVFLOW_DATA_DIR: dataDir,
    OPENAI_API_KEY: "health-test-only",
  });
  const server = createServer(app);
  const url = await listenForTest(server);
  t.after(async () => {
    await stopHttpServer(server);
    close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  const response = await fetch(url + "/api/health");
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.status, "ok");
  const { version } = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8"),
  );
  assert.equal(body.version, version);
  assert.equal(body.mode, "model");
  assert.equal(body.database, "ok");
  assert.equal(body.verification, "disabled");
  assert.equal(Number.isInteger(body.uptimeSec), true);
  assert.doesNotMatch(JSON.stringify(body), /health-test-only/);
  assert.doesNotMatch(JSON.stringify(body), /devflow-health-/);
});
