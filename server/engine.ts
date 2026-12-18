import {
  demoReview,
  reviewInstruction,
  modelFiles,
  parseReview,
  type Repository,
  type ReviewOutput,
} from "./repository.ts";
import { Annotation, END, START, StateGraph } from "@langchain/langgraph";
import { classifyFailure, ExecutionFailure } from "./failures.ts";
import { ChatOpenAI } from "@langchain/openai";
import { setTimeout as delay } from "node:timers/promises";
import {
  validateGraph,
  type Flow,
  type RunEvent,
  type Step,
} from "../shared/flow.ts";

type Results = Record<string, string>;
const state = Annotation.Root({
  results: Annotation<Results>({
    reducer: (a, b) => ({ ...a, ...b }),
    default: () => ({}),
  }),
});
export type Agent = (
  step: Step,
  task: string,
  upstream: Results,
  signal: AbortSignal,
) => Promise<string | ReviewOutput>;

export const demo: Agent = async (step, task, upstream, signal) => {
  await delay(600, undefined, { signal });
  const samples = {
    plan: "验收要点：支持一级回复；仅作者或管理员可删除；无权限返回 403。",
    web: "组件：CommentThread、ReplyForm。提交中禁用按钮；删除失败时恢复列表。",
    api: "POST /tasks/:id/comments 接收 body 与 parentId。DELETE /comments/:id 校验成员身份与作者权限。",
    review:
      "联调建议：统一 parentId 为空时的格式，补充重复提交、越权删除和父评论已删除的测试。",
    custom: "自定义节点已接收输入。配置模型后按提示词生成结果。",
  };
  return [
    "[演示 · 固定样例]",
    task,
    step.prompt,
    "上游节点：" + (Object.keys(upstream).join(", ") || "无"),
    samples[step.role],
  ].join("\n\n");
};

export function demoAgent(files?: Repository): Agent {
  if (!files) return demo;
  return async (step) => demoReview(files, step);
}

export function modelAgent(
  env: NodeJS.ProcessEnv = process.env,
  repository?: Repository,
): Agent {
  const files = repository && modelFiles(repository);
  const timeout = Number(env.OPENAI_TIMEOUT_MS || 60000);
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > 180000)
    throw new ExecutionFailure("invalid_timeout");
  const model = new ChatOpenAI({
    apiKey: env.OPENAI_API_KEY,
    model: env.OPENAI_MODEL || "gpt-4.1-mini",
    configuration: { baseURL: env.OPENAI_BASE_URL || undefined },
    maxRetries: 1,
    timeout,
    maxTokens: 1600,
  });
  return async (step, task, upstream, signal) => {
    const requestSignal = AbortSignal.any([
      signal,
      AbortSignal.timeout(timeout),
    ]);
    try {
      // generate() exposes an empty choices list without dereferencing its first item.
      const { generations } = await model.generate(
        [
          [
            [
              "system",
              "你是软件研发团队的" +
                step.label +
                "。请用中文作答。只输出方案或代码草案，不能声称已运行代码。" +
                step.prompt +
                (repository ? "\n" + reviewInstruction : ""),
            ],
            ["human", JSON.stringify({ task, upstream, files })],
          ],
        ],
        { signal: requestSignal },
      );
      const reply = generations[0]?.[0];
      if (
        reply?.generationInfo?.finish_reason === "length" ||
        reply?.generationInfo?.normalized_finish_reason === "length"
      )
        throw new ExecutionFailure("truncated", step.id);
      if (typeof reply?.text !== "string" || !reply.text.trim())
        throw new ExecutionFailure("empty_response", step.id);
      return repository
        ? parseReview(repository, reply.text, step.id)
        : reply.text;
    } catch (error) {
      throw classifyFailure(error, requestSignal, step.id);
    }
  };
}

export async function execute(
  flow: Flow,
  agent: Agent,
  emit: (event: RunEvent) => void,
  signal: AbortSignal,
) {
  const parents = validateGraph(flow);
  const graph = new StateGraph(state);
  // Register dynamic node names before constructing the dependency barriers.
  const nodes = Object.fromEntries(
    flow.steps.map((step) => [
      step.id,
      async ({ results }: typeof state.State) => {
        signal.throwIfAborted();
        emit({ type: "start", id: step.id });
        const inputs = Object.fromEntries(
          parents.get(step.id)!.map((id) => [id, results[id]]),
        );
        const output = await agent(step, flow.task, inputs, signal);
        signal.throwIfAborted();
        const result = typeof output === "string" ? { text: output } : output;
        emit({ type: "done", id: step.id, ...result });
        return { results: { [step.id]: result.text } };
      },
    ]),
  );
  const builder = graph.addNode(nodes);
  for (const { id } of flow.steps) {
    const deps = parents.get(id)!;
    builder.addEdge(deps.length ? deps : START, id);
    if (!flow.links.some((edge) => edge.source === id))
      builder.addEdge(id, END);
  }
  await builder
    .compile()
    .invoke({ results: {} }, { signal, maxConcurrency: 4 });
  emit({ type: "finish" });
}
