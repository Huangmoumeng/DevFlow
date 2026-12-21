import { ContractView } from "./contract";
import { useState } from "react";
import { contractSchema, contractIssue } from "../shared/contract";
import { ClipboardCheck, Check, X, History } from "lucide-react";
import {
  pendingApproval,
  forkPrefix,
  type Run,
  type Approval,
} from "../shared/flow";
import "./approval.css";
import { toolNames } from "../shared/tools";

export function ApprovalPanel({
  run,
  locked,
  submit,
}: {
  run: Run;
  locked: boolean;
  submit: (input: Approval) => void;
}) {
  const [comment, setComment] = useState("");
  const [draft, setDraft] = useState<string>();
  const step = pendingApproval(run);
  if (!step) return null;
  const inputs = run.flow.links
    .filter((edge) => edge.target === step.id)
    .flatMap((edge) => {
      const event = run.events.findLast((e) => e.id === edge.source);
      if (
        event?.type !== "done" ||
        (edge.branch && event.branch !== edge.branch)
      )
        return [];
      return [
        {
          id: edge.source,
          label: run.flow.steps.find((s) => s.id === edge.source)?.label,
          event,
        },
      ];
    });
  const contract = inputs.find((i) => i.event.contract && !i.event.approval)
    ?.event.contract;
  const parsed = (() => {
    if (!contract || draft === undefined) return;
    try {
      return contractSchema.safeParse(JSON.parse(draft));
    } catch {
      return null;
    }
  })();
  const issue =
    parsed === null
      ? "请输入有效的 JSON"
      : parsed && !parsed.success
        ? contractIssue(parsed.error.issues[0])
        : undefined;
  return (
    <div className="approval-box">
      <h3>
        <ClipboardCheck size={18} />
        等待人工审批
      </h3>
      <small>
        {step.label} · 版本 {run.checkpoint!.index!.revision} · 第{" "}
        {run.checkpoint!.attempt} 次执行
      </small>
      <p>{step.prompt}</p>
      <details>
        <summary>任务和共享约束</summary>
        <pre>
          {[run.flow.task, run.flow.context, run.flow.execution?.instructions]
            .filter(Boolean)
            .join("\n")}
        </pre>
      </details>
      {inputs.map(({ id, label, event }) =>
        event.call ? (
          <div className="tool-proposal" key={id}>
            <b>{toolNames[event.call.name]}</b>
            {event.call.name === "run_javascript" && (
              <pre>{event.call.code}</pre>
            )}
            <p>
              输入为任务、共享约束和请求节点的直接上游文本。结果会写入历史并可能发送给下游模型。
            </p>
            {run.flow.links
              .filter((l) => l.target === id)
              .map((l) => {
                const parent = run.events.findLast((e) => e.id === l.source);
                return parent?.type === "done" &&
                  (!l.branch || parent.branch === l.branch) ? (
                  <details key={l.source}>
                    <summary>输入 {l.source}</summary>
                    <pre>{parent.text}</pre>
                  </details>
                ) : null;
              })}
          </div>
        ) : (
          <details key={id}>
            <summary>
              核对{label} · 第 {event.round ?? 1} 轮
            </summary>
            {event.contract ? (
              <ContractView contract={event.contract} />
            ) : (
              <pre>
                {event.artifact
                  ? [event.artifact.summary, ...event.artifact.items].join("\n")
                  : event.text}
              </pre>
            )}
          </details>
        ),
      )}
      {contract && (
        <details className="contract-editor">
          <summary>
            修订共享接口契约 · {contract.endpoints.length} 个接口
          </summary>
          <p>
            通过后所有下游均按此版本执行，包括使用其他模型的节点。变更字段或权限时请直接修改
            JSON，审批意见只作补充。
          </p>
          <textarea
            aria-label="共享契约 JSON"
            rows={12}
            disabled={locked}
            spellCheck={false}
            value={draft ?? JSON.stringify(contract, null, 2)}
            onChange={(e) => setDraft(e.target.value)}
          />
          <button
            disabled={locked || draft === undefined}
            onClick={() => setDraft(undefined)}
          >
            恢复原契约
          </button>
        </details>
      )}
      {issue && <p role="alert">{issue}</p>}
      {!!run.checkpoint?.files?.length && (
        <p>
          继续前请在配置中重新选择原文件。
          {run.checkpoint.files.map((f) => f.path).join("、")}
        </p>
      )}
      {run.flow.execution?.verifyProject && (
        <p>
          通过后将在隔离环境运行生成的项目。实际错误可能触发局部返工并消耗模型额度。
        </p>
      )}
      <label>
        审批意见
        <textarea
          value={comment}
          onChange={(e) => setComment(e.target.value)}
          rows={2}
          disabled={locked}
          placeholder="拒绝时必填，通过后意见会传给下游"
        />
      </label>
      <div className="decision-actions">
        <button
          className="primary"
          disabled={locked || !!issue}
          onClick={() =>
            submit({
              choice: "approve",
              comment: comment.trim(),
              contract: parsed?.success ? parsed.data : undefined,
            })
          }
        >
          <Check />
          通过并继续
        </button>
        <button
          disabled={locked || !comment.trim()}
          onClick={() => {
            if (confirm("拒绝后本次运行将终止，不能续跑。确定拒绝？"))
              submit({ choice: "reject", comment: comment.trim() });
          }}
        >
          <X />
          拒绝并结束
        </button>
      </div>
    </div>
  );
}
export function Versions({
  run,
  locked,
  fork,
}: {
  run: Run;
  locked: boolean;
  fork: (seq: number) => void;
}) {
  const index = run.checkpoint?.index;
  if (!index) return <p>旧记录未包含版本索引。</p>;
  return (
    <details className="versions">
      <summary>
        <History size={14} />
        检查点版本 · v{index.version} · {index.entries.length} 条记录
      </summary>
      <p>
        快照 {index.snapshotHash.slice(0, 12)} · 当前版本 {index.revision}
        {run.checkpoint?.base && (
          <>
            <br />
            源运行 {run.checkpoint.base.runId.slice(0, 8)} · #
            {run.checkpoint.base.seq}
          </>
        )}
      </p>
      <p>
        可从首次人工审批前的已提交版本另开运行。保留原记录，重新审批。
        {index.sourceHash ? "请先按原顺序选择相同的审查文件。" : ""}
      </p>
      {index.entries.map((v) => {
        const event = run.events[v.seq - v.attempt];
        const step = run.flow.steps.find((s) => s.id === v.nodeId);
        if (!event || !step) return null;
        return (
          <details key={v.seq}>
            <summary>
              #{v.seq}　{step.label} · 第 {v.round} 轮 ·{" "}
              {event.type === "skip"
                ? "跳过"
                : event.approval?.choice === "reject"
                  ? "已拒绝"
                  : event.approval
                    ? "已通过"
                    : "已提交"}
            </summary>
            <small>
              第 {v.attempt} 次执行 · 输入 {v.inputHash.slice(0, 12)} · 输出{" "}
              {v.outputHash.slice(0, 12)}
            </small>
            {event.approval && (
              <small>
                审批时间 {new Date(event.approval.at).toLocaleString()}
              </small>
            )}
            {event.text && <div className="version-text">{event.text}</div>}
            {forkPrefix(run, v.seq) && (
              <button
                disabled={locked}
                onClick={() => {
                  if (
                    confirm(
                      "复用截至 #" +
                        v.seq +
                        " 的已提交结果，按原快照另开运行？后续模型调用可能计费。",
                    )
                  )
                    fork(v.seq);
                }}
              >
                从此版本另开运行
              </button>
            )}
          </details>
        );
      })}
    </details>
  );
}
