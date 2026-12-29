import { useCallback, useMemo, useState } from "react";
import {
  addEdge,
  useNodesState,
  useEdgesState,
  useReactFlow,
  type Node,
  type Edge,
  type OnConnectEnd,
  type OnConnect,
} from "@xyflow/react";
import {
  connectionIssue,
  connectionValidator,
  modelRole,
  type nodeStatus,
  type Flow,
  type Step,
} from "../../shared/flow";
import { deleteStep } from "../../shared/replace";
import { layoutFlow } from "../../shared/layout";
import { createStep, insertTemplate, type Role } from "../../shared/templates";
import type { ModelPickerProps } from "../models";

export type CardNode = Node<
  {
    step: Step;
    status?: ReturnType<typeof nodeStatus>;
    active?: boolean;
    picker?: ModelPickerProps;
  },
  "agent"
>;
export const fitOptions = {
  padding: { top: 78, bottom: 55, x: 34 },
  minZoom: 0.025,
  maxZoom: 1.1,
};
const asNodes = (f: Flow): CardNode[] =>
  f.steps.map((step) => ({
    id: step.id,
    position: step.position,
    type: "agent",
    data: { step },
  }));
const asEdges = (f: Flow): Edge[] =>
  f.links.map(({ source, target, branch }) => ({
    source,
    target,
    sourceHandle: branch,
    id: source + "-" + target,
  }));
export function signature(f: Flow) {
  // Server validation and the canvas may serialize the same fields in different orders.
  return JSON.stringify(f, (_, value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, value[key]]),
        )
      : value,
  );
}

type Options = {
  initial: Flow;
  locked: boolean;
  say: (message: string) => void;
  configure: () => void;
  resetRun: () => void;
};

