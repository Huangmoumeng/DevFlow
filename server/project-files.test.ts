import test from "node:test";
import assert from "node:assert/strict";
import { buildProject } from "../shared/project.ts";
import {
  assembleProject,
  mergeFiles,
  projectContents,
} from "../shared/project-files.ts";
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
    assert.ok(schema.json_schema.schema.required.includes("deleted"));
    assert.equal(
      schema.json_schema.schema.properties.deleted.items.pattern,
      schema.json_schema.schema.properties.files.items.properties.path.pattern,
    );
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
test("deletions must match a previous file exactly, may not remove an entry or collide with writes", () => {
  const first = mergeFiles("web", demoFiles(true, 1));
  const path = "frontend/src/style.css";
  const remove = { summary: "remove", files: [], deleted: [path] };
  const next = mergeFiles("web", remove, first);
  assert.deepEqual(next.files, [first.files[0]]);
  assert.equal(first.files.length, 2);
  assert.throws(() => mergeFiles("web", remove));
  assert.throws(() => mergeFiles("web", remove, next));
  assert.throws(() =>
    mergeFiles("web", { ...remove, files: [first.files[1]] }, first),
  );
  assert.throws(() =>
    mergeFiles(
      "web",
      { ...remove, files: [{ path: "frontend/src/Style.css", content: "x" }] },
      first,
    ),
  );
  for (const deleted of [
    [],
    [path, path],
    ["frontend/src/App.tsx"],
    ["frontend/src/STYLE.css"],
    ["frontend/src/main.tsx"],
    ["frontend/src/../src/style.css"],
    ["backend/src/index.ts"],
  ]) {
    assert.throws(() => mergeFiles("web", { ...remove, deleted }, first));
  }
  const restored = mergeFiles(
    "web",
    { summary: "restore", files: [first.files[1]] },
    next,
  );
  assert.equal(restored.files.length, 2);
  assert.equal(restored.deleted, undefined);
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
      if (c?.round === 1) {
        const draft = demoFiles(true, 1);
        draft.files.push({
          path: "frontend/src/old.ts",
          content: "export const old = 1;",
        });
        return JSON.stringify(draft);
      }
      return JSON.stringify({
        summary: "revision",
        deleted: ["frontend/src/old.ts"],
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
  const old = "frontend/src/old.ts";
  assert.equal(Object.hasOwn(contents, old), false);
  assert.equal(
    manifest.files.some((f: { path: string }) => f.path === old),
    false,
  );
  assert.deepEqual(manifest.deletions, [{ path: old, nodeId: "n2", round: 2 }]);
  const snapshots = events.filter((e) => e.id === "n2" && e.type === "done");
  assert.ok(snapshots[0].text!.includes(old));
  assert.deepEqual(JSON.parse(snapshots[1].text!).deleted, [old]);
  const latest = projectContents(
    flow,
    events.filter((e) => e !== snapshots[0]),
    approved,
  );
  assert.equal(Object.hasOwn(latest, old), false);
  assert.equal(
    latest["frontend/src/style.css"],
    contents["frontend/src/style.css"],
  );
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
