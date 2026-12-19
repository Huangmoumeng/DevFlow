import { Worker } from "node:worker_threads";
import { createHash } from "node:crypto";
import {
  toolCallSchema,
  type ToolInput,
  type ToolCall,
} from "../shared/tools.ts";
import { ExecutionFailure } from "./failures.ts";

export const toolDefinitions = [
  {
    name: "text_stats",
    description: "统计每个输入的字符数与行数。",
    properties: {},
    required: [],
  },
  {
    name: "check_json",
    description: "逐项检查输入文本是否为有效 JSON。",
    properties: {},
    required: [],
  },
  {
    name: "run_javascript",
    description:
      "运行同步 JS 函数体，读取 input.task、input.context、input.upstream，需 return 可序列化的结果。",
    properties: {
      code: {
        type: "string",
        description: "同步 JavaScript 函数体，最多 8000 字符。",
      },
    },
    required: ["code"],
  },
].map(({ name, description, properties, required }) => ({
  type: "function" as const,
  function: {
    name,
    description,
    parameters: {
      type: "object",
      properties,
      required,
      additionalProperties: false,
    },
  },
}));

export function callHash(call: ToolCall) {
  return createHash("sha256")
    .update(JSON.stringify(toolCallSchema.parse(call)))
    .digest("hex");
}

function sandbox(code: string, input: string, signal: AbortSignal) {
  return new Promise<string>((resolve, reject) => {
    signal.throwIfAborted();
    const extension = import.meta.filename.endsWith(".ts") ? "ts" : "js";
    const worker = new Worker(
      new URL("./sandbox-worker." + extension, import.meta.url),
      {
        workerData: { code, input },
        env: {},
        execArgv: [],
        resourceLimits: {
          maxOldGenerationSizeMb: 48,
          maxYoungGenerationSizeMb: 8,
          stackSizeMb: 2,
        },
      },
    );
    let finished = false;
    const stop = (value?: string, error?: unknown) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
      void worker.terminate();
      if (error) reject(error);
      else resolve(value!);
    };
    const cancel = () => stop(undefined, signal.reason);
    const timer = setTimeout(
      () => stop(undefined, new ExecutionFailure("sandbox_timeout")),
      3000,
    );
    signal.addEventListener("abort", cancel, { once: true });
    worker.once("message", ({ text, error }) => {
      if (error === "sandbox_timeout" || error === "tool_size")
        return stop(undefined, new ExecutionFailure(error));
      if (typeof text !== "string" || Buffer.byteLength(text) > 8192)
        return stop(undefined, new ExecutionFailure("sandbox_error"));
      try {
        JSON.parse(text);
        stop(text);
      } catch {
        stop(undefined, new ExecutionFailure("sandbox_error"));
      }
    });
    worker.once("error", () =>
      stop(undefined, new ExecutionFailure("sandbox_error")),
    );
    worker.once("exit", () =>
      stop(undefined, new ExecutionFailure("sandbox_error")),
    );
  });
}

export async function invokeTool(
  raw: unknown,
  input: ToolInput,
  approvedHash: string | undefined,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const request = toolCallSchema.safeParse(raw);
  if (!request.success) throw new ExecutionFailure("invalid_tool");
  const call = request.data;
  const hash = callHash(call);
  if (hash !== approvedHash) throw new ExecutionFailure("tool_approval");
  const json = JSON.stringify(input);
  if (Buffer.byteLength(json) > 65536) throw new ExecutionFailure("tool_size");
  const start = performance.now();
  let text: string;
  if (call.name === "run_javascript")
    text = await sandbox(call.code, json, signal);
  else {
    const values = Object.keys(input.upstream).length
      ? input.upstream
      : { task: input.task };
    text = JSON.stringify(
      Object.fromEntries(
        Object.entries(values).map(([id, value]) => {
          if (call.name === "text_stats")
            return [
              id,
              {
                characters: [...value].length,
                lines: value.split(/\r?\n/).length,
              },
            ];
          try {
            JSON.parse(value);
            return [id, { valid: true }];
          } catch {
            return [id, { valid: false }];
          }
        }),
      ),
    );
  }
  return {
    text,
    receipt: {
      name: call.name,
      callHash: hash,
      durationMs: performance.now() - start,
      bytes: Buffer.byteLength(text),
    },
  };
}
