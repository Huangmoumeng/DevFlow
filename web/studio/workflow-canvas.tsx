import { ArrowDown, Check, CircleX, Loader } from "lucide-react";
import {
  ReactFlow,
  Background,
  Controls,
  MiniMap,
  Handle,
  Position,
  useReactFlow,
  type NodeProps,
} from "@xyflow/react";
import {
  connectionIssue,
  modelRole,
  nodeStatus,
  type RunEvent,
} from "../../shared/flow";
import { nodePresets, type Role } from "../../shared/templates";
import { Library, icons, dragType } from "../library";
import { ModelPicker, type ModelPickerProps } from "../models";
import {
  fitOptions,
  type CardNode,
  type useWorkflowEditor,
} from "./use-workflow-editor";
import { statusLabels } from "./status-labels";

const names = {
  plan: "Planner",
  web: "Frontend",
  api: "Backend",
  review: "Reviewer",
  test: "Tester",
  docs: "Writer",
  static: "本地 JS/TS",
  custom: "Custom",
  condition: "条件分支",
  toolPlan: "工具请求",
  tool: "本地执行",
  approval: "人工确认",
};
function Card({ data }: NodeProps<CardNode>) {
  const { role, label } = data.step;
  const Icon = icons[role];
  return (
    <div
      aria-label={
        data.status ? label + " · " + statusLabels[data.status] : label
      }
      className={[
        "card",
        role === "condition" ? "gate" : "",
        modelRole(data.step) ? "with-model" : "",
        data.active ? "focus" : "",
        data.status,
      ].join(" ")}
    >
      {role !== "static" && <Handle type="target" position={Position.Top} />}
      <span className={"symbol " + role}>
        <Icon size={21} />
      </span>
      <div>
        <strong>{label}</strong>
        <small>
          {names[role]}
          {role === "condition" &&
            !data.status &&
            " · " +
              (data.step.maxRevisions
                ? "可退回 " + data.step.maxRevisions + " 次"
                : "只分流")}
          {data.status && " · " + statusLabels[data.status]}
        </small>
      </div>
      {data.status === "done" ? (
        <Check className="ok" size={17} />
      ) : data.status === "start" ? (
        <Loader className="spin" size={17} />
      ) : data.status === "interrupted" ? (
        <CircleX className="failure" size={17} />
      ) : (
        <span className="dot" />
      )}
      {modelRole(data.step) && data.picker && (
        <ModelPicker step={data.step} options={data.picker} compact />
      )}
      {role === "condition" ? (
        <>
          <div className="gate-ports">
            <span>通过</span>
            <span>未通过</span>
          </div>
          <Handle
            id="pass"
            type="source"
            position={Position.Bottom}
            style={{ left: "25%", borderColor: "#088365" }}
          />
          <Handle
            id="fail"
            type="source"
            position={Position.Bottom}
            style={{ left: "75%", borderColor: "#d67930" }}
          />
        </>
      ) : (
        <Handle type="source" position={Position.Bottom} />
      )}
    </div>
  );
}
const nodeTypes = { agent: Card };

type CanvasProps = {
  editor: ReturnType<typeof useWorkflowEditor>;
  picker: ModelPickerProps;
  busy: boolean;
  progress?: RunEvent[];
  clearNotice: () => void;
};

export function WorkflowCanvas({
  editor,
  picker,
  busy,
  progress,
  clearNotice,
}: CanvasProps) {
  const { flow, nodes, edges, active, menu } = editor;
  const { locked } = picker;
  const { fitView, screenToFlowPosition } = useReactFlow();
  const positions = new Map(nodes.map((n) => [n.id, n.position]));
  return (
    <section>
      <Library
        flow={flow}
        locked={locked}
        add={editor.add}
        insert={editor.insert}
        replace={editor.load}
        arrange={editor.arrange}
      />
      <ReactFlow<CardNode>
        className={editor.overview ? "overview" : undefined}
        onMove={(_, viewport) => editor.setOverview(viewport.zoom < 0.75)}
        onDragOver={(event) => {
          if (locked || !event.dataTransfer.types.includes(dragType)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "copy";
        }}
        onDrop={(event) => {
          const role = event.dataTransfer.getData(dragType);
          if (locked || !Object.hasOwn(nodePresets, role)) return;
          event.preventDefault();
          const { x, y } = screenToFlowPosition({
            x: event.clientX,
            y: event.clientY,
          });
          editor.add(role as Role, {
            x: x - 125,
            y:
              y -
              (role === "static" || role === "tool" || role === "approval"
                ? 40
                : 56),
          });
        }}
        nodes={nodes.map((n) => ({
          ...n,
          data: {
            ...n.data,
            picker,
            active: n.id === active,
            status: progress ? nodeStatus(progress, n.id, busy) : undefined,
          },
        }))}
        edges={edges.map((e) => {
          const source = positions.get(e.source),
            target = positions.get(e.target);
          // For a short parallel branch keep the descent in its column
          // and only turn towards the join just above the target.
          const long = source && target && target.y - source.y > 280;
          return {
            ...e,
            ...(long
              ? {
                  type: "smoothstep",
                  pathOptions: {
                    stepPosition: 1,
                    offset: 24,
                    borderRadius: 12,
                  },
                }
              : {}),
            className: e.sourceHandle ? "branch-" + e.sourceHandle : undefined,
            animated: busy && !!progress,
          };
        })}
        nodeTypes={nodeTypes}
        onNodesChange={editor.onNodesChange}
        onEdgesChange={editor.onEdgesChange}
        nodesDraggable={!locked}
        nodesConnectable={!locked}
        onBeforeDelete={async ({ nodes: removed }) =>
          removed.length < nodes.length
        }
        deleteKeyCode={locked || menu ? null : ["Backspace", "Delete"]}
        onNodeContextMenu={(e, n) => {
          e.preventDefault();
          editor.openMenu(n.id, e.clientX, e.clientY);
        }}
        onNodeDragStop={(_, n) => editor.focus(n.id)}
        onNodeClick={(_, n) =>
          busy ? editor.select(n.id) : editor.focus(n.id)
        }
        onNodeDoubleClick={(_, n) =>
          void fitView({
            nodes: [{ id: n.id }],
            maxZoom: 1.1,
            duration: 220,
          })
        }
        onConnectStart={clearNotice}
        onClickConnectStart={clearNotice}
        isValidConnection={(c) => !connectionIssue(edges, c)}
        onConnectEnd={editor.explainConnection}
        onClickConnectEnd={editor.explainConnection}
        onConnect={editor.connect}
        fitView
        fitViewOptions={fitOptions}
        minZoom={fitOptions.minZoom}
        maxZoom={1.6}
      >
        <Background gap={20} size={1.1} color="#cbd1df" />
        <Controls showInteractive={false} fitViewOptions={fitOptions} />
        {nodes.length > 10 && (
          <MiniMap<CardNode>
            pannable
            zoomable
            ariaLabel="画布导航"
            nodeColor={(n) =>
              n.id === active
                ? "#5146dc"
                : n.data.step.role === "condition"
                  ? "#a38de5"
                  : "#b4c3e2"
            }
            nodeBorderRadius={9}
            maskColor="rgba(65,76,112,.14)"
            style={{ width: 142, height: 96 }}
          />
        )}
      </ReactFlow>
      <div className="hint">
        <ArrowDown size={14} />{" "}
        {nodes.length > 10
          ? nodes.length + " 个节点 · 双击聚焦 · 右键替换或删除"
          : "拖动圆点连线 · 右键节点替换或删除"}
      </div>
    </section>
  );
}
