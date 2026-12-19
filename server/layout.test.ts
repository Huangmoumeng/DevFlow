import { test } from "node:test";
import assert from "node:assert/strict";
import { example, modelRole, type Flow } from "../shared/flow.ts";
import { layoutFlow } from "../shared/layout.ts";
import { insertTemplate, templates } from "../shared/templates.ts";
import { replaceStep } from "../shared/replace.ts";

function verify(flow: Flow) {
  const positions = new Map(flow.steps.map((s) => [s.id, s.position]));
  for (const { source, target } of flow.links) {
    assert.ok(positions.get(target)!.y > positions.get(source)!.y);
  }
  for (const [i, a] of flow.steps.entries())
    for (const b of flow.steps.slice(i + 1)) {
      const dx = Math.abs(a.position.x - b.position.x);
      const dy = Math.abs(a.position.y - b.position.y);
      const upper = a.position.y < b.position.y ? a : b;
      const cardHeight =
        upper.role === "condition" ? 136 : modelRole(upper) ? 112 : 80;
      assert.ok(
        dx >= 250 || dy >= cardHeight,
        a.label + " overlaps " + b.label,
      );
    }
  assert.deepEqual(
    layoutFlow(flow),
    flow,
    "arranging a second time must not move nodes",
  );
}

test("both replacement orders create the same parallel lanes and centered review", () => {
  const template = (name: string) =>
    templates.find((t) => t.name === name)!.flow;
  const stacks = [
    ["n3", "前端页面开发"],
    ["n4", "后端接口设计"],
  ];
  const results = [];
  for (const order of [stacks, [...stacks].reverse()]) {
    let flow = template("全栈功能开发");
    for (const [id, name] of order)
      flow = replaceStep(flow, id, template(name)).flow;
    verify(flow);
    const pos = (role: string) =>
      flow.steps.find((s) => s.role === role)!.position;
    assert.equal(pos("web").y, pos("api").y);
    assert.ok(pos("web").x < pos("api").x);
    const outputs = flow.links
      .filter((e) => e.target === "n5")
      .map((e) => flow.steps.find((s) => s.id === e.source)!.position.x);
    assert.equal(outputs.length, 5);
    assert.equal(
      pos("review").x,
      (Math.min(...outputs) + Math.max(...outputs)) / 2,
    );
    for (const gate of flow.steps.filter((s) => s.role === "condition")) {
      const exits = (branch: string) =>
        flow.links
          .filter((e) => e.source === gate.id && e.branch === branch)
          .map((e) => flow.steps.find((s) => s.id === e.target)!.position.x);
      assert.ok(Math.max(...exits("pass")) < Math.min(...exits("fail")));
      assert.equal(
        gate.position.x,
        gate.label === "页面验收" ? pos("web").x : pos("api").x,
      );
    }
    results.push(
      flow.steps.map((s) => [s.label, s.position.x, s.position.y]).sort(),
    );
  }
  assert.deepEqual(results[0], results[1]);
});
test("layout packs independent templates and disconnected draft cards without changing graph data", () => {
  let flow = structuredClone(example);
  for (const t of templates) {
    if (!t.flow.steps.some((s) => s.role === "static"))
      flow = insertTemplate(flow, t.flow);
  }
  for (let i = 0; i < 15; i++)
    flow.steps.push({ ...example.steps[0], id: "nsingle" + i });
  for (const step of flow.steps) step.position = { x: 0, y: 0 };
  const original = structuredClone(flow);
  const laid = layoutFlow(flow);
  verify(laid);
  assert.deepEqual(flow, original);
  assert.deepEqual(
    {
      ...laid,
      steps: laid.steps.map((s) => ({ ...s, position: { x: 0, y: 0 } })),
    },
    original,
  );
});
