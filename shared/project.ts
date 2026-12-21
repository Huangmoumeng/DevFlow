import {
  graphLayers,
  modelRole,
  validateGraph,
  type Flow,
  type Step,
} from "./flow.ts";
import { replaceStep } from "./replace.ts";
import { templates, feedbackFlow } from "./templates.ts";

export const projectModes = {
  files: {
    label: "项目源码",
    contract: 20480,
    description: "7 个节点 · 生成前后端文件，预览并导出 ZIP",
    parts: 0,
    revisions: 1,
    plan: 8192,
    development: 40960,
    backend: 40960,
    review: 32768,
    other: 16384,
  },
  quick: {
    label: "快速方案",
    contract: 8192,
    description: "6 个节点 · 契约、并行设计与联调验收",
    parts: 0,
    revisions: 1,
    plan: 4096,
    development: 8192,
    backend: 8192,
    review: 8192,
    other: 4096,
  },
  standard: {
    label: "完整全栈",
    contract: 20480,
    description: "15 个节点 · 确认契约、前后端分项开发、交叉审查",
    parts: 3,
    revisions: 1,
    plan: 8192,
    development: 20480,
    backend: 20480,
    review: 20480,
    other: 8192,
  },
  deep: {
    label: "深入设计",
    contract: 20480,
    description: "15 个节点 · 每端最多 4 项，最多返工 2 轮",
    parts: 4,
    revisions: 2,
    plan: 8192,
    development: 20480,
    backend: 20480,
    review: 20480,
    other: 12288,
  },
};
export type ProjectMode = keyof typeof projectModes;
function expanded() {
  const template = (name: string, side?: string) => {
    const flow = structuredClone(templates.find((t) => t.name === name)!.flow);
    if (side)
      for (const step of flow.steps)
        if (["plan", "test", "docs", "custom"].includes(step.role))
          step.label = side + step.label;
    return flow;
  };
  const front = replaceStep(
    template("全栈功能开发"),
    "n3",
    template("前端页面开发", "前端"),
  );
  return replaceStep(front.flow, "n4", template("后端接口设计", "后端")).flow;
}

