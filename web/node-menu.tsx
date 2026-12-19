import { useEffect, useRef } from "react";
import { Trash2, Workflow, X } from "lucide-react";
import { templates } from "../shared/templates";
import { prepareReplacement } from "../shared/replace";
import type { Flow, Step } from "../shared/flow";
import "./node-menu.css";

export function NodeMenu({
  node,
  flow,
  point,
  apply,
  remove,
  close,
}: {
  node: Step;
  flow: Flow;
  point: { x: number; y: number };
  apply: (next: Flow, active: string, name: string) => void;
  remove: () => void;
  close: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const outside = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) close();
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", escape);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", escape);
      window.removeEventListener("resize", close);
    };
  }, [close]);
  return (
    <div
      ref={root}
      className="node-menu"
      role="dialog"
      aria-label="节点操作"
      style={{
        left: Math.max(10, Math.min(point.x, window.innerWidth - 302)),
        top: Math.max(10, Math.min(point.y, window.innerHeight - 506)),
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div className="line">
        <strong>{node.label}</strong>
        <button aria-label="关闭节点操作" onClick={close}>
          <X />
        </button>
      </div>
      <p>用模板替换 · 接回上下游并自动布局</p>
      {templates.map(({ flow: block, name }) => {
        let next: ReturnType<typeof prepareReplacement> | undefined;
        let reason = "";
        try {
          next = prepareReplacement(flow, node.id, block);
        } catch (e) {
          reason = (e as Error).message;
        }
        return (
          <button
            key={name}
            disabled={!next}
            title={reason || "保留当前需求和同角色的模型与提示词"}
            aria-label={"替换为" + name}
            onClick={() => {
              if (next) {
                const { flow, active } = next();
                apply(flow, active, name);
              }
            }}
          >
            <Workflow />
            {name}
            <small>{block.steps.length} 节点</small>
          </button>
        );
      })}
      <p>
        保留需求与同角色配置。审查和验收将读取展开后的上游。灰色项悬停可查看原因。
      </p>
      <button
        className="remove"
        onClick={remove}
        disabled={flow.steps.length <= 1}
      >
        <Trash2 />
        删除节点
      </button>
    </div>
  );
}
