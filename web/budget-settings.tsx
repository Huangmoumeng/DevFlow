import {
  costBudgetSchema,
  flashPeak,
  type ExecutionSettings,
} from "../shared/execution";
import "./budget.css";

export function BudgetSettings({
  value,
  locked = false,
  change,
}: {
  value: ExecutionSettings;
  locked?: boolean;
  change: (patch: ExecutionSettings) => void;
}) {
  const budget = value.costBudget;
  const fields = [
    ["limit", "本次工作流上限（元）"],
    ["input", "输入单价"],
    ["cached", "缓存命中单价"],
    ["output", "输出单价"],
  ] as const;
  return (
    <details className="budget-panel">
      <summary>
        Token、思考与费用
        <small>
          {value.dynamicTokens ? "动态额度" : "固定额度"} ·{" "}
          {value.thinkingEffort ?? "跟随模型"} ·{" "}
          {budget ? "¥" + budget.limit : "未限费用"}
        </small>
      </summary>
      <fieldset disabled={locked}>
        <label>
          <input
            type="checkbox"
            checked={!!value.dynamicTokens}
            onChange={(e) => change({ dynamicTokens: e.target.checked })}
          />
          动态分配输出 Token
        </label>
        <label>
          <input
            type="checkbox"
            checked={!!value.retryTruncated}
            onChange={(e) => change({ retryTruncated: e.target.checked })}
          />
          截断后自动精简并重试一次
        </label>
        <p>
          按任务阶段、角色和输入长度分配。重试会计费，最多用到当前节点的输出上限。思考
          Token 计入输出。
        </p>
        <label>
          DeepSeek 思考强度
          <select
            value={value.thinkingEffort ?? ""}
            onChange={(e) =>
              change({
                thinkingEffort: (e.target.value ||
                  undefined) as ExecutionSettings["thinkingEffort"],
              })
            }
          >
            <option value="">跟随模型</option>
            <option value="low">低 · low</option>
            <option value="high">高 · high</option>
            <option value="max">最高 · max</option>
          </select>
        </label>
        <p>仅对已识别的 DeepSeek 型号发送强度参数。其他模型沿用原配置。</p>
        <label>
          <input
            type="checkbox"
            checked={!!budget}
            onChange={(e) =>
              change({
                costBudget: e.target.checked
                  ? { limit: 5, ...flashPeak }
                  : undefined,
              })
            }
          />
          限制工作流预估费用
        </label>
        {budget && (
          <>
            <p>
              单价单位为元 / 百万 Token，预填 Flash
              高峰参考价。所有模型共用此表，混用时请按最高单价填写。
            </p>
            <div className="budget-fields">
              {fields.map(([key, title]) => (
                <label key={key}>
                  {title}
                  <input
                    type="number"
                    min="0"
                    step="any"
                    value={Number.isNaN(budget[key]) ? "" : budget[key]}
                    onChange={(e) =>
                      change({
                        costBudget: {
                          ...budget,
                          [key]: e.target.valueAsNumber,
                        },
                      })
                    }
                  />
                </label>
              ))}
            </div>
            {!costBudgetSchema.safeParse(budget).success && (
              <p role="alert">
                上限、输入和输出单价须大于零，缓存单价应在零与输入价之间。
              </p>
            )}
            <p>
              每次发送前预留输入与输出费用，余额不足即停止。续跑累计计费，未报告用量保留预扣。服务商实际账单可能有差异。
            </p>
          </>
        )}
      </fieldset>
    </details>
  );
}
