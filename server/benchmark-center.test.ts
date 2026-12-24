import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { createApp } from "./app.ts";
import { listenForTest, stopHttpServer } from "../scripts/test-server.ts";

test("P2.6 read-only center lists and opens benchmark artifacts without secrets", async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), "devflow-center-"));
  const id = randomUUID();
  const matrixId = randomUUID();
  const comparisonId = randomUUID();
  const folder = join(dataDir, "benchmarks", id);
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    join(folder, "config.json"),
    JSON.stringify({
      version: 1,
      experimentId: id,
      created: "2027-01-01T00:00:00.000Z",
      mode: "stub",
      model: "stub-v2",
      repeat: 1,
      cases: [{ id: "B01", name: "账本", holdout: false }],
      budgets: [{ at: "2027-01-01T00:00:00.000Z", limit: 1 }],
      OPENAI_API_KEY: "must-not-leak",
      environment: {
        commit: "abc",
        node: "v24",
        platform: "win32",
        sourceHash: "hash",
      },
    }),
  );
  writeFileSync(
    join(folder, "summary.json"),
    JSON.stringify({
      planned: 1,
      completed: 1,
      accepted: 1,
      passRate: 1,
      runnableRate: 1,
      estimatedCny: 0,
      p95Ms: 12,
      updated: "2027-01-01T00:00:01.000Z",
    }),
  );
  writeFileSync(
    join(folder, "results.jsonl"),
    JSON.stringify({ caseId: "B01", status: "completed" }) + "\n",
  );
  writeFileSync(join(folder, "report.md"), "# stub report\n");
  writeFileSync(join(folder, "report.csv"), "caseId\nB01\n");
  mkdirSync(join(dataDir, "matrices", matrixId), { recursive: true });
  writeFileSync(
    join(dataDir, "matrices", matrixId, "matrix.json"),
    JSON.stringify({
      created: "2027-01-02T00:00:00.000Z",
      mode: "stub",
      model: "stub-v2",
      results: [],
    }),
  );
  writeFileSync(join(dataDir, "matrices", matrixId, "report.md"), "# matrix\n");
  writeFileSync(
    join(dataDir, "matrices", matrixId, "report.csv"),
    "budgetCny\n",
  );
  mkdirSync(join(dataDir, "comparisons", comparisonId), { recursive: true });
  writeFileSync(
    join(dataDir, "comparisons", comparisonId, "comparison.json"),
    JSON.stringify({
      created: "2027-01-03T00:00:00.000Z",
      mode: "stub",
      rows: [],
    }),
  );
  writeFileSync(
    join(dataDir, "comparisons", comparisonId, "report.md"),
    "# comparison\n",
  );
  writeFileSync(
    join(dataDir, "comparisons", comparisonId, "report.csv"),
    "axis\n",
  );

  const { app, close } = createApp({ DEVFLOW_DATA_DIR: dataDir });
  const server = createServer(app);
  const url = await listenForTest(server);
  t.after(async () => {
    await stopHttpServer(server);
    close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  const listResponse = await fetch(url + "/api/benchmarks");
  assert.equal(listResponse.status, 200);
  const list = await listResponse.json();
  assert.equal(list.version, 1);
  assert.equal(list.experiments[0].id, id);
  assert.equal(list.matrices[0].id, matrixId);
  assert.equal(list.comparisons[0].id, comparisonId);
  assert.doesNotMatch(JSON.stringify(list), /must-not-leak/);

  const detailResponse = await fetch(url + "/api/benchmarks/benchmark/" + id);
  assert.equal(detailResponse.status, 200);
  const detail = await detailResponse.json();
  assert.equal(detail.reportMarkdown, "# stub report\n");
  assert.equal(detail.records[0].caseId, "B01");
  assert.doesNotMatch(JSON.stringify(detail), /must-not-leak/);
  const matrixDetail = await fetch(url + "/api/benchmarks/matrix/" + matrixId);
  assert.equal(matrixDetail.status, 200);
  assert.equal((await matrixDetail.json()).reportMarkdown, "# matrix\n");
  const comparisonDetail = await fetch(
    url + "/api/benchmarks/comparison/" + comparisonId,
  );
  assert.equal(comparisonDetail.status, 200);
  assert.equal(
    (await comparisonDetail.json()).reportMarkdown,
    "# comparison\n",
  );
  assert.equal(
    (await fetch(url + "/api/benchmarks/benchmark/not-an-id")).status,
    404,
  );
  assert.equal(
    (await fetch(url + "/api/benchmarks/unknown/" + id)).status,
    400,
  );
});

test("P3.2 benchmark center filters artifacts by authenticated owner", async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), "devflow-center-auth-"));
  function artifact(ownerId: string) {
    const id = randomUUID();
    const folder = join(dataDir, "benchmarks", id);
    mkdirSync(folder, { recursive: true });
    writeFileSync(
      join(folder, "config.json"),
      JSON.stringify({
        version: 1,
        experimentId: id,
        ownerId,
        created: "2027-01-01T00:00:00.000Z",
        mode: "stub",
        model: "stub-v2",
        cases: [],
      }),
    );
    writeFileSync(
      join(folder, "summary.json"),
      JSON.stringify({ planned: 0, completed: 0, updated: "2027-01-01" }),
    );
    writeFileSync(join(folder, "report.md"), "# owner " + ownerId);
    return id;
  }
  const aliceId = artifact("alice");
  artifact("bob");
  const { app, close } = createApp({
    DEVFLOW_DATA_DIR: dataDir,
    DEVFLOW_AUTH_REQUIRED: "1",
    DEVFLOW_AUTH_USER: "alice",
    DEVFLOW_AUTH_PASSWORD: "center-password",
  });
  const server = createServer(app);
  const url = await listenForTest(server);
  t.after(async () => {
    await stopHttpServer(server);
    close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  const login = await fetch(url + "/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "alice", password: "center-password" }),
  });
  const headers = { Cookie: login.headers.get("set-cookie")!.split(";", 1)[0] };
  const list = await fetch(url + "/api/benchmarks", { headers });
  assert.equal(list.status, 200);
  const body = await list.json();
  assert.deepEqual(
    body.experiments.map((item: { id: string }) => item.id),
    [aliceId],
  );
});
