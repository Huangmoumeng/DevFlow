import { ContractView } from "./contract";
import { FileRound } from "./project-export";
import { checkLabels } from "../shared/verification";
import {
  defaultReviewChars,
  canSplit,
  splitRole,
  type Flow,
  type Step,
  type RunEvent,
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

export function RoundResults({
  events,
  flow,
}: {
  events: RunEvent[];
  flow: Flow;
}) {
  const done = events.filter((e) => e.type === "done");
  return (
    <>
      {events.map((e, i) =>
        e.type === "repair" ? (
          <small key={"repair-" + i}>
            格式修复 {e.repair} · {e.text}
          </small>
        ) : e.textFallback ? (
          <p className="verdict" key={"fallback-" + i}>
            结构化校验未通过，已按文本继续。请人工核对以下内容。
          </p>
        ) : e.extracted ? (
          <small key={"extract-" + i}>已提取 JSON 并通过校验</small>
        ) : null,
      )}
      {events.map((event, i) => {
        if (event.split?.phase !== "plan") return null;
        const tasks = event.split.plan.tasks;
        const revision = event.split.revision;
        return (
          <section className="split-results" key={"plan-" + i}>
            <strong>第 {event.round ?? 1} 轮 · 拆分计划</strong>
            {revision && (
              <p>
                局部返工 · 指定第 {revision.requested.join("、")}{" "}
                项，含依赖方共重做 {revision.rebuild.length} 项。
              </p>
            )}
            {tasks.map((item, index) => {
              const part = events.find(
                (e) =>
                  e.round === event.round &&
                  e.split?.phase === "part" &&
                  e.split.index === index,
              )?.split;
              return (
                <details key={index}>
                  <summary>
                    {index + 1}. {item.title}
                    <small>
                      {part?.phase === "part" && part.reusedFrom
                        ? "复用第 " + part.reusedFrom + " 轮"
                        : part
                          ? "已保存"
                          : revision?.rebuild.includes(index + 1)
                            ? "待返工"
                            : "待完成"}
                    </small>
                  </summary>
                  <p>{item.scope}</p>
                  <small>
                    {item.dependsOn === undefined
                      ? "兼容计划 · 沿用前序摘要"
                      : item.dependsOn.length
                        ? "依赖子任务 " + item.dependsOn.join("、")
                        : "独立子任务"}
                  </small>
                  {part?.phase === "part" && <pre>{part.output}</pre>}
                </details>
              );
            })}
          </section>
        );
      })}
      {done.map((e, i) => {
        const reason = e.decision;
        const outcome =
          e.branch === "pass"
            ? "通过"
            : e.branch === "fail"
              ? "未通过"
              : "退回修改";
        const row = (
          <>
            {reason ? (
              <div className={"verdict " + (e.branch ?? "retry")}>
                <b>
                  第 {e.round ?? 1} 轮 · {outcome}
                </b>
                <p>{reason.feedback}</p>
                {e.verification && (
                  <details className="verification-report">
                    <summary>
                      隔离验证 ·{" "}
                      {e.verification.checks.some((c) => c.error)
                        ? "失败"
                        : "通过"}{" "}
                      · {(e.verification.ms / 1000).toFixed(1)} 秒
                    </summary>
                    {e.verification.checks.map((c) => (
                      <div key={c.stage}>
                        {checkLabels[c.stage]} · {c.error ? "失败" : "通过"} ·{" "}
                        {(c.ms / 1000).toFixed(2)} 秒
                        {c.error && <pre>{c.error}</pre>}
                      </div>
                    ))}
                  </details>
                )}
                {e.reviewCoverage && (
                  <small>
                    验收依据 · 全文 {e.reviewCoverage.full} 项 · 节选{" "}
                    {e.reviewCoverage.excerpts} 项 · 仅摘要{" "}
                    {e.reviewCoverage.parts -
                      e.reviewCoverage.full -
                      e.reviewCoverage.excerpts}{" "}
                    项 · 正文 {e.reviewCoverage.chars} 字符
                    {e.reviewCoverage.withheld > 0 &&
                      "（不同模型配置的正文未发送）"}
                  </small>
                )}
                {!e.branch && (
                  <small>
                    退回给{" "}
                    {reason.targets?.length
                      ? reason.targets
                          .map(
                            (id) => flow.steps.find((s) => s.id === id)?.label,
                          )
                          .join("、")
                      : "全部有效上游"}
                    {!!reason.parts?.length &&
                      " · 指定子任务 " + reason.parts.join("、")}
                  </small>
                )}
              </div>
            ) : e.contract ? (
              <div className="contract-result">
                {e.approval && <p>{e.text}</p>}
                <b>{e.approval ? "审批修订版" : "共享接口契约"}</b>
                <ContractView contract={e.contract} />
              </div>
            ) : flow.steps.some(
                (s) => s.id === e.id && s.format === "files",
              ) ? (
              <FileRound text={e.text ?? ""} />
            ) : e.artifact ? (
              <>
                <p>{e.artifact.summary}</p>
                <ul>
                  {e.artifact.items.map((v, j) => (
                    <li key={j}>{v}</li>
                  ))}
                </ul>
              </>
            ) : (
              <>
                {e.reviewCoverage?.audit && (
                  <small>
                    交叉审查依据 · 全文 {e.reviewCoverage.full} 项 · 节选{" "}
                    {e.reviewCoverage.excerpts} 项 · 仅摘要{" "}
                    {e.reviewCoverage.parts -
                      e.reviewCoverage.full -
                      e.reviewCoverage.excerpts}{" "}
                    项
                  </small>
                )}
                <pre>{e.text}</pre>
              </>
            )}
            {(e.artifact || e.contract || reason) && (
              <details className="json-view">
                <summary>查看 JSON</summary>
                <pre>
                  {JSON.stringify(e.contract ?? e.artifact ?? reason, null, 2)}
                </pre>
              </details>
            )}
          </>
        );
        if (!reason && done.length > 1 && i < done.length - 1)
          return (
            <details key={i}>
              <summary>第 {e.round ?? 1} 轮原稿</summary>
              {row}
            </details>
          );
        return (
          <div key={i}>
            {!reason && e.round && <small>第 {e.round} 轮修订稿</small>}
            {e.reviewCoverage?.syntax && (
              <details className="json-view">
                <summary>
                  代码抽查 · {e.reviewCoverage.syntax.checked} 段 ·{" "}
                  {e.reviewCoverage.syntax.issues.length} 处语法提示
                  {!!e.reviewCoverage.syntax.contractDrift?.length &&
                    " · " +
                      e.reviewCoverage.syntax.contractDrift.length +
                      " 处与共享契约不同"}
                  {e.reviewCoverage.syntax.contractDifferences?.length
                    ? " · " +
                      e.reviewCoverage.syntax.contractDifferences.length +
                      " 处契约差异"
                    : ""}
                </summary>
                <p>
                  只解析完整正文中标明 JS、TS、JSX 或 TSX
                  的代码块，未运行代码或检查类型。
                </p>
                {e.reviewCoverage.syntax.issues.map((issue, j) => (
                  <p key={j}>
                    {flow.steps.find((s) => s.id === issue.nodeId)?.label} · 第{" "}
                    {issue.round} 轮 · 第 {issue.part} 项第 {issue.line} 行 ·{" "}
                    {issue.kind === "jsx_tag"
                      ? "检查 JSX / TSX 标记"
                      : issue.kind === "syntax"
                        ? "语法错误或不完整示例"
                        : "解析器未能检查"}
                  </p>
                ))}
                {e.reviewCoverage.syntax.contractDrift?.map((d, j) => (
                  <p key={"drift-" + j}>
                    {flow.steps.find((s) => s.id === d.nodeId)?.label} · 第{" "}
                    {d.round} 轮 · 第 {d.part} 项第 {d.line} 行 · {d.name} 的
                    {d.kind === "union" ? "枚举值" : "数组或对象结构"}
                    与共享契约不同，请核对接口转换。
                  </p>
                ))}
                {e.reviewCoverage.syntax.contractDifferences?.map(
                  ({ name, kind, left, right }) => (
                    <p key={name}>
                      <strong>{name}</strong>{" "}
                      {kind === "union" ? "枚举值不同" : "数组与对象结构不同"}
                      ，请核对是否共用契约或已有转换。
                      {[left, right].map((loc) => (
                        <span key={loc.nodeId}>
                          <br />
                          {flow.steps.find((s) => s.id === loc.nodeId)?.label} ·
                          第 {loc.round} 轮 · 第 {loc.part} 项第 {loc.line} 行
                        </span>
                      ))}
                    </p>
                  ),
                )}
              </details>
            )}
            {row}
          </div>
        );
      })}
    </>
  );
}
