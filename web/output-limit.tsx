import { useState } from "react";
import { Play } from "lucide-react";
import type { Catalog } from "../shared/models";
import {
  failedModelStep,
  resumedLimit,
  type Run,
  type Step,
  type Flow,
  type OutputOverride,
} from "../shared/flow";
import {
  catalogLimit,
  outputLimit,
  roleLimit,
  tokenLimitSchema,
} from "../shared/tokens";

export function NodeLimit({
  step,
  catalog,
  locked,
  change,
}: {
  step: Step;
  catalog: Catalog;
  locked: boolean;
  change: (limit?: number) => void;
}) {
  const configured = catalogLimit(step, catalog);
  const inherited = configured ?? roleLimit(step.role);
  const valid =
    step.maxOutputTokens === undefined ||
    tokenLimitSchema.safeParse(step.maxOutputTokens).success;
  return (
    <div className="output-limit">
      <label>
        节点最大输出 Token
        <input
          type="number"
          min={1}
          step={1}
          disabled={locked}
          value={step.maxOutputTokens ?? ""}
          aria-invalid={!valid}
          placeholder={String(inherited)}
          onChange={(e) =>
            change(e.target.value === "" ? undefined : e.target.valueAsNumber)
          }
        />
      </label>
      {valid ? (
        <p>
          每次调用最多 <b>{outputLimit(step, configured)}</b> Token ·{" "}
          {step.maxOutputTokens
            ? "节点覆盖"
            : configured
              ? "继承模型配置"
              : "角色默认值"}
          。留空使用{configured ? "模型设置" : "角色默认值"} {inherited}。
        </p>
      ) : (
        <p role="alert">请填写正整数或留空。</p>
      )}
    </div>
  );
}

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
  const previous = resumedLimit(run, step?.id ?? "");
  const effective =
    step && (previous ?? outputLimit(step, catalogLimit(step, catalog)));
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
            step && parsed.success
              ? { nodeId: step.id, maxOutputTokens: parsed.data }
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
              Token。填写后仅覆盖本次运行中该节点的后续调用，不修改模型或画布。请确认模型支持所填上限。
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
