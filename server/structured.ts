import { z } from "zod";
import { mergeFiles } from "../shared/project-files.ts";
import {
  contractSchema,
  contractShape,
  contractIssue,
} from "../shared/contract.ts";
import {
  artifactSchema,
  decisionSchema,
  type RunEvent,
  type Step,
} from "../shared/flow.ts";
import {
  maxRepairs,
  planSchema,
  type ExecutionSettings,
} from "../shared/execution.ts";
import type { ModelMetrics, NodeMetric } from "../shared/metrics.ts";
import type { AgentContext } from "./runtime.ts";
import type { Agent } from "./engine.ts";
import { classifyFailure, ExecutionFailure } from "./failures.ts";

type Kind = "artifact" | "decision" | "plan" | "contract" | "files";

// Keep the wire schema small for compatible servers. Local Zod and graph
// validation remain authoritative, including lengths, targets and uniqueness.
function object(properties: Record<string, unknown>) {
  return {
    type: "object",
    properties,
    required: Object.keys(properties),
    additionalProperties: false,
  };
}
const string = { type: "string" };
const strings = { type: "array", items: string };
const { $schema: _dialect, ...contractWire } = z.toJSONSchema(contractShape);
function fileOutput(role?: Step["role"]) {
  const path =
    role === "web" || role === "api"
      ? {
          type: "string",
          pattern:
            role === "web"
              ? "^frontend/src/(?:[A-Za-z0-9_-][A-Za-z0-9_.-]*/)*[A-Za-z0-9_-][A-Za-z0-9_.-]*\\.(?:tsx?|css)$"
              : "^backend/src/(?:[A-Za-z0-9_-][A-Za-z0-9_.-]*/)*[A-Za-z0-9_-][A-Za-z0-9_.-]*\\.ts$",
          description:
            role === "web"
              ? "首次包含 frontend/src/App.tsx，排除 main.tsx 和脚手架"
              : "首次包含 backend/src/index.ts，排除依赖清单、数据库和脚手架",
        }
      : string;
  return object({
    summary: string,
    files: { type: "array", items: object({ path, content: string }) },
    deleted: {
      type: "array",
      items: {
        type: "string",
        ...("pattern" in path ? { pattern: path.pattern } : {}),
      },
    },
  });
}
const schemas = {
  contract: contractWire,
  artifact: object({ summary: string, items: strings }),
  decision: object({
    passed: { type: "boolean" },
    feedback: string,
    targets: strings,
  }),
  plan: object({
    tasks: {
      type: "array",
      items: object({
        title: string,
        scope: string,
        dependsOn: { type: "array", items: { type: "integer" } },
      }),
    },
  }),
};
export function responseFormat(kind: Kind | "revision", role?: Step["role"]) {
  return {
    type: "json_schema" as const,
    json_schema: {
      name: "devflow_" + kind,
      strict: true,
      schema:
        kind === "files"
          ? fileOutput(role)
          : kind === "revision"
            ? object({
                passed: { type: "boolean" },
                feedback: string,
                targets: strings,
                parts: { type: "array", items: { type: "integer" } },
              })
            : schemas[kind],
    },
  };
}

class Invalid extends Error {}

// Never include model text, provider errors, extra key names or field values in diagnostics.
function issueText(issue: z.core.$ZodIssue, kind: Kind) {
  const path =
    issue.path
      .map((key, i) =>
        typeof key === "number"
          ? "[" + key + "]"
          : (i ? "." : "") + String(key),
      )
      .join("") || "根对象";
  if (kind === "plan" && issue.path.includes("dependsOn"))
    return (
      path +
      " 需要数组，只能引用排在当前项之前的正整数编号，从 1 开始且不可重复，无依赖填 []"
    );
  switch (issue.code) {
    case "unrecognized_keys":
      return path + " 含有未定义字段，请删除多余字段";
    case "too_small":
      return (
        path +
        " 不能为空，最少 " +
        issue.minimum +
        (issue.origin === "array" ? " 项" : " 字符")
      );
    case "too_big":
      return (
        path +
        " 超出上限，最多 " +
        issue.maximum +
        (issue.origin === "array" ? " 项" : " 字符")
      );
    case "invalid_type":
      return (
        path +
        " 必须是" +
        ({ array: "数组", string: "字符串", object: "对象", boolean: "布尔值" }[
          String(issue.expected)
        ] ?? "规定类型")
      );
    case "custom":
      return kind === "plan"
        ? "tasks 的标题不能重复"
        : "passed 为 true 时 targets 和 parts 必须为空";
    default:
      return path + " 的格式不正确";
  }
}

function decode(text: string, kind: Kind) {
  const trimmed = text.trim();
  const stripped = trimmed
    .replace(/^\x60{3}(?:json)?\s*([\s\S]*?)\s*\x60{3}$/i, "$1")
    .trim();
  try {
    return {
      raw: JSON.parse(stripped) as unknown,
      extracted: trimmed !== stripped,
    };
  } catch {
    // Only accept a single top-level object. Do not salvage nested values
    // from arrays, concatenate candidates or infer a branch from prose.
    const first = stripped.indexOf("{"),
      last = stripped.lastIndexOf("}");
    if (
      kind !== "decision" &&
      first >= 0 &&
      last > first &&
      !/[\[\]}]/.test(stripped.slice(0, first)) &&
      !/[\[{\]]/.test(stripped.slice(last + 1))
    ) {
      try {
        return {
          raw: JSON.parse(stripped.slice(first, last + 1)) as unknown,
          extracted: true,
        };
      } catch {
        /* Use a fixed, payload-free diagnostic below. */
      }
    }
    throw new Invalid(
      "需要单个合法 JSON 对象，请检查引号、逗号、括号和额外说明",
    );
  }
}

