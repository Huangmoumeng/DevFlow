import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { cp, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { test } from "node:test";

const root = resolve(import.meta.dirname, "..");

test("compiled service starts outside the project with only dist and installed dependencies", async (t) => {
  // A sibling of dist/ can resolve the same node_modules without copying source.
  const dir = await mkdtemp(join(root, ".devflow-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await cp(join(root, "dist"), join(dir, "dist"), { recursive: true });
  await cp(join(root, "package.json"), join(dir, "package.json"));
  await writeFile(
    join(dir, ".env"),
    "HOST=127.0.0.1\nPORT=0\nDEVFLOW_DATA_DIR=storage\nOPENAI_API_KEY=\n",
  );
  const env = { ...process.env };
  for (const key of ["HOST", "PORT", "DEVFLOW_DATA_DIR", "OPENAI_API_KEY"])
    delete env[key];
  const server = spawn(process.execPath, [join(dir, "dist/server/index.js")], {
    cwd: join(dir, "dist"),
    env,
    stdio: ["ignore", "pipe", "inherit"],
  });
  const exit = once(server, "exit");
  try {
    const [line] = await Promise.race([
      once(server.stdout, "data", { signal: AbortSignal.timeout(20000) }),
      exit.then(() => {
        throw Error("Compiled service exited before listening");
      }),
    ]);
    const url = String(line).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
    assert.ok(url);
    const get = (path) =>
      fetch(url + path, { signal: AbortSignal.timeout(5000) });
    const index = await get("/");
    assert.equal(index.status, 200);
    const asset = (await index.text()).match(
      /src="(\/assets\/[^"]+\.js)"/,
    )?.[1];
    assert.ok(asset);
    assert.equal((await get(asset)).status, 200);
    assert.equal((await get("/server/index.js")).status, 404);
    assert.equal((await get("/.env")).status, 404);
    const { mode, flow } = await (await get("/api/flow")).json();
    assert.equal(mode, "demo");
    assert.ok((await stat(join(dir, "storage/devflow.sqlite"))).isFile());
    const run = await fetch(url + "/api/runs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...flow,
        steps: flow.steps.slice(0, 1),
        links: [],
      }),
      signal: AbortSignal.timeout(10000),
    });
    assert.match(await run.text(), /"type":"saved"/);
    assert.equal((await (await get("/api/runs")).json()).length, 1);
  } finally {
    if (server.exitCode === null) server.kill();
    await exit;
  }
});
