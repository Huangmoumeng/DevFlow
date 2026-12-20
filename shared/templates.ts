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
  toolPlan: {
    label: "工具请求",
    description: "由模型选工具，或手写同步脚本",
    prompt: "根据需求提出一次工具调用，使用可核对的输入并返回简洁的结果。",
  },
  tool: {
    label: "执行工具",
    description: "执行已获批准的工具请求",
    prompt: "仅执行人工批准的工具与参数。",
  },
  approval: {
    label: "人工审批",
    description: "暂停并保存，等待用户通过或拒绝",
    prompt: "请核对上游方案及验收条件，确认是否可以继续。",
  },
  condition: {
    label: "条件分支",
    description: "审核上游，按结果分流或退回修改",
    prompt:
      "根据需求和验收条件判断上游方案是否通过。未通过时给出可执行的修改意见，并指出需要修改的上游节点。",
  },
  custom: {
    label: "自定义任务",
    description: "自行编写角色提示词",
    prompt:
      "按当前需求和节点名称完成指定子任务，优先使用已有上游结论，列出交付物及未解决项。",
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
  task:
    example.task +
    "评论接口使用 content 和 parentId。仅作者或管理员可删除，无权限返回 403。",
  context:
    "前后端共用已确认的字段、权限和错误响应约定。未明确的约束标为待确认。",
  steps: [
    {
      ...example.steps[0],
      label: "接口契约",
      format: "artifact",
      prompt:
        "围绕当前需求整理前后端共用契约。用摘要说明目标，逐项列出关键字段、权限、失败响应和验收条件。标明未决假设，不展开实现代码。",
    },
    example.steps[1],
    example.steps[2],
    {
      id: "n4",
      role: "condition",
      label: "联调验收",
      prompt:
        "以当前需求和接口契约为准，核对前后端字段、权限和错误处理。只有影响需求的遗漏或冲突才退回，指出对应节点和最小修改。不要求提供完整工程或重复已通过的内容。",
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

function humanReview(task: string, question: string, ...stages: Role[][]) {
  const flow = staged(task, ...stages);
  const approval = flow.steps.find((s) => s.role === "approval")!;
  approval.prompt = question;
  for (const step of flow.steps) {
    if (step.position.y > approval.position.y) step.includeAncestors = true;
    if (step.role === "plan") step.format = "artifact";
  }
  return flow;
}

function design(role: "web" | "api") {
  const web = role === "web";
  const flow = staged(
    web
      ? "为团队看板设计可筛选的任务列表，覆盖加载、空数据和失败状态。"
      : "设计任务评论的创建、查询和删除接口，说明权限与错误响应。",
    ["plan"],
    [role],
    ["condition"],
    web ? ["test", "docs"] : ["test", "docs", "custom"],
  );
  const [plan, , gate, ...outlets] = flow.steps;
  plan.format = "artifact";
  plan.prompt = web
    ? "仅提取当前需求中与页面有关的验收点，按用户路径归纳页面、状态、交互和依赖数据。沿用上游契约，区分必要功能和可选增强，不设计后端或输出代码。"
    : "仅提取当前需求中与服务端有关的验收点，归纳数据、接口、权限和失败场景。沿用已有契约，区分必要功能和可选增强，不设计页面或输出代码。";
  gate.label = web ? "页面验收" : "接口验收";
  gate.prompt = web
    ? "只按本次页面需求及必做验收点核对方案。按实际场景检查关键状态、错误处理和交互。只退回阻断核心路径的具体问题，不因未列出全部代码或可选增强而退回。"
    : "只按本次服务端需求及必做验收点核对契约。按实际场景检查字段、权限、幂等和错误响应。只退回影响联调的具体问题，不因未列出全部代码或可选增强而退回。";
  gate.includeAncestors = true;
  gate.maxRevisions = 2;
  for (const step of outlets) {
    step.includeAncestors = true;
    step.position.y += 26;
    const rejected = step === outlets.at(-1);
    if (step.role === "test")
      step.prompt =
        (web ? "仅为本次页面交互和状态变化" : "仅为本次接口契约和异常路径") +
        "生成高优先级测试清单，写明操作与预期结果。合并重复场景，不展开完整测试工程。";
    if (!rejected && step.role === "docs")
      step.prompt =
        "根据本次通过验收的接口方案生成简短的调用说明，列出参数、返回、错误和一个示例，不重复实现代码。";
    flow.links.find((e) => e.target === step.id)!.branch = rejected
      ? "fail"
      : "pass";
    if (rejected) {
      step.label = "待解决问题";
      step.prompt =
        (web ? "仅汇总页面验收问题。" : "仅汇总接口验收问题。") +
        "列出最后一轮仍未满足的要求、影响和人工核对方法，不得声称验收通过。";
    }
  }
  return flow;
}
const fullStack = humanReview(
  feedbackFlow.task,
  "请确认接口字段、权限与错误响应，再启动前后端设计。",
  ["plan"],
  ["approval"],
  ["web", "api"],
  ["review"],
  ["docs"],
);
Object.assign(fullStack.steps[0], {
  label: "接口契约",
  prompt: feedbackFlow.steps[0].prompt,
});
fullStack.context = feedbackFlow.context;
fullStack.steps[4].prompt = example.steps[3].prompt;
Object.assign(fullStack.steps[5], {
  label: "交付汇总",
  prompt:
    "根据接口契约、前后端方案及审查意见汇总交付草案，明确列出尚未验证或解决的问题。",
});
export const toolFlow = staged(
  "使用 JavaScript 统计任务长度和直接上游的数量，返回 JSON。",
  ["toolPlan"],
  ["approval"],
  ["tool"],
);
toolFlow.steps[1].prompt =
  "请核对工具名称、参数及脚本。确认后才会执行，结果可供下游读取。";
export const templates = [
  { name: "沙箱工具调用", flow: toolFlow },
  {
    name: "需求与验收",
    flow: humanReview(
      "把功能需求拆解成用户故事，补充验收用例和使用说明。",
      "请确认需求范围、边界场景和验收标准，再生成测试与文档。",
      ["plan"],
      ["approval"],
      ["test", "docs"],
    ),
  },
  { name: "全栈联调与反馈", flow: feedbackFlow },
  { name: "全栈功能开发", flow: fullStack },
  { name: "前端页面开发", flow: design("web") },
  { name: "后端接口设计", flow: design("api") },
  {
    name: "代码审查与回归",
    flow: humanReview(
      "核实静态检查候选，补充遗漏的正确性问题，并为每个有效问题设计回归用例。",
      "请核对引用与审查意见，确认哪些问题应进入回归测试设计。",
      ["static"],
      ["review"],
      ["approval"],
      ["test"],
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
