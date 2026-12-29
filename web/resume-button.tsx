import { useState } from "react";
import { Play } from "lucide-react";
import type { Catalog } from "../shared/models";
import {
  failedModelStep,
  resumedOutput,
  type Run,
  type Flow,
  type OutputOverride,
} from "../shared/flow";
import {
  catalogLimit,
  outputLimit,
  tokenLimitSchema,
  supportsThinkingSwitch,
} from "../shared/tokens";

export function ResumeButton({
  run,
  catalog,
  canvas,
  locked,
  submit,
}: {
  run: Run;
  catalog: Catalog;
  canvas: Flow;
  locked: boolean;
  submit: (override?: OutputOverride) => void;
}) {
  const step = failedModelStep(run);
  const [value, setValue] = useState("");
  const parsed = tokenLimitSchema.safeParse(Number(value));
  const invalid = !!step && value !== "" && !parsed.success;
  const metric = run.metrics?.nodes.findLast(
    (n) => n.nodeId === step?.id && n.outcome === "error",
  );
  const previous = resumedOutput(run, step?.id ?? "");
  const model = step?.modelId
    ? catalog.models.find((p) => p.id === step.modelId)?.model
    : catalog.defaultModel;
  const canDisable = supportsThinkingSwitch(model);
  const canShorten =
    step?.role === "web" && !step.format && !run.checkpoint?.files?.length;
  const [disableThinking, toggleThinking] = useState(
    !!previous?.disableThinking && canDisable,
  );
  const [conciseFrontend, toggleConcise] = useState(
    !!previous?.conciseFrontend && canShorten,
  );
  const changed =
    disableThinking !== !!previous?.disableThinking ||
    conciseFrontend !== !!previous?.conciseFrontend;
  const effective =
    step &&
    (previous?.maxOutputTokens ??
      outputLimit(step, catalogLimit(step, catalog)));
  const edited =
    step &&
    canvas.steps.find(
      (s) =>
        s.id === step.id &&
        s.role === step.role &&
        s.modelId === step.modelId &&
        s.label === step.label,
    )?.maxOutputTokens;
  const legacy =
    step && run.events.at(-1)?.code === "truncated" && !metric?.maxOutputTokens;
  return (
    <form
      className="retry-limit"
      onSubmit={(e) => {
        e.preventDefault();
        if (!invalid && !locked)
          submit(
            step && effective && (parsed.success || changed)
              ? {
                  nodeId: step.id,
                  maxOutputTokens: parsed.data ?? effective,
                  ...(disableThinking ? { disableThinking } : {}),
                  ...(conciseFrontend ? { conciseFrontend } : {}),
                }
              : undefined,
          );
      }}
    >
      {step && (
        <>
          <div className="line">
            <strong>{step.label}</strong>
            {legacy && (
              <small>
                旧版请求上限 1600 Token
                {metric?.usage && " · 实际输出 " + metric.usage.output}
              </small>
            )}
          </div>
          <label>
            续跑最大输出 Token
            <input
              type="number"
              min={1}
              step={1}
              value={value}
              placeholder={String(effective)}
              disabled={locked}
              onChange={(e) => setValue(e.target.value)}
            />
          </label>
          {canDisable && (
            <>
              <label className="retry-toggle">
                <input
                  type="checkbox"
                  checked={disableThinking}
                  onChange={(e) => toggleThinking(e.target.checked)}
                  disabled={locked}
                />
                关闭此节点的 DeepSeek 思考模式
              </label>
              <p>
                {step.role === "condition"
                  ? "关闭思考可能漏掉跨节点冲突。正式验收建议保留思考，遇到截断时优先提高输出上限。"
                  : "关闭思考可减少推理开销，复杂任务可能遗漏细节。"}
              </p>
            </>
          )}
          {canShorten && (
            <>
              <label className="retry-toggle">
                <input
                  type="checkbox"
                  checked={conciseFrontend}
                  onChange={(e) => toggleConcise(e.target.checked)}
                  disabled={locked}
                />
                精简前端输出
              </label>
              <p>
                要求模型只生成一个核心组件，代码控制在 100
                行内，列出未覆盖的需求。
              </p>
            </>
          )}
          {edited !== undefined &&
            tokenLimitSchema.safeParse(edited).success &&
            edited !== effective && (
              <button
                type="button"
                disabled={locked}
                onClick={() => setValue(String(edited))}
              >
                使用画布中的 {edited} Token
              </button>
            )}
          {invalid ? (
            <p role="alert">请填写正整数或留空。</p>
          ) : (
            <p>
              留空使用 {effective}{" "}
              Token。以上设置仅影响本次运行中该节点的后续调用，不修改模型或画布。
            </p>
          )}
        </>
      )}
      <button type="submit" className="primary" disabled={locked || invalid}>
        <Play /> 从检查点继续
      </button>
    </form>
  );
}