function validate(kind: Kind, raw: unknown, context: AgentContext, step: Step) {
  if (kind === "files") {
    const previous = context.previous
      ? JSON.parse(context.previous)
      : undefined;
    try {
      return { kind, bundle: mergeFiles(step.role, raw, previous) } as const;
    } catch (error) {
      throw new Invalid(
        error instanceof Error ? error.message : "项目文件校验失败",
      );
    }
  }
  if (kind === "contract") {
    const result = contractSchema.safeParse(raw);
    if (!result.success)
      throw new Invalid(contractIssue(result.error.issues[0]));
    return { kind, contract: result.data } as const;
  }
  if (kind === "plan" && context.split?.phase === "plan") {
    const result = planSchema.safeParse(raw);
    if (!result.success)
      throw new Invalid(issueText(result.error.issues[0], kind));
    if (result.data.tasks.length > context.split.limit)
      throw new Invalid("tasks 最多 " + context.split.limit + " 项");
    return { kind, plan: result.data } as const;
  }
  if (kind === "decision") {
    const result = decisionSchema.safeParse(raw);
    if (!result.success)
      throw new Invalid(issueText(result.error.issues[0], kind));
    const targets = result.data.targets ?? [];
    const parts = result.data.parts ?? [];
    if (
      parts.length &&
      (!context.partCount ||
        parts.some((p) => p > context.partCount!) ||
        new Set(parts).size !== parts.length)
    )
      throw new Invalid(
        "parts 只能填写当前上游可修改的子任务编号，从 1 开始且不能重复，无法定位时填 []",
      );
    for (const [i, id] of targets.entries()) {
      if (!Object.hasOwn(context.candidates ?? {}, id))
        throw new Invalid("targets[" + i + "] 必须是本轮有效直接上游的节点 ID");
      if (targets.indexOf(id) !== i)
        throw new Invalid("targets[" + i + "] 与前面的节点重复");
    }
    return { kind, decision: result.data } as const;
  }
  const result = artifactSchema.safeParse(raw);
  if (!result.success)
    throw new Invalid(issueText(result.error.issues[0], kind));
  return { kind: "artifact", artifact: result.data } as const;
}

export async function generateStructured({
  beforeCall,
  step,
  task,
  upstream,
  context,
  agent,
  signal,
  emit,
  onMetric,
  settings,
}: {
  beforeCall?: () => void;
  step: Step;
  task: string;
  upstream: Record<string, string>;
  context: AgentContext;
  agent: Agent;
  signal: AbortSignal;
  emit: (event: RunEvent) => void;
  onMetric?: (metric: NodeMetric) => void;
  settings: ExecutionSettings;
}) {
  const kind =
    context.split?.phase === "plan"
      ? "plan"
      : step.role === "condition"
        ? "decision"
        : (step.format ?? "artifact");
  const limit = Math.min(maxRepairs, settings.repairLimit ?? maxRepairs);
  const round =
    context.round > 1 || kind === "decision" ? context.round : undefined;
  let repair: AgentContext["repair"];
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    beforeCall?.();
    if (repair)
      emit({
        type: "repair",
        id: step.id,
        round,
        repair: attempt,
        text: repair.issue,
      });
    signal.throwIfAborted();
    const started = performance.now();
    const m: ModelMetrics = {
      requests: 0,
      repair: attempt || undefined,
      splitStage: kind === "plan" ? "plan" : undefined,
    };
    let outcome: NodeMetric["outcome"] = "error";
    try {
      const text = await agent(
        step,
        task,
        upstream,
        signal,
        m,
        repair ? { ...context, repair } : context,
      );
      signal.throwIfAborted();
      if (typeof text !== "string" || !text.trim())
        throw new ExecutionFailure("empty_response", step.id);
      m.jsonCompliant = false;
      try {
        const { raw, extracted } = decode(text, kind);
        const value = validate(kind, raw, context, step);
        m.jsonCompliant = true;
        if (extracted) m.extracted = true;
        outcome = "done";
        return { ...value, extracted: extracted || undefined };
      } catch (error) {
        if (!(error instanceof Invalid)) throw error;
        m.formatIssue = error.message;
        if (attempt < limit) {
          repair = { issue: error.message, previous: text.slice(0, 12000) };
          continue;
        }
        if (kind === "artifact" && settings.allowTextFallback) {
          m.textFallback = true;
          outcome = "done";
          return { kind: "text", text } as const;
        }
        const failure = new ExecutionFailure(
          kind === "plan" ? "invalid_plan" : "invalid_output",
          step.id,
        );
        failure.message =
          (kind === "plan" ? "拆分计划" : "结构化输出") +
          "校验失败 · " +
          error.message +
          "（已尝试修复 " +
          attempt +
          " 次）";
        throw failure;
      }
    } catch (error) {
      throw classifyFailure(error, signal, step.id);
    } finally {
      onMetric?.({
        ...m,
        nodeId: step.id,
        round,
        durationMs: performance.now() - started,
        outcome,
      });
    }
  }
}