export function useWorkflowEditor({
  initial,
  locked,
  say,
  configure,
  resetRun,
}: Options) {
  const initialNodes = useMemo(() => asNodes(initial), [initial]);
  const initialEdges = useMemo(() => asEdges(initial), [initial]);
  const [nodes, setNodes, onNodesChange] = useNodesState(initialNodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState(initialEdges);
  const [task, setTask] = useState(initial.task);
  const [context, setContext] = useState(initial.context ?? "");
  const [execution, setExecution] = useState(initial.execution);
  const [active, select] = useState(initial.steps[0].id);
  const [overview, setOverview] = useState(false);
  const [menu, setMenu] = useState<{ id: string; x: number; y: number }>();
  const [undo, setUndo] = useState<{
    flow: Flow;
    id: string;
    message: string;
    after: string;
  }>();
  const { fitView } = useReactFlow();
  const current = nodes.find((n) => n.id === active)?.data.step;
  const checkConnection = useMemo(() => connectionValidator(edges), [edges]);
  const links = useMemo<Flow["links"]>(
    () =>
      edges.map(({ source, target, sourceHandle }) => ({
        source,
        target,
        branch:
          sourceHandle === "pass" || sourceHandle === "fail"
            ? sourceHandle
            : undefined,
      })),
    [edges],
  );
  const steps = useMemo(
    () =>
      nodes.map(({ data, position }) =>
        position === data.step.position
          ? data.step
          : { ...data.step, position },
      ),
    [nodes],
  );
  const flow = useMemo<Flow>(
    () => ({ task, context: context || undefined, execution, steps, links }),
    [task, context, execution, steps, links],
  );
  // Only serialize a graph when comparing a snapshot or an undo point.
  const fingerprint = useMemo(() => {
    let key: string | undefined;
    return () => (key ??= signature(flow));
  }, [flow]);
  const assignModel = useCallback(
    (modelId?: string, id?: string) => {
      setNodes((ns) =>
        ns.map((n) =>
          !modelRole(n.data.step) ||
          (id && n.id !== id) ||
          n.data.step.modelId === modelId
            ? n
            : { ...n, data: { step: { ...n.data.step, modelId } } },
        ),
      );
    },
    [setNodes],
  );
  const fit = () => setTimeout(() => void fitView(fitOptions), 60);

  const focus = useCallback(
    (id: string) => {
      select(id);
      configure();
    },
    [configure],
  );
  const chooseModel = useCallback(
    (id: string, modelId?: string) => {
      focus(id);
      assignModel(modelId, id);
    },
    [focus, assignModel],
  );
  function openMenu(id: string, x: number, y: number) {
    if (locked) return;
    focus(id);
    setNodes((ns) =>
      ns.map((n) =>
        !!n.selected === (n.id === id) ? n : { ...n, selected: n.id === id },
      ),
    );
    setMenu({ id, x, y });
  }

  function load(f: Flow, message?: string) {
    resetRun();
    say(message ?? "");
    setUndo(
      message ? { flow, id: active, message, after: signature(f) } : undefined,
    );
    setMenu(undefined);
    setNodes(asNodes(f));
    setEdges(asEdges(f));
    setTask(f.task);
    setContext(f.context ?? "");
    setExecution(f.execution);
    focus(f.steps[0].id);
    fit();
  }
  function restore() {
    if (locked || !undo || undo.after !== fingerprint()) return;
    load(undo.flow);
    select(undo.id);
  }
  const connect: OnConnect = (c) =>
    setEdges((es) => (connectionIssue(es, c) ? es : addEdge(c, es)));
  const explainConnection: OnConnectEnd = (
    _,
    { fromHandle, toHandle, isValid },
  ) => {
    if (
      isValid ||
      !fromHandle ||
      !toHandle ||
      fromHandle.type === toHandle.type
    )
      return;
    const [source, target] =
      fromHandle.type === "source"
        ? [fromHandle, toHandle]
        : [toHandle, fromHandle];
    const issue = checkConnection({
      source: source.nodeId,
      target: target.nodeId,
    });
    if (issue) say(issue);
  };
  function edit(fields: Partial<Step>) {
    setNodes((ns) =>
      ns.map((n) =>
        n.id !== active
          ? n
          : { ...n, data: { step: { ...n.data.step, ...fields } } },
      ),
    );
  }
  function changeCanvas(next: Flow, id: string, message: string) {
    setUndo({ flow, id: active, message, after: signature(next) });
    setMenu(undefined);
    setNodes(asNodes(next));
    setEdges(asEdges(next));
    focus(id);
    say(message);
    fit();
  }
  function removeCurrent() {
    if (locked || nodes.length <= 1) return;
    const next = deleteStep(flow, active);
    changeCanvas(next, next.steps[0].id, "已删除节点和相关连线");
  }
  function arrange() {
    const next = layoutFlow(flow);
    if (signature(next) === fingerprint()) return fit();
    changeCanvas(next, active, "已按依赖关系重新布局");
  }
  function insert(block: Flow) {
    const next = insertTemplate(flow, block);
    setNodes(asNodes(next));
    setEdges(asEdges(next));
    focus(next.steps[flow.steps.length].id);
    say(
      "已插入 " +
        block.steps.length +
        " 个节点，内部连线已保留。可自行连接到原流程。",
    );
    fit();
  }
  function add(role: Role, drop?: Step["position"]) {
    if (locked) return;
    const local = role === "static";
    if (local && flow.steps.some((s) => s.role === "static"))
      return say("画布已有静态检查节点");
    const target =
      flow.steps.find((s) => s.role === "review") ?? current ?? flow.steps[0];
    const position = local
      ? {
          x: Math.max(...nodes.map((n) => n.position.x)) + 310,
          y: target.position.y - 175,
        }
      : {
          x: 180,
          y: Math.max(0, ...nodes.map((n) => n.position.y)) + 185,
        };
    const step = createStep(role, drop ?? position);
    const { id } = step;
    setNodes((ns) => [...ns, ...asNodes({ steps: [step], links: [], task })]);
    if (local) {
      setEdges((es) =>
        addEdge(
          { source: id, target: target.id, id: id + "-" + target.id },
          es,
        ),
      );
      say("静态检查已连接到「" + target.label + "」");
    }
    focus(id);
    if (!drop) fit();
  }
  return {
    flow,
    fingerprint,
    current,
    active,
    nodes,
    edges,
    overview,
    menu,
    setTask,
    setContext,
    setExecution,
    onNodesChange,
    onEdgesChange,
    setOverview,
    select,
    focus,
    openMenu,
    closeMenu: () => setMenu(undefined),
    connect,
    checkConnection,
    explainConnection,
    chooseModel,
    assignModel,
    add,
    insert,
    arrange,
    removeCurrent,
    edit,
    load,
    replaceNode: (next: Flow, id: string, name: string) =>
      changeCanvas(next, id, "已替换为「" + name + "」"),
    canUndo: (notice: string) =>
      !locked && undo?.message === notice && undo.after === fingerprint(),
    restore,
  };
}
