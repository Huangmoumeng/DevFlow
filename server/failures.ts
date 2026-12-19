const messages = {
  invalid_output:
    "结构化输出不符合约定，请检查 JSON 字段、反馈与目标节点后重试",
  cancelled: "运行已取消",
  checkpoint_failed: "节点进度保存失败，请检查数据库后从历史续跑",
  timeout: "请求或运行超时，请稍后重试",
  invalid_timeout: "OPENAI_TIMEOUT_MS 必须为 1–180000 的整数",
  unauthorized: "模型鉴权失败（401），请检查 API 密钥",
  rate_limited: "模型请求受限（429），请稍后重试或检查额度",
  invalid_citation: "审查结果缺少有效引用，或文件与行号不在所选范围内，请重试",
  empty_response: "模型未返回有效文本，请调整提示词后重试",
  truncated: "模型输出达到长度上限，已停止运行，请缩短任务或减少输入",
  execution_failed: "执行失败，请检查模型配置和网络",
};

export class ExecutionFailure extends Error {
  readonly code: keyof typeof messages;
  readonly nodeId?: string;
  constructor(code: keyof typeof messages, nodeId?: string) {
    super(messages[code]);
    this.code = code;
    this.nodeId = nodeId;
  }
}

// Never forward provider messages, headers, request bodies or stack traces.
export function classifyFailure(
  error: unknown,
  signal: AbortSignal,
  nodeId?: string,
): ExecutionFailure {
  if (error instanceof ExecutionFailure) return error;
  if (signal.aborted)
    return new ExecutionFailure(
      signal.reason?.name === "TimeoutError" ? "timeout" : "cancelled",
      nodeId,
    );
  const cause = error as {
    status?: number;
    name?: string;
    code?: string;
  } | null;
  if (cause?.status === 401)
    return new ExecutionFailure("unauthorized", nodeId);
  if (cause?.status === 429)
    return new ExecutionFailure("rate_limited", nodeId);
  if (
    cause?.name === "TimeoutError" ||
    cause?.name === "APIConnectionTimeoutError" ||
    cause?.code === "ETIMEDOUT" ||
    cause?.status === 408 ||
    cause?.status === 504
  )
    return new ExecutionFailure("timeout", nodeId);
  if (cause?.name === "AbortError")
    return new ExecutionFailure("cancelled", nodeId);
  return new ExecutionFailure("execution_failed", nodeId);
}
