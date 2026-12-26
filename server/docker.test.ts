import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { listenOptions } from "./config.ts";
import { createApp } from "./app.ts";
import { listenForTest, stopHttpServer } from "../scripts/test-server.ts";

test("P3.3 accepts container listener addresses while keeping localhost default", () => {
  assert.equal(listenOptions({}).host, "127.0.0.1");
  assert.equal(listenOptions({ HOST: "0.0.0.0", PORT: "4721" }).host, "0.0.0.0");
  assert.equal(listenOptions({ HOST: "::", PORT: "4721" }).hostname, "[::]");
  assert.throws(() => listenOptions({ HOST: "192.168.1.10" }), /HOST/);
});

test("P3.3 keeps SQLite data in an external directory across app restarts", async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), "devflow-docker-data-"));
  let server: ReturnType<typeof createServer> | undefined;
  let close: (() => void) | undefined;
  t.after(async () => {
    if (server) await stopHttpServer(server);
    close?.();
    rmSync(dataDir, { recursive: true, force: true });
  });

  const start = async () => {
    const created = createApp({ DEVFLOW_DATA_DIR: dataDir });
    close = created.close;
    server = createServer(created.app);
    const url = await listenForTest(server);
    return { url, created };
  };
  const first = await start();
  const health = await fetch(first.url + "/api/health");
  assert.equal(health.status, 200);
  assert.equal((await health.json()).database, "ok");
  const firstFlow = await (await fetch(first.url + "/api/flow")).json();
  const firstRun = await fetch(first.url + "/api/runs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      ...firstFlow.flow,
      steps: firstFlow.flow.steps.slice(0, 1),
      links: [],
    }),
  });
  assert.match(await firstRun.text(), /"type":"saved"/);
  const firstServer = server;
  assert.ok(firstServer);
  await stopHttpServer(firstServer);
  server = undefined;
  const firstClose = close;
  assert.ok(firstClose);
  firstClose();
  close = undefined;

  const second = await start();
  assert.equal((await (await fetch(second.url + "/api/runs")).json()).length, 1);
});
