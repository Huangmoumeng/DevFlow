import { example, staticStep, type Flow, type Step } from "./flow.ts";

export type Role = Step["role"];
type Preset = Pick<Step, "label" | "prompt"> & { description: string };
function preset(step: Step, description: string): Preset {
  return { label: step.label, prompt: step.prompt, description };
}

export const nodePresets: Record<Role, Preset> = {
  plan: preset(example.steps[0], "拆解需求、边界和验收条件"),
  web: preset(example.steps[1], "设计组件、交互和页面状态"),
  api: preset(example.steps[2], "设计接口、数据约束和权限"),
  review: {
    label: "代码审查",
    description: "检查实现风险，提出修复建议",
    prompt:
      "结合需求核对上游方案或所选源码，找出可验证的问题，说明触发条件、影响和修复建议。",
  },
  test: {
    label: "测试设计",
    description: "生成用例、输入和预期结果",
    prompt:
      "根据需求和上游结果设计回归测试。按优先级列出前置条件、输入、步骤与预期结果，覆盖正常、边界和失败场景。",
  },
  docs: {
    label: "文档编写",
    description: "整理使用步骤和接口示例",
    prompt:
      "将需求与上游结果整理成简洁的 Markdown 文档。列出使用条件、操作步骤、示例和常见错误，把未经验证的信息标为待确认。",
  },
  static: preset(staticStep, "本地解析 JS/TS，需要选择文件"),
  condition: {
    label: "条件分支",
    description: "审核上游，按结果分流或退回修改",
    prompt:
      "根据需求和验收条件判断上游方案是否通过。未通过时给出可执行的修改意见，并指出需要修改的上游节点。",
  },
  custom: {
    label: "自定义任务",
    description: "自行编写角色提示词",
    prompt: "根据需求和上游输出，补充可执行的测试用例。",
  },
};

export function createStep(role: Role, position: Step["position"]): Step {
  const { label, prompt } = nodePresets[role];
  return { id: "n" + crypto.randomUUID(), role, label, prompt, position };
}

// Each row is a parallel stage. Every step waits for all steps in the preceding row.
function staged(task: string, ...stages: Role[][]): Flow {
  const steps: Step[] = [];
  const links: Flow["links"] = [];
  let previous: Step[] = [];
  for (const [row, roles] of stages.entries()) {
    const current = roles.map((role, i) => {
      const { label, prompt } = nodePresets[role];
      const step = {
        id: "n" + (steps.length + 1),
        role,
        label,
        prompt,
        position: { x: (i - (roles.length - 1) / 2) * 340 + 180, y: row * 175 },
      };
      steps.push(step);
      for (const parent of previous)
        links.push({ source: parent.id, target: step.id });
      return step;
    });
    previous = current;
  }
  return { task, steps, links };
}

export const feedbackFlow: Flow = {
  task: example.task,
  context:
    "评论接口使用 content 和 parentId。仅作者或管理员可删除，无权限返回 403。",
  steps: [
    {
      ...example.steps[0],
      label: "接口契约",
      format: "artifact",
      prompt: "将需求和共享约束整理为接口契约，列明字段、权限和验收条件。",
    },
    {
      ...example.steps[1],
      prompt: "依据接口契约给出 React 组件和请求代码，说明权限失败的处理。",
    },
    example.steps[2],
    {
      id: "n4",
      role: "condition",
      label: "联调验收",
      prompt:
        "核对前后端方案和接口契约。字段、权限和错误处理一致才通过。指出需要修改的节点和具体修正意见。",
      includeAncestors: true,
      maxRevisions: 2,
      position: { x: 180, y: 365 },
    },
    {
      id: "n5",
      role: "docs",
      label: "交付汇总",
      prompt: "基于最新前后端方案和契约，汇总已通过审查的实现草案与待验证项。",
      includeAncestors: true,
      position: { x: 0, y: 580 },
    },
    {
      id: "n6",
      role: "test",
      label: "待解决问题",
      prompt: "列出验收未通过的原因、影响与人工核对清单。不得声称已经通过。",
      includeAncestors: true,
      position: { x: 360, y: 580 },
    },
  ],
  links: [
    ...example.links,
    { source: "n4", target: "n5", branch: "pass" },
    { source: "n4", target: "n6", branch: "fail" },
  ],
};

export const templates = [
  { name: "全栈联调与反馈", flow: feedbackFlow },
  { name: "全栈功能开发", flow: example },
  {
    name: "前端页面开发",
    flow: staged(
      "为团队看板设计可筛选的任务列表，覆盖加载、空数据和失败状态。",
      ["plan"],
      ["web"],
      ["test"],
    ),
  },
  {
    name: "后端接口设计",
    flow: staged(
      "设计任务评论的创建、查询和删除接口，说明权限与错误响应。",
      ["plan"],
      ["api"],
      ["test", "docs"],
    ),
  },
  {
    name: "代码审查与回归",
    flow: staged(
      "核实静态检查候选，补充遗漏的正确性问题，并为每个有效问题设计回归用例。",
      ["static"],
      ["review"],
      ["test"],
    ),
  },
  {
    name: "需求与验收",
    flow: staged(
      "把功能需求拆解成用户故事，补充验收用例和使用说明。",
      ["plan"],
      ["test", "docs"],
    ),
  },
  {
    name: "本地静态检查",
    flow: staged("对选中的 JS/TS 文件做本地静态检查，定位候选问题。", [
      "static",
    ]),
  },
];

export function insertionIssue(flow: Flow, block: Flow) {
  if (flow.steps.length + block.steps.length > 12)
    return "插入后会超过 12 个节点";
  if (
    flow.steps.some((s) => s.role === "static") &&
    block.steps.some((s) => s.role === "static")
  )
    return "画布已有静态检查节点";
}

// Append a disconnected subgraph without altering the user's task, links or model choices.
export function insertTemplate(flow: Flow, block: Flow): Flow {
  const issue = insertionIssue(flow, block);
  if (issue) throw Error(issue);
  const ids = new Map(
    block.steps.map((s) => [s.id, "n" + crypto.randomUUID()]),
  );
  const dx =
    Math.max(...flow.steps.map((s) => s.position.x)) +
    340 -
    Math.min(...block.steps.map((s) => s.position.x));
  const dy =
    Math.min(...flow.steps.map((s) => s.position.y)) -
    Math.min(...block.steps.map((s) => s.position.y));
  return {
    ...flow,
    steps: [
      ...flow.steps,
      ...block.steps.map((s) => ({
        ...s,
        id: ids.get(s.id)!,
        position: { x: s.position.x + dx, y: s.position.y + dy },
      })),
    ],
    links: [
      ...flow.links,
      ...block.links.map((e) => ({
        ...e,
        source: ids.get(e.source)!,
        target: ids.get(e.target)!,
      })),
    ],
  };
}
