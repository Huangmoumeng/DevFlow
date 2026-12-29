const messages = {
  wsl_unavailable:
    "找不到可用的 WSL 发行版。运行 wsl -l -q 查看名称，设置 DEVFLOW_WSL_DISTRO。尚未安装时运行 wsl --install -d Ubuntu，初始化后执行 npm run verify:setup",
  verification_unavailable:
    "隔离验证环境不可用，请检查 Linux、Bubblewrap 和 Chromium 依赖，重新运行 npm run verify:setup 后从历史续跑",
  verification_timeout: "隔离验证超时，已停止验证，可从历史续跑",
  verification_size: "验证文件超过 8 MiB 隔离传输上限",
  budget_exceeded:
    "工作流剩余费用预算不足以预留本次调用，已在发送前拦截。可调整预算或缩减任务后新建运行",
  invalid_plan:
    "拆分计划无效，请检查任务数量、标题是否重复和 JSON 格式，再从历史续跑",
  invalid_tool: "工具名称或参数无效，只允许一次已登记的工具调用",
  tool_approval: "缺少与工具请求匹配的人工审批，已阻止执行",
  tool_size: "工具输入或输出超出限制，请缩短内容",
  sandbox_timeout: "沙箱执行超时，已中止",
  sandbox_error: "沙箱执行失败，请检查同步脚本、返回值及内存用量",
  invalid_output:
    "结构化输出不符合约定，请检查 JSON 字段、反馈与目标节点后重试",
  repair_loop:
    "自动返工检测到重复错误，已停止继续调用模型。请修改需求、节点配置或使用历史版本恢复",
  cancelled: "运行已取消",
  checkpoint_failed: "节点进度保存失败，请检查数据库后从历史续跑",
  timeout: "单次模型调用超时，请检查模型响应速度或调高单次时限",
  run_timeout: "本次执行达到设置的总时限，可从历史续跑",
  idle_timeout: "工作流长时间没有节点完成，已停止本次执行，可从历史续跑",
  invalid_timeout: "OPENAI_TIMEOUT_MS 必须为 1–1800000 的整数",
  invalid_limit: "OPENAI_MAX_OUTPUT_TOKENS 必须为正整数或留空",
  unauthorized: "模型鉴权失败（401），请检查 API 密钥",
  rate_limited: "模型请求受限（429），请稍后重试或检查额度",
  invalid_citation: "审查结果缺少有效引用，或文件与行号不在所选范围内，请重试",
  empty_response: "模型未返回有效文本，请调整提示词后重试",
  refused: "模型拒绝生成本次内容，已停止执行，请检查任务范围",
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
  if (error instanceof ExecutionFailure)
    return nodeId && !error.nodeId
      ? new ExecutionFailure(error.code, nodeId)
      : error;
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
