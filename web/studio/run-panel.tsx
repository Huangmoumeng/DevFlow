import { declined, rejected } from "../../shared/flow";
import type { Catalog } from "../../shared/models";
import type { SelectedFile } from "../repository";
import { ApprovalPanel } from "../approval";
import type { RunRequest } from "./run-request";
import type { useRunSession } from "./use-run-session";
import { RunResults } from "./run-results";

type Props = {
  session: Pick<
    ReturnType<typeof useRunSession>,
    | "events"
    | "snapshot"
    | "waiting"
    | "subscription"
    | "busy"
    | "reconnecting"
    | "cancelling"
    | "resumed"
    | "savedRunId"
    | "lastMetrics"
  >;
  matchesCanvas: boolean;
  mode: string;
  catalog: Catalog;
  files: SelectedFile[];
  locked: boolean;
  run: (request: RunRequest) => void;
};

export function RunPanel({
  session,
  matchesCanvas,
  mode,
  catalog,
  files,
  locked,
  run,
}: Props) {
  const { events, waiting, snapshot, subscription, busy } = session;
  if (!events.length && !busy && !subscription)
    return <p>点击「运行工作流」查看各个节点的输出。</p>;
  return (
    <>
      {subscription && (
        <p role="status" className="connection">
          {session.cancelling
            ? "已请求取消，等待服务确认"
            : session.reconnecting
              ? "连接中断，正在补回进度…"
              : busy
                ? "运行中 · 关闭页面后任务仍会继续"
                : "连接已断开，任务可能仍在运行"}
        </p>
      )}
      {(session.resumed !== null || !matchesCanvas) && (
        <p className="resume-context">
          {session.resumed !== null
            ? "按历史快照续跑 · 复用 " + session.resumed + " 个节点"
            : "本次运行需求"}
          <br />
          {snapshot.task}
          {!matchesCanvas && (
            <>
              <br />
              当前画布与快照不同，进度仅在此处显示。
            </>
          )}
        </p>
      )}
      {rejected(events) && (
        <p className="verdict fail">存在未通过的验收，请查看分支结果。</p>
      )}
      {events.some((e) => e.textFallback) && (
        <p className="verdict">有节点已降级为文本，请核对原文及下游结论。</p>
      )}
      {waiting && (
        <ApprovalPanel
          key={waiting.id + waiting.checkpoint!.attempt}
          run={waiting}
          locked={locked}
          submit={(decision) => run({ prior: waiting, decision })}
        />
      )}
      {declined(events) && (
        <p className="verdict fail">审批已拒绝，后续任务未执行。</p>
      )}
      <RunResults
        flow={snapshot}
        events={events}
        running={busy}
        runId={session.savedRunId}
        metrics={session.lastMetrics}
        mode={mode}
        catalog={catalog}
        files={files}
      />
      {!busy && events.at(-1)?.type === "error" && (
        <p>
          {events.at(-1)?.text}
          {events.at(-1)?.code !== "truncated" &&
            "。可在「历史」中查看续跑选项。"}
        </p>
      )}
    </>
  );
}
