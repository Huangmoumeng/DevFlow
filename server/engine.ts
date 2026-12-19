import {
  demoReview,
  reviewInstruction,
  modelFiles,
  parseReview,
  type Repository,
  type ReviewOutput,
} from "./repository.ts";
import { Annotation, END, START, StateGraph } from "@langchain/langgraph";
import { staticReview, staticInstruction } from "./static.ts";
import { classifyFailure, ExecutionFailure } from "./failures.ts";
import { ChatOpenAI } from "@langchain/openai";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import type { ModelMetrics, NodeMetric } from "../shared/metrics.ts";
import {
  validateGraph,
  type Flow,
  type RunEvent,
  type Step,
} from "../shared/flow.ts";

type Results = Record<string, string>;
const providerUsage = z.object({
  usage: z.object({
    prompt_tokens: z.number().int().nonnegative(),
    completion_tokens: z.number().int().nonnegative(),
  }),
});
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
  metrics?: ModelMetrics,
) => Promise<string | ReviewOutput>;

export const demo: Agent = async (step, task, upstream, signal) => {
  await delay(600, undefined, { signal });
  const samples = {
    plan: "验收要点：支持一级回复；仅作者或管理员可删除；无权限返回 403。",
    web: "组件：CommentThread、ReplyForm。提交中禁用按钮；删除失败时恢复列表。",
    api: "POST /tasks/:id/comments 接收 body 与 parentId。DELETE /comments/:id 校验成员身份与作者权限。",
    review:
      "联调建议：统一 parentId 为空时的格式，补充重复提交、越权删除和父评论已删除的测试。",
    test: "测试设计：用正常、空内容和重复提交三组输入，分别验证成功结果、表单提示和数据是否重复写入。",
    docs: "文档提纲：说明适用角色与前置条件，给出一次完整操作示例，列出常见失败原因和恢复步骤。",
    custom: "自定义节点已接收输入。配置模型后按提示词生成结果。",
    static: "静态检查需要先选择审查文件。",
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
  return async (step) =>
    step.role === "static"
      ? staticReview(files, step.id)
      : demoReview(files, step);
}

export function modelAgent(
  env: NodeJS.ProcessEnv = process.env,
  repository?: Repository,
  staticId?: string,
): Agent {
  const files = repository && modelFiles(repository);
  const complete = modelCompletion(env);
  return async (step, task, upstream, signal, metrics) => {
    if (step.role === "static") {
      if (!repository) throw Error("静态检查需要先选择审查文件");
      return staticReview(repository, step.id);
    }
    if (metrics) metrics.model = env.OPENAI_MODEL || "gpt-4.1-mini";
    const system =
      "你是软件研发团队的" +
      step.label +
      "。请用中文作答。只输出方案或代码草案，不能声称已运行代码。" +
      step.prompt +
      (repository ? "\n" + reviewInstruction : "") +
      (staticId && Object.hasOwn(upstream, staticId)
        ? "\n" + staticInstruction
        : "");
    const text = await complete(
      system,
      { task, upstream, files },
      step.id,
      signal,
      metrics,
    );
    return repository ? parseReview(repository, text, step.id, metrics) : text;
  };
}

export function modelCompletion(env: NodeJS.ProcessEnv) {
  const timeout = Number(env.OPENAI_TIMEOUT_MS || 60000);
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > 180000)
    throw new ExecutionFailure("invalid_timeout");
  return async (
    system: string,
    input: unknown,
    nodeId: string,
    signal: AbortSignal,
    metrics?: ModelMetrics,
  ) => {
    const configuredTemperature = env.OPENAI_TEMPERATURE?.trim();
    const model = new ChatOpenAI({
      apiKey: env.OPENAI_API_KEY,
      model: env.OPENAI_MODEL || "gpt-4.1-mini",
      temperature: configuredTemperature
        ? Number(configuredTemperature)
        : undefined,
      configuration: {
        baseURL: env.OPENAI_BASE_URL || undefined,
        fetch: async (input, init) => {
          if (metrics) metrics.requests++;
          const response = await fetch(input, { ...init, redirect: "error" });
          if (metrics && response.ok) {
            // LangChain normalizes missing usage to zero.
            const json: unknown = await response
              .clone()
              .json()
              .catch(() => null);
            const result = providerUsage.safeParse(json);
            if (result.success) {
              const { prompt_tokens: input, completion_tokens: output } =
                result.data.usage;
              metrics.usage = { input, output };
              const inputRate = Number(
                env.OPENAI_INPUT_USD_PER_MTOK?.trim() || NaN,
              );
              const outputRate = Number(
                env.OPENAI_OUTPUT_USD_PER_MTOK?.trim() || NaN,
              );
              const estimate = (input * inputRate + output * outputRate) / 1e6;
              if (
                inputRate >= 0 &&
                outputRate >= 0 &&
                Number.isFinite(estimate)
              )
                metrics.estimatedUsd = estimate;
            }
          }
          return response;
        },
      },
      maxRetries: 1,
      timeout,
      maxTokens: 1600,
    });
    const requestSignal = AbortSignal.any([
      signal,
      AbortSignal.timeout(timeout),
    ]);
    try {
      // generate() exposes an empty choices list without dereferencing its first item.
      const { generations } = await model.generate(
        [
          [
            ["system", system],
            ["human", JSON.stringify(input)],
          ],
        ],
        { signal: requestSignal },
      );
      const reply = generations[0]?.[0];
      if (
        reply?.generationInfo?.finish_reason === "length" ||
        reply?.generationInfo?.normalized_finish_reason === "length"
      )
        throw new ExecutionFailure("truncated", nodeId);
      if (typeof reply?.text !== "string" || !reply.text.trim())
        throw new ExecutionFailure("empty_response", nodeId);
      return reply.text;
    } catch (error) {
      throw classifyFailure(error, requestSignal, nodeId);
    }
  };
}

export async function execute(
  flow: Flow,
  agent: Agent,
  emit: (event: RunEvent) => void,
  signal: AbortSignal,
  onMetric?: (metric: NodeMetric) => void,
  completed: ReadonlyMap<string, string> = new Map(),
) {
  const parents = validateGraph(flow);
  const graph = new StateGraph(state);
  // Register dynamic node names before constructing the dependency barriers.
  const nodes = Object.fromEntries(
    flow.steps.map((step) => [
      step.id,
      async ({ results }: typeof state.State) => {
        signal.throwIfAborted();
        // Preserve LangGraph's fan-in barriers without calling a committed node again.
        const cached = completed.get(step.id);
        if (cached !== undefined) return { results: { [step.id]: cached } };
        emit({ type: "start", id: step.id });
        const inputs = Object.fromEntries(
          parents.get(step.id)!.map((id) => [id, results[id]]),
        );
        const began = performance.now();
        const measured: ModelMetrics = { requests: 0 };
        let output: string | ReviewOutput;
        try {
          output = await agent(step, flow.task, inputs, signal, measured);
          signal.throwIfAborted();
        } catch (error) {
          onMetric?.({
            ...measured,
            nodeId: step.id,
            durationMs: performance.now() - began,
            outcome: "error",
          });
          throw error;
        }
        const result = typeof output === "string" ? { text: output } : output;
        const event = { type: "done", id: step.id, ...result } as const;
        onMetric?.({
          ...measured,
          nodeId: step.id,
          durationMs: performance.now() - began,
          outcome: "done",
        });
        emit(event);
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
