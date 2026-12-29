import test from "node:test";
import assert from "node:assert/strict";
import { execute, type Agent } from "./engine.ts";
import { verifyProject, type Verifier } from "./verification.ts";
import { checkNames, type Verification } from "../shared/verification.ts";
import { buildProject } from "../shared/project.ts";
import {
  runEventSchema,
  validateGraph,
  type RunEvent,
} from "../shared/flow.ts";
import { assembleProject } from "../shared/project-files.ts";
import { taskContract, demoFiles } from "./file-demo.ts";
const success: Verification = {
  checks: checkNames.map((stage) => ({ stage, ms: 1 })),
  ms: 6,
};
const obsolete = "frontend/src/obsolete.ts";
function setup(expected = /TS2322/) {
  const flow = buildProject("files", "test");
  flow.execution!.verifyProject = true;
  const events: RunEvent[] = [
    {
      type: "done",
      id: "n1",
      contract: taskContract,
      text: JSON.stringify(taskContract),
    },
    {
      type: "done",
      id: "n7",
      approval: { choice: "approve", at: 1, comment: "" },
      text: "ok",
    },
  ];
  const calls: string[] = [];
  const agent: Agent = async (step, _t, _u, _s, _m, c) => {
    calls.push(step.role);
    if (step.format === "files") {
      const bundle = demoFiles(step.role === "web", c!.round);
      if (step.role === "web" && c?.round === 1)
        bundle.files.push({
          path: obsolete,
          content: "const bad: number = 'broken';",
        });
      if (c?.round === 2) {
        if (step.role === "web") {
          assert.match(c.feedback!, expected);
          return JSON.stringify({
            summary: "移除废弃模块",
            files: [],
            deleted: [obsolete],
          });
        } else {
          assert.match(c.feedback!, expected);
        }
      }
      return JSON.stringify(bundle);
    }
    if (step.role === "condition") {
      assert.ok(c?.verification?.checks.length === 6);
      return JSON.stringify({ passed: true, feedback: "ok", targets: [] });
    }
    return "ok";
  };
  const run = (verify?: Verifier) =>
    execute(
      flow,
      agent,
      (e) => events.push(runEventSchema.parse(e)),
      new AbortController().signal,
      undefined,
      [...events],
      () => true,
      verify,
    );
  return { flow, events, calls, run };
}
async function rework(verify: Verifier) {
  const { flow, events, calls, run } = setup();
  await run(verify);
  const decisions = events.filter((e) => e.decision);
  assert.equal(events.filter((e) => e.type === "verified").length, 2);
  assert.deepEqual(decisions[0].decision?.targets, ["n2"]);
  assert.match(decisions[0].decision!.feedback, /TS2322/);
  assert.equal(decisions[1].branch, "pass");
  assert.deepEqual(
    decisions[1].verification?.checks.map((c) => c.stage),
    checkNames,
  );
  assert.ok(
    decisions[1].verification?.checks.every((c) => c.error === undefined),
  );
  assert.equal(calls.filter((x) => x === "api").length, 1);
  assert.equal(calls.filter((x) => x === "web").length, 2);
  assert.equal(calls.filter((x) => x === "condition").length, 1);
  const output = assembleProject(flow, events, "ok");
  assert.equal(output.execution, "passed");
  assert.ok(output.contents["frontend/src/style.css"]);
  assert.equal(Object.hasOwn(output.contents, obsolete), false);
  const manifest = JSON.parse(output.contents["manifest.json"]);
  assert.equal(manifest.execution, "passed");
  assert.deepEqual(manifest.deletions, [
    { path: obsolete, nodeId: "n2", round: 2 },
  ]);
}
const failure: Verification = {
  checks: [
    { stage: "backend", ms: 5 },
    { stage: "frontend", ms: 2, error: "TS2322" },
  ],
  ms: 5,
};
test("backend diagnostics do not regenerate the frontend", async () => {
  const { calls, run, events } = setup(/TS2304/);
  let first = true;
  await run(async () => {
    if (!first) return success;
    first = false;
    return {
      checks: [
        { stage: "backend", ms: 1, error: "TS2304" },
        { stage: "frontend", ms: 1 },
      ],
      ms: 2,
    };
  });
  assert.deepEqual(events.find((e) => e.decision)?.decision?.targets, ["n3"]);
  assert.equal(calls.filter((c) => c === "web").length, 1);
  assert.equal(calls.filter((c) => c === "api").length, 2);
});

test("three injected diagnostics target only the responsible file writer", async () => {
  const cases = [
    { stage: "frontend" as const, error: "TS2322 类型错误", target: "n2" },
    { stage: "backend" as const, error: "TS2304 缺失导入", target: "n3" },
    {
      stage: "frontend" as const,
      error: "TS2339 契约字段不存在",
      target: "n2",
    },
  ];
  for (const scenario of cases) {
    const { events, run } = setup(new RegExp(scenario.error.split(" ")[0]));
    let first = true;
    await run(async () => {
      if (!first) return success;
      first = false;
      return {
        checks: checkNames.slice(0, 2).map((stage) => ({
          stage,
          ms: 1,
          ...(stage === scenario.stage ? { error: scenario.error } : {}),
        })),
        ms: 2,
      };
    });
    assert.deepEqual(
      events.find((event) => event.decision)?.decision?.targets,
      [scenario.target],
    );
    assert.equal(events.filter((event) => event.type === "verified").length, 2);
  }
});
test("target only failed file writer, recheck before model review", () =>
  rework(async (files) => (files[obsolete] ? failure : success)));
test("verification unavailable stops without rewriting files; resume rechecks", async () => {
  const { events, run, calls } = setup();
  await assert.rejects(run(), { code: "verification_unavailable" });
  await run(async () => success);
  assert.equal(calls.filter((x) => x === "api").length, 1);
  assert.equal(events.at(-1)?.type, "finish");
});
test("failure after bounded repair cannot be overruled by model", async () => {
  const { flow, events, calls, run } = setup();
  flow.steps.find((step) => step.role === "condition")!.maxRevisions = 0;
  await run(async () => failure);
  assert.equal(calls.includes("condition"), false);
  assert.equal(assembleProject(flow, events, "fail").execution, "failed");
  assert.equal(assembleProject(flow, events, "fail").accepted, false);
  flow.links = flow.links.filter((l) => l.source !== "n7");
  assert.throws(() => validateGraph(flow));
});
test(
  "real sandbox repairs only frontend then starts app and Chromium",
  { skip: process.env.DEVFLOW_TEST_VERIFY !== "1" },
  () => rework(verifyProject),
);
