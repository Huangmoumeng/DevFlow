import { type Flow, type Step, modelRole, validateGraph } from "./flow.ts";

export function deleteStep(flow: Flow, id: string): Flow {
  if (flow.steps.length <= 1) throw Error("请至少保留一个节点");
  return {
    ...flow,
    steps: flow.steps.filter((s) => s.id !== id),
    links: flow.links.filter((e) => e.source !== id && e.target !== id),
  };
}

// Keep external branches on entry. A multi-exit template joins at the old
// consumers, which see only the paths actually taken by the runtime.
export function replaceStep(flow: Flow, id: string, block: Flow) {
  const old = flow.steps.find((s) => s.id === id);
  if (!old) throw Error("未找到所选节点");
  if (flow.steps.length - 1 + block.steps.length > 12)
    throw Error("替换后超过 12 个节点");
  const incoming = flow.links.filter((e) => e.target === id);
  const outgoing = flow.links.filter((e) => e.source === id);
  const roots = block.steps.filter(
    (s) => !block.links.some((e) => e.target === s.id),
  );
  const leaves = block.steps.filter(
    (s) => !block.links.some((e) => e.source === s.id),
  );
  const matching = block.steps.find(
    (s) => s.role === old.role && modelRole(s) && modelRole(old),
  );
  const ids = new Map(
    block.steps.map((s) => [s.id, "n" + crypto.randomUUID()]),
  );
  const mapped = (s: Step) => ids.get(s.id)!;
  const links = flow.links.filter((e) => e.source !== id && e.target !== id);
  for (const e of incoming)
    for (const root of roots) links.push({ ...e, target: mapped(root) });
  for (const e of outgoing) {
    // Replacing a guard edge by a normal edge at a mixed join could make
    // an unrelated active parent trigger a previously blocked path.
    if (
      e.branch &&
      flow.links.some((l) => l.target === e.target && l.source !== id)
    )
      throw Error("条件出口还连接其他上游，请先拆分汇合节点");
    const exits = e.branch
      ? leaves.filter((s) =>
          block.links.some((l) => l.target === s.id && l.branch === e.branch),
        )
      : leaves;
    if (!exits.length) throw Error("原节点有条件出口，请选带对应分支的模板");
    for (const leaf of exits)
      links.push({ source: mapped(leaf), target: e.target });
  }
  for (const e of block.links)
    links.push({
      ...e,
      source: ids.get(e.source)!,
      target: ids.get(e.target)!,
    });
  const downstream = new Set(outgoing.map((e) => e.target));
  for (const node of downstream)
    for (const e of flow.links) if (e.source === node) downstream.add(e.target);
  const top = Math.min(...block.steps.map((s) => s.position.y));
  const height = Math.max(...block.steps.map((s) => s.position.y)) - top;
  const rest = flow.steps
    .filter((s) => s.id !== id)
    .map((s) => {
      if (!downstream.has(s.id)) return s;
      const direct = outgoing.some((e) => e.target === s.id);
      return {
        ...s,
        position: { ...s.position, y: s.position.y + height },
        ...(direct && (s.role === "condition" || s.role === "review")
          ? { includeAncestors: true }
          : {}),
      };
    });
  // Leave a clear route for the parallel branch to the downstream join.
  const sibling = rest.find(
    (s) => Math.abs(s.position.y - old.position.y) < 130,
  );
  const spread = Math.max(
    ...block.steps.map((s) => Math.abs(s.position.x - roots[0].position.x)),
  );
  const shift =
    sibling && spread
      ? Math.sign(old.position.x - sibling.position.x) * (spread + 90)
      : 0;
  const dx = old.position.x - roots[0].position.x + shift;
  const dy = old.position.y - top;
  const overlaps = (offset: number) =>
    block.steps.some((s) =>
      rest.some(
        (other) =>
          Math.abs(other.position.y - s.position.y - dy) < 155 &&
          Math.abs(other.position.x - s.position.x - offset) < 280,
      ),
    );
  let x = dx;
  for (let col = 1; overlaps(x); col++) {
    if (col > 2 * rest.length * block.steps.length + 4)
      throw Error("画布过于拥挤，请移动节点后再试");
    x = dx + (col % 2 === 1 ? -1 : 1) * Math.ceil(col / 2) * 320;
  }
  const inserted = block.steps.map((s) => ({
    ...s,
    id: mapped(s),
    position: { x: s.position.x + x, y: s.position.y + dy },
    ...(matching === s ? { modelId: old.modelId, prompt: old.prompt } : {}),
    ...((roots.includes(s) || s === matching) &&
    incoming.length &&
    modelRole(s) &&
    s.role !== "toolPlan"
      ? { includeAncestors: true }
      : {}),
  }));
  const result = { ...flow, steps: [...rest, ...inserted], links };
  validateGraph(result);
  return { flow: result, active: mapped(matching ?? roots[0]) };
}
