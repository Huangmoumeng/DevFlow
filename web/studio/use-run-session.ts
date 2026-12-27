import { useReducer } from "react";
import {
  attemptStart,
  persistedProgress,
  rejected,
  pendingApproval,
  type Run,
  type RunEvent,
} from "../../shared/flow";
import { cancelRun, getRun, watchRun } from "../api";
import {
  prepareRun,
  type RunInputs,
  type RunRequest,
  type Observation,
} from "./run-request";
import { initialRun, isBusy, runReducer } from "./run-state";

const watchKey = "devflow.watch";
function rememberWatch(id?: string) {
  try {
    if (id) sessionStorage.setItem(watchKey, id);
    else sessionStorage.removeItem(watchKey);
  } catch {
    // Browser storage is optional. Active runs can be discovered on refresh.
  }
}

export async function findWatchedRun() {
  const active = await getRun();
  if (active) return active;
  let previous: string | null;
  try {
    previous = sessionStorage.getItem(watchKey);
  } catch {
    return null;
  }
  return previous ? getRun(previous) : null;
}

type Options = RunInputs & {
  say: (message: string) => void;
  onStart: () => void;
};

export function useRunSession({ say, onStart, ...inputs }: Options) {
  const [state, dispatch] = useReducer(runReducer, initialRun);
  async function run(request: RunRequest) {
    const observation = prepareRun(inputs, request);
    if (observation) await observe(observation);
  }
  async function reconnect(id: string) {
    dispatch({ type: "reconnect" });
    let task: Run | null;
    try {
      task = await getRun(id);
    } catch (error) {
      dispatch({ type: "failed" });
      throw error;
    }
    if (task) return attach(task);
    dispatch({ type: "failed" });
  }
  function attach(task: Run) {
    const attempt = task.checkpoint?.attempt ?? 1;
    // Seed earlier committed nodes and subtask details. GET replays this attempt.
    const reused = task.events
      .slice(0, attemptStart(task.events, attempt))
      .filter(persistedProgress);
    const sub = { runId: task.id, attempt };
    return observe({
      snapshot: task.flow,
      reused,
      resume: attempt > 1,
      subscription: sub,
      connect: (emit, hooks) => watchRun(sub, emit, hooks),
    });
  }

  async function observe({ connect, ...attempt }: Observation) {
    onStart();
    dispatch({ type: "begin", ...attempt });
    const { reused, resume } = attempt;
    let failedReview = rejected(reused);
    let paused = false,
      denied = false;
    function emit(e: RunEvent) {
      if (e.type === "pause") paused = true;
      if (e.approval?.choice === "reject") denied = true;
      if (e.branch === "fail") failedReview = true;
      dispatch({ type: "event", event: e });
      if (e.type === "finish") say("执行已完成 · 正在保存运行记录");
    }
    let observedId: string | undefined;
    let executionFailed = false;
    try {
      await connect(emit, {
        onConnection(sub, retrying) {
          observedId = sub.runId;
          dispatch({ type: "connection", subscription: sub, retrying });
          rememberWatch(sub.runId);
        },
        onTerminal(failureStage) {
          executionFailed = failureStage === "execution";
          dispatch({ type: "terminal" });
          if (!paused) rememberWatch();
        },
      });
      if (!observedId)
        throw Error("连接中断，无法确认保存状态，请查看运行历史");
      const saved = paused
        ? await getRun(observedId)
        : await getRun(observedId).catch(() => null);
      const waiting =
        paused && saved && pendingApproval(saved) ? saved : undefined;
      dispatch({
        type: "saved",
        runId: observedId,
        metrics: saved?.metrics,
        waiting,
      });
      if (paused) {
        say(
          waiting
            ? "已暂停并保存 · 可在历史中审批"
            : "该审批已更新，请查看历史",
        );
        return;
      }
      say(
        denied
          ? "审批已拒绝 · 运行已结束"
          : failedReview
            ? "验收未通过 · 已执行未通过分支并保存"
            : resume
              ? "续跑完成 · 已更新原记录"
              : "运行完成 · 结果已存入历史",
      );
    } catch (error) {
      // Only a durable execution failure can have fresh usage to display.
      const failed =
        executionFailed && observedId
          ? await getRun(observedId).catch(() => null)
          : null;
      dispatch({
        type: "failed",
        metrics:
          failed?.events.at(-1)?.type === "error" ? failed.metrics : undefined,
      });
      throw error;
    }
  }

  async function cancel() {
    const { subscription } = state;
    if (!subscription) return;
    dispatch({ type: "cancel", subscription });
    try {
      await cancelRun(subscription);
    } catch (error) {
      dispatch({ type: "cancelFailed", subscription });
      throw error;
    }
  }
  return {
    ...state,
    busy: isBusy(state),
    reconnecting: state.phase === "retrying",
    run,
    cancel,
    attach,
    reconnect,
    reset: () => dispatch({ type: "reset" }),
  };
}
