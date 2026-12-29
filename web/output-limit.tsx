import type { Catalog } from "../shared/models";
import type { Step } from "../shared/flow";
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
