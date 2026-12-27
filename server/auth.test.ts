import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { test, type TestContext } from "node:test";
import { createApp } from "./app.ts";
import { example, pageSize, type Run } from "../shared/flow.ts";
import { openStore } from "./store.ts";
import { listenForTest, stopHttpServer } from "../scripts/test-server.ts";

test("P3.2 login protects API data and records run ownership", async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), "devflow-auth-"));
  const { app, close } = createApp({
    DEVFLOW_DATA_DIR: dataDir,
    DEVFLOW_AUTH_REQUIRED: "1",
    DEVFLOW_AUTH_USER: "alice",
    DEVFLOW_AUTH_PASSWORD: "correct-password",
  });
  const server = createServer(app);
  const url = await listenForTest(server);
  t.after(async () => {
    await stopHttpServer(server);
    close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  const json = { "Content-Type": "application/json" };
  const unauthenticated = await fetch(url + "/api/flow");
  assert.equal(unauthenticated.status, 401);
  assert.equal((await fetch(url + "/api/health")).status, 200);
  const bad = await fetch(url + "/api/auth/login", {
    method: "POST",
    headers: json,
    body: JSON.stringify({ username: "alice", password: "wrong" }),
  });
  assert.equal(bad.status, 401);
  const loggedIn = await fetch(url + "/api/auth/login", {
    method: "POST",
    headers: json,
    body: JSON.stringify({ username: "alice", password: "correct-password" }),
  });
  assert.equal(loggedIn.status, 200);
  const cookie = loggedIn.headers.get("set-cookie");
  assert.match(cookie ?? "", /^devflow_session=/);
  const headers = { ...json, Cookie: cookie!.split(";", 1)[0] };
  assert.equal((await fetch(url + "/api/flow", { headers })).status, 200);
  const run = await fetch(url + "/api/runs", {
    method: "POST",
    headers,
    body: JSON.stringify({
      task: "auth smoke",
      steps: [example.steps[0]],
      links: [],
    }),
  });
  assert.equal(run.status, 200);
  await run.text();
  const history = await fetch(url + "/api/runs", { headers });
  assert.equal(history.status, 200);
  const records = await history.json();
  assert.equal(records.length, 1);
  assert.equal(records[0].ownerId, "alice");
  const me = await fetch(url + "/api/auth/me", { headers });
  assert.deepEqual(await me.json(), {
    authenticated: true,
    user: { id: "alice", name: "alice" },
  });
  const loggedOut = await fetch(url + "/api/auth/logout", {
    method: "POST",
    headers,
    body: "{}",
  });
  assert.equal(loggedOut.status, 200);
  assert.equal((await fetch(url + "/api/flow", { headers })).status, 401);
});

