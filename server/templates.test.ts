import { test } from "node:test";
import assert from "node:assert/strict";
import { example, validFlowSchema, type Flow } from "../shared/flow.ts";
import {
  createStep,
  insertTemplate,
  nodePresets,
  templates,
  type Role,
} from "../shared/templates.ts";
import { execute } from "./engine.ts";
import { callHash } from "./tools.ts";

test("every library role is runnable, independent and editable", () => {
  for (const role of Object.keys(nodePresets) as Role[]) {
    const step = createStep(role, { x: 80, y: 200 });
    const other = createStep(role, { x: 10, y: 30 });
    assert.notEqual(step.id, other.id);
    assert.equal(step.role, role);
    assert.equal(step.modelId, undefined);
    assert.deepEqual(step.position, { x: 80, y: 200 });
    if (role === "condition" || role === "tool") {
      assert.throws(() =>
        validFlowSchema.parse({ task: "test", steps: [step], links: [] }),
      );
      continue;
    }
    validFlowSchema.parse({ task: "test", steps: [step], links: [] });
    step.prompt = "edited";
    assert.notEqual(other.prompt, "edited");
  }
});

test("all workflow templates form valid graphs and pass direct upstream results", async () => {
  for (const { flow } of templates) {
    const parsed = validFlowSchema.parse(flow);
    const seen = new Set<string>();
    const history: import("../shared/flow.ts").RunEvent[] = [];
    async function attempt() {
      await execute(
        parsed,
        async (step, task, upstream) => {
          const parents = flow.links
            .filter((link) => link.target === step.id)
            .map((link) => link.source);
          assert.deepEqual(Object.keys(upstream).sort(), parents.sort());
          assert.equal(task, flow.task);
          assert.notEqual(step.role, "approval");
          assert.equal(seen.has(step.id), false);
          seen.add(step.id);
          if (step.role === "toolPlan")
            return JSON.stringify({ name: "text_stats" });
          if (step.format)
            return JSON.stringify({ summary: "test", items: ["item"] });
          if (step.role === "condition")
            return JSON.stringify({ passed: true, feedback: "ok" });
          return step.id;
        },
        (event) => history.push(event),
        new AbortController().signal,
        undefined,
        history.slice(),
      );
    }
    await attempt();
    for (const approval of flow.steps.filter((s) => s.role === "approval")) {
      assert.equal(history.at(-1)?.type, "pause");
      assert.equal(history.at(-1)?.id, approval.id);
      const call = history.find((e) => e.call)?.call;
      history.push({
        type: "done",
        id: approval.id,
        text: "approved",
        approval: {
          choice: "approve",
          comment: "",
          at: 1,
          callHash: call ? callHash(call) : undefined,
        },
      });
      seen.add(approval.id);
      await attempt();
    }
    assert.equal(history.at(-1)?.type, "finish");
    for (const e of history) if (e.receipt) seen.add(e.id!);
    assert.equal(
      seen.size,
      flow.steps.length - flow.links.filter((e) => e.branch === "fail").length,
    );
  }
});

test("inserted blocks retain wiring, do not overwrite the canvas and respect graph limits", () => {
  const flow: Flow = structuredClone(example);
  flow.task = "my task";
  flow.steps[1].modelId = crypto.randomUUID();
  for (const { flow: block } of templates) {
    const result = insertTemplate(flow, block);
    validFlowSchema.parse(result);
    assert.equal(result.task, flow.task);
    assert.deepEqual(result.steps.slice(0, 4), flow.steps);
    assert.deepEqual(result.links.slice(0, 4), flow.links);
    const ids = new Map(
      block.steps.map((s, i) => [s.id, result.steps[i + 4].id]),
    );
    assert.deepEqual(
      result.links.slice(4),
      block.links.map((link) => ({
        ...link,
        source: ids.get(link.source),
        target: ids.get(link.target),
      })),
    );
    assert.ok(result.steps.slice(4).every((s) => s.position.x > 610));
    if (block.steps.some((s) => s.role === "static"))
      assert.throws(() => insertTemplate(result, block), /静态检查/);
  }
  const full = insertTemplate(insertTemplate(flow, example), example);
  validFlowSchema.parse(full);
  const large = insertTemplate(full, example);
  validFlowSchema.parse(large);
  assert.equal(large.steps.length, 16);
});
