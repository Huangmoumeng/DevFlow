import test from "node:test";
import assert from "node:assert/strict";
import { buildProject } from "../shared/project.ts";
import { assembleProject, mergeFiles } from "../shared/project-files.ts";
import {
  runEventSchema,
  validateGraph,
  type RunEvent,
} from "../shared/flow.ts";
import { execute, type Agent } from "./engine.ts";
import { demoFiles, taskContract } from "./file-demo.ts";
import { initialTokens } from "./budget.ts";
import { responseFormat } from "./structured.ts";

test("model wire schema constrains each file writer to its own sources", () => {
  for (const role of ["web", "api"] as const) {
    const schema = JSON.parse(JSON.stringify(responseFormat("files", role)));
    const rule = new RegExp(
      schema.json_schema.schema.properties.files.items.properties.path.pattern,
    );
    assert.equal(rule.test("frontend/src/App.tsx"), role === "web");
    assert.equal(rule.test("backend/src/lib/items.ts"), role === "api");
    for (const bad of [
      "frontend/src/../x.ts",
      "backend/src/../x.ts",
      "backend/package.json",
      "README.md",
      "shared/contracts.ts",
    ])
      assert.ok(!rule.test(bad));
  }
});

test("source generation reserves reasoning space while respecting lower node caps", () => {
  const flow = buildProject("files", "toolbar");
  assert.equal(flow.execution?.callSeconds, 480);
  for (const step of flow.steps.filter((s) => s.format === "files")) {
    assert.equal(step.maxOutputTokens, 40960);
    const first = initialTokens(step.maxOutputTokens!, step, 8000, false);
    assert.ok(first >= 32768 && first < step.maxOutputTokens!);
    assert.equal(initialTokens(10000, step, 8000, false), 10000);
  }
  assert.equal(buildProject("standard", "test").execution?.callSeconds, 240);
});

test("project writers enforce ownership, complete entries and portable paths", () => {
  const web = demoFiles(true, 1);
  for (const path of [
    "../foo.ts",
    "frontend/src/../bad.ts",
    "frontend/src/CON.ts",
    "frontend/src/main.tsx",
    "frontend/src/app.tsx",
    "frontend/src/App.tsx",
    "frontend/src/App.tsx/a.ts",
    "frontend/package.json",
    "backend/src/index.ts",
    "frontend/src/a\\b.ts",
  ]) {
    assert.throws(
      () =>
        mergeFiles("web", {
          ...web,
          files: [...web.files, { path, content: "x" }],
        }),
      path,
    );
  }
  assert.throws(() => mergeFiles("web", { ...web, files: web.files.slice(1) }));
  assert.throws(() =>
    mergeFiles("web", {
      ...web,
      files: [{ path: web.files[0].path, content: "\0" }],
    }),
  );
  const flow = buildProject("files", "example");
  delete flow.steps.find((s) => s.role === "api")!.format;
  assert.throws(() => validateGraph(flow), /项目文件/);
});
test("approval, invalid output repair and targeted revision retain files and provenance", async () => {
  const flow = buildProject("files", "example");
  const events: RunEvent[] = [];
  let calls = 0;
  const approved = { ...taskContract, summary: "approved" };
  const agent: Agent = async (s, _t, _u, _sig, _m, c) => {
    if (s.format === "contract") return JSON.stringify(taskContract);
    assert.deepEqual(c?.contract, approved);
    if (s.role === "web") {
      if (++calls === 1) return "{}";
      if (c?.round === 1) return JSON.stringify(demoFiles(true, 1));
      return JSON.stringify({
        summary: "revision",
        files: [
          {
            path: "frontend/src/App.tsx",
            content: "export default function App(){return null}",
          },
        ],
      });
    }
    if (s.role === "api") return JSON.stringify(demoFiles(false, 1));
    if (s.role === "condition")
      return JSON.stringify({
        passed: c?.round === 2,
        feedback: "fix",
        targets: c?.round === 1 ? ["n2"] : [],
      });
    return "ok";
  };
  const run = () =>
    execute(
      flow,
      agent,
      (e) => events.push(runEventSchema.parse(e)),
      new AbortController().signal,
      undefined,
      [...events],
      () => true,
    );
  await run();
  assert.equal(events.at(-1)?.type, "pause");
  assert.throws(() => assembleProject(flow, events, "test"));
  events.push({
    type: "done",
    id: "n7",
    text: "ok",
    approval: { at: 1, choice: "approve", comment: "accepted" },
    contract: approved,
  });
  await run();
  assert.equal(calls, 3);
  assert.equal(
    events.filter((e) => e.id === "n3" && e.type === "done").length,
    1,
  );
  const { contents, accepted } = assembleProject(flow, events, "test");
  assert.equal(accepted, true);
  assert.deepEqual(JSON.parse(contents["shared/contract.json"]), approved);
  const manifest = JSON.parse(contents["manifest.json"]);
  for (const [path, round] of [
    ["frontend/src/style.css", 1],
    ["frontend/src/App.tsx", 2],
    ["backend/src/index.ts", 1],
  ]) {
    assert.ok(contents[path]);
    assert.equal(
      manifest.files.find((f: { path: string }) => f.path === path).round,
      round,
    );
  }
});
