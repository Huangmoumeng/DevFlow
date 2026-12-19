import { graphLayers, modelRole, type Flow, type Step } from "./flow.ts";

// Card dimensions in web/style.css, models.css and feedback.css.
const width = 250;
const column = width + 42;
const laneGap = 70;
function height(step: Step) {
  return step.role === "condition" ? 136 : modelRole(step) ? 112 : 80;
}

type Vertex = {
  step: Step;
  incoming: { parent: Vertex; port: number }[];
  children: Vertex[];
  row: number;
  order: number;
  x: number;
  y: number;
};

function center(nodes: Vertex[]) {
  const xs = nodes.map((n) => n.x);
  return (Math.min(...xs) + Math.max(...xs)) / 2;
}

function distance(a: Vertex, b: Vertex) {
  // Leave extra whitespace between outputs of independent branches.
  return (
    column +
    (a.incoming.length === 1 &&
    b.incoming.length === 1 &&
    a.incoming[0].parent !== b.incoming[0].parent
      ? laneGap
      : 0)
  );
}

// Keep the row in order while staying as close to the requested column
// centers as possible. Adjacent groups that collide move together.
function place(row: Vertex[], ideal: number[]) {
  const offsets: number[] = [];
  const groups: { start: number; count: number; mean: number }[] = [];
  for (let i = 0; i < row.length; i++) {
    offsets[i] = i ? offsets[i - 1] + distance(row[i - 1], row[i]) : 0;
    const group = { start: i, count: 1, mean: ideal[i] - offsets[i] };
    while (groups.length && groups.at(-1)!.mean > group.mean) {
      const prev = groups.pop()!;
      group.mean =
        (prev.mean * prev.count + group.mean * group.count) /
        (prev.count + group.count);
      group.count += prev.count;
      group.start = prev.start;
    }
    groups.push(group);
  }
  for (const g of groups)
    for (let i = g.start; i < g.start + g.count; i++)
      row[i].x = Math.round(offsets[i] + g.mean);
}

function arrange(rows: Vertex[][]) {
  let widest = 0;
  let y = 0;
  for (const [r, row] of rows.entries()) {
    for (const node of row) {
      // Respect the source handles and keep siblings together. Previous x is
      // the tie breaker so replacing either parallel branch first works.
      node.order =
        node.incoming.reduce(
          (sum, { parent, port }) => sum + parent.order + port,
          0,
        ) / (node.incoming.length || 1);
    }
    row.sort(
      (a, b) => a.order - b.order || a.step.position.x - b.step.position.x,
    );
    if (row.length > rows[widest].length) widest = r;
    for (const [i, v] of row.entries()) {
      v.order = i - (row.length - 1) / 2;
      v.y = y;
    }
    y += Math.max(...row.map((v) => height(v.step))) + 52;
    if (rows[r + 1]?.some((v) => v.incoming.length >= 4)) y += 32;
  }
  // Anchor the widest level. Center forks over their children and joins
  // under their inputs. A short branch stays in its own outer column.
  const base = rows[widest];
  place(
    base,
    base.map(() => 0),
  );
  for (let r = widest - 1; r >= 0; r--) {
    const row = rows[r];
    const below = rows[r + 1];
    const ideal = row.map((v) => {
      const near = v.children.filter((child) => child.row === r + 1);
      if (near.length) return center(near);
      if (v.order === 0) return center(below);
      return v.order < 0 ? below[0].x - column : below.at(-1)!.x + column;
    });
    if (row.length === 1 && below.length > 1) ideal[0] = center(base);
    place(row, ideal);
  }
  for (let r = widest + 1; r < rows.length; r++) {
    const row = rows[r];
    place(
      row,
      row.map((v) => center(v.incoming.map((e) => e.parent))),
    );
  }
}

// Layout changes coordinates only, never the execution order, node IDs or wiring.
export function layoutFlow(flow: Flow): Flow {
  const nodes = new Map<string, Vertex>();
  for (const step of flow.steps)
    nodes.set(step.id, {
      step,
      incoming: [],
      children: [],
      row: 0,
      order: 0,
      x: 0,
      y: 0,
    });
  const layers = graphLayers(flow);
  for (const [r, ids] of layers.entries())
    for (const id of ids) nodes.get(id)!.row = r;
  for (const { source, target, branch } of flow.links) {
    const parent = nodes.get(source)!;
    const child = nodes.get(target)!;
    parent.children.push(child);
    child.incoming.push({
      parent,
      port: branch === "pass" ? -0.25 : branch === "fail" ? 0.25 : 0,
    });
  }
  // Arrange disconnected workflows independently so sibling rows never interleave.
  const pending = new Set(nodes.values());
  const components: {
    list: Vertex[];
    left: number;
    width: number;
    height: number;
  }[] = [];
  for (const root of pending) {
    const queue = new Set([root]);
    const rows: Vertex[][] = [];
    for (const v of queue) {
      pending.delete(v);
      (rows[v.row] ??= []).push(v);
      for (const child of v.children) queue.add(child);
      for (const { parent } of v.incoming) queue.add(parent);
    }
    arrange(rows);
    const list = [...queue];
    const left = Math.min(...list.map((v) => v.x));
    components.push({
      list,
      left,
      width: Math.max(...list.map((v) => v.x)) - left + width,
      height: Math.max(...list.map((v) => v.y + height(v.step))),
    });
  }
  const wrap = Math.sqrt(
    components.reduce(
      (area, c) => area + (c.width + 100) * (c.height + 100),
      0,
    ) * 1.6,
  );
  let x = 0,
    y = 0,
    bottom = 0;
  for (const c of components) {
    if (x && x + c.width > wrap) {
      x = 0;
      y = bottom + 100;
    }
    for (const v of c.list) {
      v.x += x - c.left;
      v.y += y;
    }
    x += c.width + 100;
    bottom = Math.max(bottom, y + c.height);
  }
  return {
    ...flow,
    steps: flow.steps.map((step) => {
      const { x, y } = nodes.get(step.id)!;
      return { ...step, position: { x, y } };
    }),
  };
}
