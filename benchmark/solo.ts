import { writeFileSync } from "node:fs";
import type { ExecutionSettings } from "../shared/execution.ts";
import type { Reserve } from "../server/budget.ts";
import { modelCompletion, type Agent } from "../server/engine.ts";
import { ExecutionFailure } from "../server/failures.ts";
import type { ModelMetrics } from "../shared/metrics.ts";
import type { Bundle } from "../shared/project-files.ts";
import type { Step } from "../shared/flow.ts";

const prefixes = { web: "frontend/src/", api: "backend/src/" } as const;

/**
 * 对照臂：把前、后端两次生成合并成一次模型调用。
 * 同一个响应被拆成两个节点各自的文件包，第二个节点不再发起请求；
 * 其余节点（契约、审批、复核、交付说明）使用确定性输出，不产生调用。
 */
export function soloAgent(
  env: NodeJS.ProcessEnv,
  settings: ExecutionSettings & { reserve?: Reserve },
): Agent {
  // 一次调用承担两个节点的产出，因此关闭动态缩减并放宽单次调用时限。
  const complete = modelCompletion(env, false, {
    ...settings,
    dynamicTokens: false,
    retryTruncated: false,
    callSeconds: 600,
  });
  const cap = Number(env.OPENAI_MAX_OUTPUT_TOKENS) || 100000;
  // 前端与后端节点并行执行，共用同一次请求，第二个节点只等待结果。
  let pending: Promise<{ web: string; api: string }> | undefined;
  return async (step, task, upstream, signal, metrics = { requests: 0 }, context) => {
    if (step.format === "files") {
      pending ??= generate(
        complete,
        { ...step, maxOutputTokens: cap },
        task,
        upstream,
        signal,
        metrics,
        context,
      );
      const result = await pending;
      return step.role === "web" ? result.web : result.api;
    }
    if (step.role === "condition")
      return JSON.stringify({
        passed: true,
        feedback: "单次调用对照臂按确定性放行，不再调用模型复核",
        targets: [],
      });
    if (step.role === "test" || step.role === "docs")
      return "单次调用对照臂不单独生成测试与交付说明，源码一次调用的结果见文件包。";
    if (step.format)
      return JSON.stringify({
        summary: "单次调用对照臂",
        items: ["需求由一次调用整体兑现"],
      });
    return "单次调用对照臂：本节点不发起额外调用。";
  };
}

async function generate(
  complete: ReturnType<typeof modelCompletion>,
  step: Step,
  task: string,
  upstream: Parameters<Agent>[2],
  signal: AbortSignal,
  metrics: ModelMetrics,
  context: Parameters<Agent>[5],
) {
  const contract = context?.contract ?? upstream;
  const text = await complete(
    system(contract, step),
    { task, context: promptContext(context) },
    step,
    signal,
    metrics,
    false,
    undefined,
  );
  if (process.env.DEVFLOW_SOLO_DUMP)
    writeFileSync(process.env.DEVFLOW_SOLO_DUMP, text, { mode: 0o600 });
  return split(text);
}

function promptContext(context: Parameters<Agent>[5]) {
  if (!context) return undefined;
  const { ancestors, candidates, ...rest } = context;
  void ancestors;
  void candidates;
  return rest;
}

function system(contract: unknown, step: Step) {
  return (
    "你是软件研发团队的" +
    step.label +
    "。一次交付前后端的全部源码，不拆分子任务，不返回方案说明以外的内容。\n" +
    '只返回 JSON {"summary":"交付摘要","files":[{"path":"项目相对路径","content":"完整文件正文"}]}，不得输出 Markdown 围栏。按 JSON 规范转义换行和双引号。\n' +
    "前端文件限 frontend/src/ 下 .ts .tsx .css，必须包含 frontend/src/App.tsx，默认导出无必传参数的 React 组件，仅用 React、react-dom 和浏览器 API，fetch 使用相对路径 /api；main.tsx、Vite 与依赖清单由系统提供。\n" +
    "后端文件限 backend/src/ 下 .ts，必须包含 backend/src/index.ts，监听 127.0.0.1:3001，只使用 Express 5 默认导入和 Node.js 24 内置模块，使用 node:sqlite 的 DatabaseSync，ESM + tsx 启动。\n" +
    "禁止密钥、占位代码与伪实现。前端渲染页面、后端实现全部接口并建表。\n" +
    "接口契约（字段名、枚举原值、分页、权限与错误码必须严格遵守）：\n" +
    JSON.stringify(contract)
  );
}

function split(text: string): { web: string; api: string } {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) throw new ExecutionFailure("invalid_output");
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    throw new ExecutionFailure("invalid_output");
  }
  const files = (parsed as { files?: unknown })?.files;
  if (!Array.isArray(files)) throw new ExecutionFailure("invalid_output");
  const bucket = (role: keyof typeof prefixes) => {
    const items = files.filter(
      (f): f is Bundle["files"][number] =>
        !!f &&
        typeof f === "object" &&
        typeof (f as { path?: unknown }).path === "string" &&
        ((f as { path: string }).path.startsWith(prefixes[role]) ||
          (role === "web" &&
            ["frontend/src/main.tsx", "frontend/src/main.ts"].includes(
              (f as { path: string }).path,
            ))),
    );
    const summary =
      (parsed as { summary?: unknown })?.summary;
    return JSON.stringify({
      summary:
        typeof summary === "string" && summary.trim()
          ? summary.trim()
          : "单次调用交付",
      files: items.filter(
        (f) => !/^frontend\/src\/(main\.tsx?|app\.ts)$/i.test(f.path) || role !== "web",
      ),
      deleted: [],
    });
  };
  return { web: bucket("web"), api: bucket("api") };
}
