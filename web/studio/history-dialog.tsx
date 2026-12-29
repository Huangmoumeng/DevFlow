import { X } from "lucide-react";
import {
  declined,
  rejected,
  pendingApproval,
  canResume,
  defaultModeChanged,
  type Flow,
} from "../../shared/flow";
import type { Catalog } from "../../shared/models";
import type { SelectedFile } from "../repository";
import { ApprovalPanel, Versions } from "../approval";
import { ResumeButton } from "../resume-button";
import { RunResults } from "./run-results";
import type { RunRequest } from "./run-request";
import type { useHistory } from "./use-history";

type Props = {
  pages: ReturnType<typeof useHistory>;
  flow: Flow;
  mode: string;
  catalog: Catalog;
  files: SelectedFile[];
  locked: boolean;
  run: (request: RunRequest) => void;
  perform: (action: () => Promise<void>) => Promise<void>;
};

export function HistoryDialog({
  pages,
  flow,
  mode,
  catalog,
  files,
  locked,
  run,
  perform,
}: Props) {
  const { page: history, paging } = pages;
  if (!history) return null;
  return (
    <div className="mask" onClick={pages.close}>
      <article
        key={history.cursors.length}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="line">
          <h3>运行历史 · 第 {history.cursors.length + 1} 页</h3>
          <button onClick={pages.close}>
            <X />
            关闭
          </button>
        </div>
        {!history.runs.length && <p>还没有运行记录。</p>}
        {history.runs.map((r) => (
          <details key={r.id}>
            <summary>
              {r.flow.task}
              {rejected(r.events) && <span className="pill">验收未通过</span>}
              {canResume(r) && <span className="pill">可续跑</span>}
              {pendingApproval(r) && <span className="pill">待审批</span>}
              {declined(r.events) && <span className="pill">已拒绝</span>}
              <small>
                {new Date(r.created).toLocaleString()} · {r.mode}
              </small>
            </summary>
            {r.events.at(-1)?.type === "error" && (
              <p>{r.events.at(-1)?.text}</p>
            )}
            {pendingApproval(r) && (
              <ApprovalPanel
                run={r}
                locked={locked || paging}
                submit={(decision) => run({ prior: r, decision })}
              />
            )}
            <Versions
              run={r}
              locked={locked || paging}
              fork={(seq) => run({ prior: r, forkAt: seq })}
            />
            {canResume(r) && (
              <div className="resume-context">
                <p>
                  按原工作流继续，复用{" "}
                  {
                    new Set(
                      r.events
                        .filter((e) => e.type === "done")
                        .map((e) => e.id),
                    ).size
                  }{" "}
                  / {r.flow.steps.length} 个节点的已保存结果。当前画布保持不变。
                </p>
                {r.checkpoint?.files && (
                  <p>
                    需勾选原版本文件 ·{" "}
                    {r.checkpoint.files.map((f) => f.path).join("、")}
                  </p>
                )}
                {defaultModeChanged(r, mode) ? (
                  <p>请先恢复原运行模式。</p>
                ) : (
                  <ResumeButton
                    key={r.id + "-" + r.checkpoint?.attempt}
                    run={r}
                    catalog={catalog}
                    canvas={flow}
                    locked={locked || paging}
                    submit={(override) =>
                      run({ prior: r, outputOverride: override })
                    }
                  />
                )}
              </div>
            )}
            {r.checkpoint && r.checkpoint.attempt > 1 && (
              <p>第 {r.checkpoint.attempt} 次执行 · 指标包含历次尝试</p>
            )}
            <RunResults
              flow={r.flow}
              events={r.events}
              runId={r.id}
              mode={r.defaultMode ?? r.mode}
              metrics={r.metrics}
              files={files}
              catalog={catalog}
            />
          </details>
        ))}
        {(history.cursors.length > 0 || history.next) && (
          <div className="line pagination">
            <button
              disabled={paging || !history.cursors.length}
              onClick={() => perform(pages.previous)}
            >
              上一页
            </button>
            <button
              disabled={paging || !history.next}
              onClick={() => perform(pages.next)}
            >
              下一页
            </button>
          </div>
        )}
      </article>
    </div>
  );
}
