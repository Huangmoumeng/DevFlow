import type { Edge } from "@xyflow/react";
import type { ModelPickerProps } from "../models";
import type { CardNode } from "./use-workflow-editor";

// React Flow detects changed nodes and edges by object identity. Cache only
// the last presentation for each immutable input in this canvas.
export function createCanvasProjection() {
  const cards = new WeakMap<CardNode, CardNode>();
  const lines = new WeakMap<Edge, Edge>();
  function card(
    node: CardNode,
    picker: ModelPickerProps,
    active: boolean,
    status: CardNode["data"]["status"],
  ) {
    const cached = cards.get(node);
    if (
      cached &&
      cached.data.picker === picker &&
      cached.data.active === active &&
      cached.data.status === status
    )
      return cached;
    const next: CardNode = {
      ...node,
      data: { ...node.data, picker, active, status },
    };
    cards.set(node, next);
    return next;
  }
  function line(edge: Edge, long: boolean, animated: boolean) {
    const cached = lines.get(edge);
    if (
      cached &&
      (cached.type === "smoothstep") === long &&
      cached.animated === animated
    )
      return cached;
    // Turn just above the join for long parallel branches.
    const next = {
      ...edge,
      ...(long
        ? {
            type: "smoothstep",
            pathOptions: { stepPosition: 1, offset: 24, borderRadius: 12 },
          }
        : {}),
      className: edge.sourceHandle ? "branch-" + edge.sourceHandle : undefined,
      animated,
    };
    lines.set(edge, next);
    return next;
  }
  return { card, line };
}
