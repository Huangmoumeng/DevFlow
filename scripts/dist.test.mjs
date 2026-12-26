import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { startTestProcess, stopTestProcess } from "./test-server.ts";
import { cp, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { test } from "node:test";

const root = resolve(import.meta.dirname, "..");

test("killing the service mid-run leaves committed nodes available for manual resume", async (t) => {
  const dir = await mkdtemp(join(root, ".devflow-test-"));
  let server;
  async function stop() {
    if (server) await stopTestProcess(server, "SIGKILL");
  }
  t.after(async () => {
    await stop();
    await rm(dir, { recursive: true, force: true });
  });
  async function start() {
    const { child, url } = await startTestProcess(() =>
      spawn(process.execPath, [join(root, "dist/server/index.js")], {
        cwd: dir,
        env: {
          ...process.env,
          HOST: "127.0.0.1",
          PORT: "0",
          OPENAI_API_KEY: "",
          DEVFLOW_DATA_DIR: dir,
        },
        stdio: ["ignore", "pipe", "inherit"],
      }),
    );
    server = child;
    return (path, body) =>
      fetch(url + "/api/" + path, {
        signal: AbortSignal.timeout(10000),
        method: body ? "POST" : "GET",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
  }
  const request = await start();
  const { flow } = await (await request("flow")).json();
  const res = await request("runs", flow);
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let stream = "";
  while (!stream.includes('"type":"start","id":"n2"')) {
    const { value, done } = await reader.read();
    assert.equal(done, false);
    stream += value;
  }
  await stop();
  await reader.cancel().catch(() => {});
  const restarted = await start();
  const [record] = await (await restarted("runs")).json();
  assert.equal(record.events.at(-1).code, "interrupted");
  assert.equal(record.events.find((e) => e.type === "done").id, "n1");
  const response = await restarted("runs/" + record.id + "/resume", {});
  const frames = await response.text();
  assert.doesNotMatch(frames, /"id":"n1"/);
  assert.match(frames, /"type":"start","id":"n2"/);
  assert.ok(frames.includes('"type":"saved","runId":"' + record.id + '"'));
  const history = await (await restarted("runs")).json();
  assert.equal(history.length, 1);
  assert.equal(history[0].events.filter((e) => e.type === "done").length, 4);
});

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
  const { child, url } = await startTestProcess(() =>
    spawn(process.execPath, [join(dir, "dist/server/index.js")], {
      cwd: join(dir, "dist"),
      env,
      stdio: ["ignore", "pipe", "inherit"],
    }),
  );
  try {
    const get = (path) =>
      fetch(url + path, { signal: AbortSignal.timeout(5000) });
    const health = await get("/api/health");
    assert.equal(health.status, 200);
    const healthBody = await health.json();
    assert.equal(healthBody.status, "ok");
    const metadata = JSON.parse(
      await readFile(join(dir, "package.json"), "utf8"),
    );
    assert.equal(healthBody.version, metadata.version);
    assert.equal(healthBody.database, "ok");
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
    // The worker is loaded dynamically and must be present in the compiled distribution.
    const post = async (path, body) =>
      (
        await fetch(url + "/api/runs" + path, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(10000),
        })
      ).text();
    const steps = ["toolPlan", "approval", "tool"].map((role, i) => ({
      id: "n" + (i + 1),
      role,
      label: role,
      prompt: "test",
      position: { x: 0, y: i * 175 },
      ...(i === 0 ? { script: "return 42" } : {}),
    }));
    const pause = await post("", {
      task: "test",
      steps,
      links: [
        { source: "n1", target: "n2" },
        { source: "n2", target: "n3" },
      ],
    });
    assert.match(pause, /"type":"paused"/);
    const [record] = await (await get("/api/runs")).json();
    const done = await post("/" + record.id + "/approval", {
      attempt: record.checkpoint.attempt,
      revision: record.checkpoint.index.revision,
      nodeId: "n2",
      choice: "approve",
      comment: "",
    });
    assert.match(done, /"receipt":\{"name":"run_javascript"/);
    assert.match(done, /"text":"42"/);
    assert.match(done, /"type":"saved"/);
  } finally {
    await stopTestProcess(child);
  }
});