// Keep the preview's generated IDs. An explicit empty value pins the server
// default (or demo), whereas an absent override follows the project model.
export function configureProject(
  preview: Flow,
  task: string,
  projectModel: string,
  overrides: ReadonlyMap<string, string>,
): Flow {
  const flow = structuredClone(preview);
  flow.task = task.trim();
  for (const step of flow.steps) {
    if (!modelRole(step)) continue;
    const selected = overrides.get(step.id) ?? projectModel;
    if (selected) step.modelId = selected;
    else delete step.modelId;
  }
  return flow;
}
export function buildProject(
  mode: ProjectMode,
  task: string,
  modelId?: string,
): Flow {
  const preset = projectModes[mode];
  const flow = structuredClone(preset.parts ? expanded() : feedbackFlow);
  flow.task = task.trim();
  const unresolved = new Set(
    flow.links.filter((l) => l.branch === "fail").map((l) => l.target),
  );
  flow.execution = {
    dynamicTokens: true,
    retryTruncated: true,
    instructions:
      "使用需求指定的技术栈。若未指定，默认 React + TypeScript、Node.js + Express、PostgreSQL。面向实际联调，只交付本节点负责的方案和必要实现，合并重复说明，省略脚手架。以审批确认的共享接口契约为准，审批意见补充业务规则。严格复用枚举原值及大小写，不自行改变字段、单位、分页、权限和错误码。契约类型末尾 ? 对应 TypeScript 的 | null，字段仍必须返回。前端状态若用 undefined，请在边界显式转换。验收只退回有证据且阻断核心路径的问题。测试和文档只写关键用例与示例，明确标记尚未验证的部分。",
    ...(preset.parts
      ? {
          splitLimit: preset.parts,
          handoffChars: mode === "deep" ? 32000 : 24000,
        }
      : {}),
    repairLimit: 1,
    callSeconds: 240,
  };
  for (const step of flow.steps) {
    if (!modelRole(step)) continue;
    if (modelId) step.modelId = modelId;
    step.maxOutputTokens =
      step.role === "plan"
        ? preset.plan
        : step.role === "condition" || step.role === "review"
          ? preset.review
          : step.role === "api"
            ? preset.backend
            : step.role === "web"
              ? preset.development
              : preset.other;
    if (step.role === "condition") {
      step.maxRevisions = preset.revisions;
      step.prompt +=
        " 复核优先比对上次退回的约定及其调用方，已通过项用一句话概括。区分服务端强制的数据可见范围与客户端可选的业务筛选。不能要求前端用查询参数实现权限隔离。退回时写明契约依据，未定假设标记为待确认。";
    }
    if (unresolved.has(step.id)) {
      step.prompt +=
        " 正常测试分支已跳过。对每个阻塞项给出最小复现用例（前置条件、操作、预期）、发布风险和修复后复测点。把契约未决项单列为待确认，禁止虚构已运行结果。";
    }
    if (step.role === "test" && preset.parts) {
      step.maxOutputTokens = 12288;
      step.prompt +=
        " 按风险合并同类用例，只列关键输入、操作和预期，用紧凑表格表达，避免复述方案。";
    }
    if (preset.parts && (step.role === "web" || step.role === "api")) {
      step.prompt +=
        " 每次交付先列出供后续复用的公共签名与返回字段，并按前序原文核对调用方。只有可独立解析的代码才使用 ts、js、tsx、jsx 围栏。纯签名清单、SQL 和伪代码用对应的 text 或 sql 标记，禁用裸省略号代替语句。JSX 用 tsx 或 jsx 标记。若有乐观锁冲突，需要保留用户输入，并在重试前刷新服务端版本与可用操作。首屏失败给出明确的重试入口。写入成功后刷新失败，只重试读取，避免重复提交。";
      step.prompt +=
        " 复杂任务优先分开共享契约、关键写操作和查询展示。不要把所有事务、表结构和权限校验挤在一项。每项用一段关键路径代码说明实现，其余操作列出差异，避免复写完整工程。";
      step.prompt +=
        " 拆分时公共层只承载多个子任务共同依赖的字段、签名与约束。页面、查询、写入的具体实现各归所属子任务，不把联调清单、发布风险塞进公共层。";
      step.prompt +=
        " 返工计划要保留上轮仍需复用的公共函数、组件和状态，写入所属项的 scope。引用前在依赖正文核对定义与参数，缺失时补齐或列为待实现。";
      if (step.role === "api")
        step.prompt +=
          " 按操作检查身份、资源归属和权限，重放幂等结果前也要鉴权。分页前先应用所有权限和业务筛选。若响应含可执行动作，指定一个子任务给出完整判定规则，写入端复核同一规则。跨资源写入校验目标的归属、角色和有效状态，未确认时禁止默认放行。";
      if (step.role === "web")
        step.prompt +=
          " 查询失败时保留筛选、修改与关闭入口。分页加载失败时保留已有数据并记录失败页的游标，重试成功只追加该页。对照契约逐项核对可空字段和可执行动作。";
    }
    if (step.role === "plan") {
      step.prompt +=
        " 只写可供后续角色直接引用的精简清单，建议 8 至 14 条、总计约 1200 汉字，必要时可展开。共用字段只定义一次，不输出示例数据、代码、SQL 或长篇解释。";
      if (step.id === "n1") {
        step.format = "contract";
        step.prompt =
          "定义可直接供前端、后端、测试共同引用的最小接口契约。固定一套接口枚举原值、嵌套对象、身份与资源权限、分页和异常语义，规则精简，待确认假设集中列在 rules。不要输出实现代码或额外说明。";
        step.prompt +=
          " 枚举列出接口实际传输的值并固定大小写。明确每种角色能看到的数据与可选筛选条件，区分资源所有者和经办人。";
        step.maxOutputTokens = preset.contract;
        step.prompt +=
          " rules 只写无法由类型或端点表达的跨接口约束，不附 SQL、事务步骤、组件、测试或风险清单。同一规则只定义一次。";
        step.prompt +=
          " 一条对应一组操作，紧凑写清方法、路径、关键请求和响应字段、状态码。统一分页、时间、权限、枚举值和并发版本约定。对跨端共享的嵌套对象，明确数组或映射、可空性、动作名称与具体字段类型。若存在时效指标，明确计算时点和边界。";
        step.prompt +=
          " 涉及选择关联对象时说明候选数据的来源、可见范围与必要字段。若由外部系统提供，在规则中标记依赖与待确认项，不能仅凭已有登录会话假设目录服务可用。";
      }
    }
    if (step.role === "review") {
      step.reviewChars = mode === "deep" ? 96000 : 64000;
      step.prompt +=
        " 优先对照前端实际调用和后端接口，集中在根契约、跨端字段和异常处理。按严重性列出最重要的阻塞项和最小修复建议，注明具体子任务与字段。单端验收已列出的内容合并引用，避免重新展开。";
    }
    if (step.label === "交付汇总") {
      if (preset.parts) step.maxOutputTokens = 16384;
      step.prompt +=
        " 先给出能否联调的结论、阻塞项和最小修复顺序，再列出可复核的关键路径。优先引用审查结论，不重复分析每个实现细节。不能将模型验收通过当作运行或部署通过。";
      step.prompt +=
        " 即便某端未通过，仍须合并两端的复现步骤，附上未执行的跨端联调用例和发布风险。";
    }
  }
  if (mode === "files") {
    flow.execution.callSeconds = 480;
    flow.execution.instructions =
      "团队共同交付小型全栈应用，每个节点只负责自身任务。前端独立提供 React 19 页面，后端独立提供 Express 5 和 Node.js 24 内置 SQLite 的 JSON API。使用 TypeScript，接口路径统一以 /api 开头，以审批后的共享契约为准。";
    const approval: Step = {
      id: "n7",
      role: "approval",
      label: "确认接口契约",
      prompt:
        "核对资源、字段、筛选和写入后操作。修改接口请直接编辑契约 JSON，审批意见仅补充说明。",
      position: { x: 180, y: 170 },
    };
    for (const step of flow.steps) {
      if (step.format === "contract")
        step.prompt +=
          " 逐条推演用户在写入数据后如何再次找到并操作该记录。区分可切换的筛选和永久不可见的权限限制，未明确的筛选默认可清除。";
      if (step.id !== "n1") step.position.y += 170;
      if (step.role === "web" || step.role === "api") {
        step.format = "files";
        step.prompt =
          step.role === "web"
            ? "优先用一个 App.tsx 和一个 CSS 文件实现完整交互、加载、空态、错误和数据刷新。使用 React 19 与严格 TypeScript，不使用全局 JSX 命名空间。避免旧请求覆盖新选择。切换记录时，详情 ID 与当前选择不一致就隐藏旧表单并阻止提交；操作后保留访问该记录的入口。"
            : "优先用一个 index.ts 实现完整接口、输入校验、参数化 SQL 和启动时建表。严格 TypeScript，Express 5 参数需收窄类型。node:sqlite 查询结果先检查存在性再映射到契约类型，使用可写的工作目录保存数据库。";
        step.prompt +=
          " 直接采用满足需求的最简单实现，勿反复比较备选方案。为完整文件正文预留足够输出额度。";
      }
      if (step.role === "condition")
        step.prompt =
          "核对完整源码中的导入、调用路径、请求响应和需求。只退回有具体缺陷的节点，指出文件和修复要求。";
      if (step.role === "docs")
        step.prompt =
          "列出已生成的功能和仍须验证的最小操作步骤，避免重抄源码。";
    }
    flow.steps.push(approval);
    for (const link of flow.links)
      if (link.source === "n1") link.source = approval.id;
    flow.links.push({ source: "n1", target: approval.id });
  }
  validateGraph(flow);
  const byId = new Map(flow.steps.map((s) => [s.id, s]));
  flow.steps = graphLayers(flow)
    .flat()
    .map((id) => byId.get(id)!);
  return flow;
}
