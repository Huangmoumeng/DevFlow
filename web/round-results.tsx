import { ContractView } from "./contract";
import { FileRound } from "./project-export";
import { checkLabels } from "../shared/verification";
import type { Flow, RunEvent } from "../shared/flow";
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
