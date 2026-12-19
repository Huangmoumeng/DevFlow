import { useEffect, useRef, useState } from "react";
import {
  Bot,
  BookOpen,
  ChevronDown,
  FileSearch,
  GitBranch,
  Wrench,
  Terminal,
  ClipboardCheck,
  GripVertical,
  LayoutTemplate,
  Network,
  ListChecks,
  PanelTop,
  Plus,
  RotateCcw,
  ScanLine,
  Server,
  TestTubeDiagonal,
  X,
} from "lucide-react";
import { example, type Flow } from "../shared/flow";
import {
  insertionIssue,
  nodePresets,
  templates,
  type Role,
} from "../shared/templates";
import "./library.css";

export const icons = {
  plan: ListChecks,
  web: PanelTop,
  api: Server,
  review: ScanLine,
  static: FileSearch,
  condition: GitBranch,
  toolPlan: Wrench,
  tool: Terminal,
  approval: ClipboardCheck,
  test: TestTubeDiagonal,
  docs: BookOpen,
  custom: Bot,
};
export const dragType = "application/x-devflow-role";
const roles = Object.keys(nodePresets) as Role[];

function Preview({ flow }: { flow: Flow }) {
  const xs = flow.steps.map((s) => s.position.x);
  const ys = flow.steps.map((s) => s.position.y);
  const centerX = (Math.max(...xs) + Math.min(...xs)) / 2;
  const centerY = Math.max(...ys) / 2;
  const points = new Map(
    flow.steps.map((s) => [
      s.id,
      {
        x:
          26 +
          (s.position.x - centerX) /
            Math.max(12, (Math.max(...xs) - centerX) / 18),
        y: 26 + (s.position.y - centerY) / Math.max(10, centerY / 19),
      },
    ]),
  );
  return (
    <svg className="flow-preview" viewBox="0 0 52 52" aria-hidden="true">
      {flow.links.map(({ source, target }) => {
        const from = points.get(source)!,
          to = points.get(target)!;
        return (
          <line
            key={source + ":" + target}
            x1={from.x}
            y1={from.y}
            x2={to.x}
            y2={to.y}
            stroke="#a6a2e9"
            strokeWidth="1.7"
          />
        );
      })}
      {flow.steps.map((s) => {
        const p = points.get(s.id)!;
        return (
          <rect
            key={s.id}
            x={p.x - 5}
            y={p.y - 3.5}
            width="10"
            height="7"
            rx="2"
            fill={s.role === "static" ? "#088365" : "currentColor"}
          />
        );
      })}
    </svg>
  );
}

function route(flow: Flow) {
  const gate = flow.steps.find((s) => s.role === "condition");
  if (gate)
    return (
      flow.steps[0].label +
      " → " +
      gate.label +
      " · 最多修改 " +
      gate.maxRevisions +
      " 次"
    );
  const rows = new Map<number, string[]>();
  for (const step of flow.steps) {
    const y = step.position.y;
    rows.set(y, [...(rows.get(y) ?? []), step.label]);
  }
  return [...rows.values()].map((row) => row.join(" + ")).join(" → ");
}

export function Library({
  flow,
  locked,
  add,
  insert,
  replace,
  arrange,
}: {
  flow: Flow;
  locked: boolean;
  add: (role: Role) => void;
  insert: (block: Flow) => void;
  replace: (block: Flow) => void;
  arrange: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [panel, setPanel] = useState<"nodes" | "flows">();
  const [dragging, setDragging] = useState(false);
  const hasStatic = flow.steps.some((s) => s.role === "static");
  useEffect(() => {
    if (!panel) return;
    const outside = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setPanel(undefined);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPanel(undefined);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [panel]);
  function apply(block: Flow, name: string) {
    if (
      !confirm(
        "用「" +
          name +
          "」替换当前需求、共享上下文、节点和连线？未保存的画布修改将丢失。已选文件和模型列表会保留，新节点使用默认配置。",
      )
    )
      return;
    setPanel(undefined);
    replace(block);
  }
  return (
    <div className="library" ref={root}>
      <div className="tools">
        <button
          disabled={locked}
          aria-expanded={panel === "nodes"}
          onClick={() => setPanel(panel === "nodes" ? undefined : "nodes")}
        >
          <Plus />
          添加节点
          <ChevronDown />
        </button>
        <button
          disabled={locked}
          aria-expanded={panel === "flows"}
          onClick={() => setPanel(panel === "flows" ? undefined : "flows")}
        >
          <LayoutTemplate />
          流程模板
          <ChevronDown />
        </button>
        <button
          disabled={locked}
          aria-label="自动布局"
          title="按依赖关系重新排列整个画布并居中"
          onClick={() => {
            setPanel(undefined);
            arrange();
          }}
        >
          <Network />
          <span className="layout-label">自动布局</span>
        </button>
        {!hasStatic && (
          <button
            className="quick-static"
            disabled={locked}
            title="添加本地 JS/TS 检查并连接到审查节点"
            onClick={() => {
              setPanel(undefined);
              add("static");
            }}
          >
            <FileSearch />
            静态检查
          </button>
        )}
        <button
          disabled={locked}
          title="恢复示例"
          aria-label="恢复示例"
          onClick={() => apply(example, "基础示例")}
        >
          <RotateCcw />
        </button>
      </div>
      {panel && !locked && (
        <div className={"library-panel" + (dragging ? " dragging" : "")}>
          <div className="library-head">
            <h3>{panel === "nodes" ? "节点库" : "流程模板"}</h3>
            <button
              aria-label="关闭模板面板"
              onClick={() => setPanel(undefined)}
            >
              <X />
            </button>
          </div>
          {panel === "nodes" ? (
            <>
              <p>点击添加，或拖到画布指定位置。</p>
              {roles.map((role) => {
                const Icon = icons[role],
                  preset = nodePresets[role];
                const reason =
                  role === "static" && hasStatic ? "画布已有静态检查节点" : "";
                return (
                  <button
                    key={role}
                    className="library-node"
                    disabled={!!reason}
                    draggable={!reason}
                    aria-label={"添加" + preset.label}
                    onDragStart={(e) => {
                      e.dataTransfer.setData(dragType, role);
                      e.dataTransfer.effectAllowed = "copy";
                      setDragging(true);
                    }}
                    onDragEnd={() => {
                      setDragging(false);
                      setPanel(undefined);
                    }}
                    onClick={() => {
                      add(role);
                      setPanel(undefined);
                    }}
                  >
                    <span className={"symbol " + role}>
                      <Icon />
                    </span>
                    <span>
                      {preset.label}
                      <small>{reason || preset.description}</small>
                    </span>
                    <GripVertical />
                  </button>
                );
              })}
            </>
          ) : (
            <>
              <p>插入保留原流程，替换会载入模板需求和连线。</p>
              {templates.map(({ flow: block, name }) => {
                const issue = insertionIssue(flow, block);
                return (
                  <div key={name} className="template-row">
                    <Preview flow={block} />
                    <div>
                      <strong>{name}</strong>
                      <small>{route(block)}</small>
                      <div className="template-actions">
                        <button
                          aria-label={"插入" + name}
                          disabled={!!issue}
                          title={issue}
                          onClick={() => {
                            insert(block);
                            setPanel(undefined);
                          }}
                        >
                          插入画布
                        </button>
                        <button
                          aria-label={"使用" + name}
                          onClick={() => apply(block, name)}
                        >
                          替换画布
                        </button>
                      </div>
                      {issue && <small>{issue}</small>}
                    </div>
                  </div>
                );
              })}
            </>
          )}
        </div>
      )}
    </div>
  );
}