async function accounts(t: TestContext, seed?: (dir: string) => void) {
  const dataDir = mkdtempSync(join(tmpdir(), "devflow-auth-partition-"));
  seed?.(dataDir);
  const { app, close } = createApp({
    DEVFLOW_DATA_DIR: dataDir,
    DEVFLOW_AUTH_REQUIRED: "1",
    DEVFLOW_AUTH_USER: "alice",
    DEVFLOW_AUTH_PASSWORD: "partition-password",
    DEVFLOW_AUTH_USERS: JSON.stringify({ bob: "bob-password" }),
  });
  const server = createServer(app);
  const url = await listenForTest(server);
  t.after(async () => {
    await stopHttpServer(server);
    close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  async function login(user: string, password: string) {
    const response = await fetch(url + "/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: user, password }),
    });
    assert.equal(response.status, 200);
    return {
      "Content-Type": "application/json",
      Cookie: response.headers.get("set-cookie")!.split(";", 1)[0],
    };
  }
  const alice = { headers: await login("alice", "partition-password") };
  const bob = { headers: await login("bob", "bob-password") };
  return { alice, bob, url, dataDir };
}

test("P4.4 another user's resume cannot discard a failed save replay", async (t) => {
  const { alice, bob, url, dataDir } = await accounts(t);
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(join(dataDir, "devflow.sqlite"));
  try {
    db.exec(`CREATE TRIGGER reject_run BEFORE INSERT ON docs WHEN NEW.id != 'draft'
      BEGIN SELECT RAISE(ABORT, 'simulated write failure'); END;`);
  } finally {
    db.close();
  }
  const logs: string[] = [];
  t.mock.method(console, "error", (line: string) => logs.push(line));
  const response = await fetch(url + "/api/runs", {
    ...alice,
    method: "POST",
    body: JSON.stringify({
      task: "replay",
      steps: [example.steps[0]],
      links: [],
    }),
  });
  assert.equal(response.status, 200);
  const stream = await response.text();
  assert.match(stream, /"stage":"persistence"/);
  assert.equal(JSON.parse(logs[0]).event, "run.save_failed");
  const runUrl = url + "/api/runs/" + response.headers.get("x-run-id");
  const denied = await fetch(runUrl + "/resume", {
    ...bob,
    method: "POST",
    body: "{}",
  });
  assert.equal(denied.status, 404);
  assert.equal((await fetch(runUrl + "/events", bob)).status, 404);
  const replay = await fetch(runUrl + "/events", alice);
  assert.equal(replay.status, 200);
  assert.equal(await replay.text(), stream);
});

test("P4.1 interleaved history preserves ownership and newest-first traversal", async (t) => {
  const expected = { alice: [] as string[], bob: [] as string[] };
  const api = await accounts(t, (dir) => {
    const store = openStore(dir);
    try {
      for (let i = 0; i < pageSize + 2; i++) {
        for (const ownerId of ["alice", "bob"] as const) {
          const id = crypto.randomUUID();
          expected[ownerId].unshift(id);
          store.saveRun({
            id,
            ownerId,
            created: i,
            mode: "demo",
            flow: example,
            events: [{ type: "finish" }],
          });
        }
      }
    } finally {
      store.close();
    }
  });
  for (const user of ["alice", "bob"] as const) {
    const seen: string[] = [];
    const sizes: number[] = [];
    let cursor: string | null = null;
    const cursors: string[] = [];
    do {
      assert.ok(
        sizes.length < expected[user].length,
        "pagination must terminate",
      );
      const response: Response = await fetch(
        api.url + "/api/runs" + (cursor ? "?before=" + cursor : ""),
        api[user],
      );
      assert.equal(response.status, 200);
      const rows: Run[] = await response.json();
      assert.ok(rows.every((row) => row.ownerId === user));
      seen.push(...rows.map((row) => row.id));
      sizes.push(rows.length);
      cursor = response.headers.get("x-next-cursor");
      if (cursor) cursors.push(cursor);
    } while (cursor);
    assert.deepEqual(seen, expected[user]);
    await t.test(user + " pages end with an owner-scoped cursor", () => {
      assert.deepEqual(sizes, [pageSize, 2]);
      assert.deepEqual(cursors, [expected[user][pageSize - 1]]);
    });
    await t.test(user + " cannot page from another user's cursor", async () => {
      const other = user === "alice" ? "bob" : "alice";
      const request = (id: string) =>
        fetch(api.url + "/api/runs?before=" + id, api[user]);
      const foreign = await request(expected[other][pageSize - 1]);
      const missing = await request(crypto.randomUUID());
      assert.equal(foreign.status, 400);
      assert.equal(missing.status, 400);
      assert.equal(foreign.headers.get("x-next-cursor"), null);
      assert.deepEqual(await foreign.json(), await missing.json());
    });
  }
});

test("P4.1 scoped history keeps legacy order and only counts the owner's rows", async (t) => {
  const expected: string[] = [];
  const api = await accounts(t, (dir) => {
    const store = openStore(dir);
    try {
      const insert = store.database.prepare(
        "INSERT INTO docs(id, body) VALUES (?, ?)",
      );
      for (let i = 0; i < 2 * pageSize; i++) {
        const id = crypto.randomUUID();
        const run: Run = {
          id,
          created: i,
          mode: "demo",
          flow: example,
          events: [{ type: "finish" }],
        };
        if (i < pageSize) expected.unshift(id);
        if (i === 0)
          insert.run(id, JSON.stringify(run)); // pre-auth, unversioned
        else if (i === 1)
          store.saveRun(run); // v1, no owner
        else if (i === 2)
          insert.run(id, JSON.stringify({ ...run, ownerId: "alice" }));
        else store.saveRun({ ...run, ownerId: i < pageSize ? "alice" : "bob" });
      }
      store.saveDraft(example, "alice");
    } finally {
      store.close();
    }
  });
  const first = await fetch(api.url + "/api/runs", api.alice);
  assert.equal(first.status, 200);
  const rows: Run[] = await first.json();
  assert.deepEqual(
    rows.map((row) => row.id),
    expected,
  );
  assert.ok(rows.every((row) => row.ownerId === "alice"));
  assert.equal(first.headers.get("x-next-cursor"), null);
  const last = await fetch(
    api.url + "/api/runs?before=" + expected.at(-1),
    api.alice,
  );
  assert.deepEqual(await last.json(), []);
  assert.equal(last.headers.get("x-next-cursor"), null);
  const bob = await fetch(api.url + "/api/runs", api.bob);
  assert.equal((await bob.json()).length, pageSize);
  assert.equal(bob.headers.get("x-next-cursor"), null);
});

test("P3.2 isolates model profiles and drafts between configured users", async (t) => {
  const { alice, bob, url } = await accounts(t);
  const endpoint = url + "/api/metrics";
  assert.equal((await fetch(endpoint)).status, 401);
  assert.equal((await fetch(url + "/api/health")).status, 200);
  const run = await fetch(url + "/api/runs", {
    method: "POST",
    headers: bob.headers,
    body: JSON.stringify({
      task: "private run",
      steps: [example.steps[0]],
      links: [],
    }),
  });
  assert.equal(run.status, 200);
  await run.text();
  const own = await (await fetch(endpoint, bob)).json();
  const other = await (await fetch(endpoint, alice)).json();
  assert.equal(own.runs.saved, 1);
  assert.equal(own.http.streams, 1);
  assert.equal(other.runs.started, 0);
  assert.equal(other.http.completed, 0);
  assert.doesNotMatch(
    JSON.stringify(own),
    /alice|bob|private run|password|Cookie/i,
  );
  const model = await fetch(url + "/api/models", {
    method: "POST",
    headers: alice.headers,
    body: JSON.stringify({
      name: "Alice QW",
      model: "qw-test",
      baseUrl: "https://api.example.com/v1",
      apiKey: "partition-test-secret",
    }),
  });
  const modelBody = await model.text();
  assert.equal(model.status, 201, modelBody);
  const saved = await fetch(url + "/api/flow", {
    method: "PUT",
    headers: alice.headers,
    body: JSON.stringify({
      task: "Alice private draft",
      steps: [example.steps[0]],
      links: [],
    }),
  });
  const savedBody = await saved.text();
  assert.equal(saved.status, 200, savedBody);
  const bobModel = await fetch(url + "/api/models", {
    method: "POST",
    headers: bob.headers,
    body: JSON.stringify({
      name: "Bob QW",
      model: "qw-test",
      baseUrl: "https://api.example.com/v1",
      apiKey: "partition-test-secret-bob",
    }),
  });
  assert.equal(bobModel.status, 201, await bobModel.text());
  const bobSaved = await fetch(url + "/api/flow", {
    method: "PUT",
    headers: bob.headers,
    body: JSON.stringify({
      task: "Bob private draft",
      steps: [example.steps[0]],
      links: [],
    }),
  });
  assert.equal(bobSaved.status, 200, await bobSaved.text());
  const aliceModels = await fetch(url + "/api/models", {
    headers: alice.headers,
  });
  const bobModels = await fetch(url + "/api/models", { headers: bob.headers });
  assert.equal((await aliceModels.json()).models.length, 1);
  assert.equal((await bobModels.json()).models.length, 1);
  const aliceDraft = await fetch(url + "/api/flow", {
    headers: alice.headers,
  });
  assert.equal((await aliceDraft.json()).flow.task, "Alice private draft");
  const bobDraft = await fetch(url + "/api/flow", { headers: bob.headers });
  assert.equal((await bobDraft.json()).flow.task, "Bob private draft");
});
