import { test } from "node:test";
import assert from "node:assert/strict";
import { validFlowSchema, type RunEvent } from "../shared/flow.ts";
import { feedbackFlow, templates } from "../shared/templates.ts";
import { replaceStep, deleteStep } from "../shared/replace.ts";
import { execute } from "./engine.ts";

const template = (name: string) =>
  structuredClone(templates.find((t) => t.name === name)!.flow);
const front = template("前端页面开发");
for (const pass of [true, false]) {
  test(
    "expanded frontend rejoins the original backend after " +
      (pass ? "passing" : "exhausting revisions"),
    async () => {
      const original = template("全栈功能开发");
      original.steps[2].modelId = crypto.randomUUID();
      original.steps[2].maxOutputTokens = 5100;
      original.steps[2].prompt = "build my view";
      const snapshot = structuredClone(original);
      const { flow, active } = replaceStep(original, "n3", front);
      assert.deepEqual(original, snapshot);
      validFlowSchema.parse(flow);
      assert.equal(flow.steps.length, 10);
      assert.equal(flow.task, original.task);
      assert.equal(flow.context, original.context);
      const web = flow.steps.find((s) => s.id === active)!;
      assert.equal(web.modelId, original.steps[2].modelId);
      assert.equal(web.maxOutputTokens, 5100);
      assert.equal(web.prompt, "build my view");
      const backend = flow.steps.find((s) => s.id === "n4")!;
      assert.deepEqual(backend, {
        ...original.steps[3],
        position: backend.position,
      });
      assert.ok(
        !flow.links.some((e) => e.source === "n3" || e.target === "n3"),
      );
      const leaf = flow.links.find(
        (e) => e.branch === (pass ? "pass" : "fail"),
      )!.target;
      const history: RunEvent[] = [];
      const invoked: string[] = [];
      const run = () =>
        execute(
          flow,
          async (step, task, upstream, _signal, _metrics, ctx) => {
            invoked.push(step.id);
            assert.equal(task, original.task);
            assert.equal(ctx?.shared, original.context);
            if (step.role === "condition")
              return JSON.stringify({
                passed: pass,
                // Each failed revision represents a new diagnostic. A truly
                // repeated diagnostic is covered by runtime.test and must
                // terminate the repair loop early.
                feedback: "check form " + (ctx?.round ?? 1),
                targets: pass ? [] : [active],
              });
            if (step.format)
              return JSON.stringify({ summary: "contract", items: ["id"] });
            if (step.id === active) {
              assert.ok(ctx?.ancestors?.n1);
              return "view " + ctx.round;
            }
            if (step.id === "n5") {
              assert.deepEqual(
                Object.keys(upstream).sort(),
                ["n4", leaf].sort(),
              );
              assert.equal(
                ctx?.ancestors?.[active]?.output,
                pass ? "view 1" : "view 3",
              );
            }
            return step.id;
          },
          (e) => history.push(e),
          new AbortController().signal,
          undefined,
          history.slice(),
        );
      await run();
      assert.equal(history.at(-1)?.type, "pause");
      history.push({
        type: "done",
        id: "n2",
        text: "approved",
        approval: { choice: "approve", comment: "", at: 1 },
      });
      await run();
      assert.equal(history.at(-1)?.type, "finish");
      assert.equal(invoked.filter((id) => id === "n4").length, 1);
      assert.equal(invoked.filter((id) => id === active).length, pass ? 1 : 3);
      assert.deepEqual(invoked.slice(-2), ["n5", "n6"]);
    },
  );
}
test("replacement preserves conditional entries, rejects incompatible templates and never splices deleted edges", () => {
  const full = template("全栈功能开发");
  const next = replaceStep(full, "n3", front).flow;
  validFlowSchema.parse(replaceStep(next, "n4", template("后端接口设计")).flow);
  assert.throws(
    () => replaceStep(full, "n3", template("本地静态检查")),
    /静态检查/,
  );
  assert.throws(() => replaceStep(feedbackFlow, "n4", full), /条件出口/);
  const mixed = structuredClone(feedbackFlow);
  mixed.links.push({ source: "n1", target: "n5" });
  validFlowSchema.parse(mixed);
  assert.throws(() => replaceStep(mixed, "n4", front), /其他上游/);
  const expanded = replaceStep(feedbackFlow, "n5", front).flow;
  validFlowSchema.parse(expanded);
  assert.deepEqual(
    expanded.links
      .filter((e) => e.source === "n4")
      .map((e) => e.branch)
      .sort(),
    ["fail", "pass"],
  );
  validFlowSchema.parse(replaceStep(feedbackFlow, "n2", front).flow);
  const after = deleteStep(full, "n3");
  assert.deepEqual(
    after.links,
    full.links.filter((e) => e.source !== "n3" && e.target !== "n3"),
  );
  assert.equal(after.steps.length, 5);
  assert.throws(() => deleteStep(template("本地静态检查"), "n-static"), /保留/);
});
