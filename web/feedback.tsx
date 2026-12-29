import {
  defaultReviewChars,
  canSplit,
  splitRole,
  type Flow,
  type Step,
} from "../shared/flow";
import "./feedback.css";

export function OutputSettings({
  step,
  flow,
  locked,
  update,
}: {
  step: Step;
  flow: Flow;
  locked: boolean;
  update: (fields: Partial<Step>) => void;
}) {
  const condition = step.role === "condition";
  const upstream = flow.steps.filter((s) =>
    flow.links.some((e) => e.source === s.id && e.target === step.id),
  );
  return (
    <div className="outputs">
      {condition ? (
        <>
          <label>
            最多退回修改
            <select
              disabled={locked}
              value={step.maxRevisions ?? 0}
              onChange={(e) => update({ maxRevisions: Number(e.target.value) })}
            >
              <option value={0}>0 次 · 只分支</option>
              {[1, 2, 3].map((i) => (
                <option key={i} value={i}>
                  {i} 次 · 最多审核 {i + 1} 轮
                </option>
              ))}
            </select>
          </label>
          <p>
            绿色出口为通过，橙色出口为未通过。请分别连线。审查返回
            passed、feedback 和可选的 targets。
          </p>
          {!!step.maxRevisions && (
            <p>
              可退回的直接上游为{" "}
              {upstream.map((s) => s.label).join("、") || "（尚未连接）"}
              。这些角色只能连向本节点。达到上限仍未通过时走橙色出口。
              单一上游拆分且有完整正文和依赖时，按 parts
              编号局部返工并更新依赖方；未指定时整体重做。
            </p>
          )}
          <p>演示模式首轮固定退回第一个上游，第二轮固定通过。</p>
          <label>
            验收正文预算（字符）
            <input
              type="number"
              min={0}
              step={1}
              disabled={locked}
              value={step.reviewChars ?? ""}
              placeholder={String(defaultReviewChars)}
              onChange={(e) =>
                update({
                  reviewChars:
                    e.target.value === "" ? undefined : e.target.valueAsNumber,
                })
              }
            />
          </label>
          <p>
            仅补充同一模型配置的直接上游子任务正文。留空默认{" "}
            {defaultReviewChars} 字符，超出时分项节选。填 0
            只看摘要。补充正文会增加输入费用，思考模型还可能需要更高的输出 Token
            上限。
          </p>
        </>
      ) : (
        <>
          <label>
            输出格式
            <select
              disabled={locked}
              value={step.format ?? "text"}
              onChange={(e) =>
                update({
                  split: e.target.value !== "text" ? undefined : step.split,
                  reviewChars:
                    e.target.value !== "text" ? undefined : step.reviewChars,
                  format:
                    e.target.value === "artifact"
                      ? "artifact"
                      : e.target.value === "contract"
                        ? "contract"
                        : e.target.value === "files"
                          ? "files"
                          : undefined,
                })
              }
            >
              <option value="text">自动 · 文本或源码审查引用</option>
              <option value="artifact">结构化 JSON · 摘要和要点</option>
              {(step.role === "web" || step.role === "api") && (
                <option value="files">项目源码 · 文件集合</option>
              )}
              {step.role === "plan" && (
                <option value="contract">共享接口契约 · JSON</option>
              )}
            </select>
          </label>
          {canSplit(step) && (
            <label className="ancestor-choice">
              <input
                type="checkbox"
                checked={splitRole(step)}
                disabled={locked}
                onChange={(e) =>
                  update({
                    split: e.target.checked,
                    reviewChars: e.target.checked
                      ? undefined
                      : step.reviewChars,
                  })
                }
              />
              参与自动拆分（需开启工作流拆分）
            </label>
          )}
          {step.role === "review" && !step.format && !step.split && (
            <>
              <label>
                交叉审查正文预算（字符）
                <input
                  type="number"
                  min={0}
                  step={1}
                  disabled={locked}
                  value={step.reviewChars ?? ""}
                  placeholder="0"
                  onChange={(e) =>
                    update({
                      reviewChars:
                        e.target.value === ""
                          ? undefined
                          : e.target.valueAsNumber,
                    })
                  }
                />
              </label>
              <p>
                留空或 0
                仅使用上游汇总。正数允许追加相同模型配置的可见分项原文。勾选读取全部上游后包含间接上游。
              </p>
            </>
          )}
          {step.format === "contract" && (
            <p>
              仅用于需求分析起点。服务端校验接口、对象、枚举和规则。所有有效下游共享同一份契约，包括不同模型配置。可在紧随其后的人工审批中修订。
            </p>
          )}
          {step.format === "files" && (
            <p>
              需要一个共享契约和各一个前后端文件节点。
              {step.role === "web"
                ? "前端入口 frontend/src/App.tsx"
                : "后端入口 backend/src/index.ts"}
              。返工时省略的文件会保留，只有 deleted
              明确列出的本节点旧文件才会移除。
            </p>
          )}
          {step.format === "artifact" && (
            <p>
              模型必须提供 summary 字符串和非空 items
              字符串数组。结构化节点只接收上下文和上游数据，不直接读取文件。
            </p>
          )}
        </>
      )}
      <label className="ancestor-choice">
        <input
          type="checkbox"
          disabled={locked}
          checked={!!step.includeAncestors}
          onChange={(e) =>
            update({ includeAncestors: e.target.checked || undefined })
          }
        />
        读取全部上游的最新结果
      </label>
      <p>
        {step.includeAncestors
          ? "包括当前路径上的间接上游，可能增加模型费用。"
          : "默认仅传递直接上游结果。"}
        独立分支互不可见。
      </p>
    </div>
  );
}
