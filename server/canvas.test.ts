import assert from "node:assert/strict";
import test from "node:test";
import { connectionValidator, example } from "../shared/flow.ts";
import { createCanvasProjection } from "../web/studio/canvas-projection.ts";
import type { CardNode } from "../web/studio/use-workflow-editor.ts";
import type { ModelPickerProps } from "../web/models.tsx";

const picker: ModelPickerProps = {
  defaultMode: "demo",
  locked: false,
  catalog: { models: [] },
  choose: () => {},
  add: () => {},
};

test("P4.7 dragging one of 200 nodes preserves the other 199 identities", () => {
  const view = createCanvasProjection();
  const nodes = Array.from({ length: 200 }, (_, i): CardNode => ({
    id: "n" + i,
    position: { x: i, y: 0 },
    type: "agent",
    data: { step: { ...example.steps[0], id: "n" + i } },
  }));
  const render = () => nodes.map((n) => view.card(n, picker, false, undefined));
  const before = render();
  nodes[80] = { ...nodes[80], position: { x: 80, y: 244 }, dragging: true };
  const moved = render();
  assert.equal(moved.filter((node, i) => node === before[i]).length, 199);
  assert.equal(moved[80].position.y, 244);
  const active = view.card(nodes[80], picker, true, undefined);
  assert.notEqual(active, moved[80]);
  assert.equal(active.data.active, true);
  const done = view.card(nodes[80], picker, true, "done");
  assert.equal(done.data.status, "done");
  const locked = { ...picker, locked: true };
  assert.equal(view.card(nodes[80], locked, true, "done").data.picker, locked);
  const changed = {
    ...nodes[80],
    data: { step: { ...nodes[80].data.step, modelId: "local" } },
  };
  assert.equal(
    view.card(changed, locked, true, "done").data.step.modelId,
    "local",
  );
  assert.equal(nodes[80].data.picker, undefined);
});

test("P4.7 edge geometry, animation and selection invalidate only affected edges", () => {
  const view = createCanvasProjection();
  const edge = { id: "e", source: "n1", target: "n2", sourceHandle: "pass" };
  const short = view.line(edge, false, false);
  assert.equal(view.line(edge, false, false), short);
  const long = view.line(edge, true, false);
  assert.notEqual(short, long);
  assert.equal(long.type, "smoothstep");
  assert.equal(long.className, "branch-pass");
  assert.equal(view.line(edge, true, true).animated, true);
  assert.equal(
    view.line({ ...edge, selected: true }, false, false).selected,
    true,
  );
  assert.equal(view.line(edge, false, false).type, undefined);
});

test("P4.7 connector validation follows the latest graph including branches", () => {
  const chain = Array.from({ length: 199 }, (_, i) => ({
    source: "n" + i,
    target: "n" + (i + 1),
  }));
  const validate = connectionValidator([
    ...chain,
    { source: "n20", target: "n200" },
  ]);
  assert.match(validate({ source: "n199", target: "n0" })!, /循环/);
  assert.match(validate({ source: "n200", target: "n1" })!, /循环/);
  assert.match(validate({ source: "n20", target: "n200" })!, /重复/);
  assert.match(validate({ source: "n20", target: "n20" })!, /自身/);
  assert.equal(validate({ source: "n200", target: "n199" }), undefined);
  assert.equal(
    connectionValidator(chain)({ source: "n200", target: "n1" }),
    undefined,
  );
});
