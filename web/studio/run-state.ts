import {
  example,
  type Flow,
  type Run,
  type RunEvent,
  type Subscription,
} from "../../shared/flow";

type Phase =
  | "idle"
  | "connecting"
  | "streaming"
  | "retrying"
  | "disconnected"
  | "settling";
export type RunState = {
  phase: Phase;
  subscription: Subscription | null;
  cancelling: boolean;
  snapshot: Flow;
  events: RunEvent[];
  resumed: number | null;
  savedRunId?: string;
  lastMetrics?: Run["metrics"];
  waiting?: Run;
};

export const initialRun: RunState = {
  phase: "idle",
  subscription: null,
  cancelling: false,
  snapshot: example,
  events: [],
  resumed: null,
};

type Action =
  | { type: "reset" }
  | {
      type: "begin";
      snapshot: Flow;
      reused: RunEvent[];
      resume: boolean;
      subscription?: Subscription;
    }
  | { type: "reconnect" }
  | { type: "connection"; subscription: Subscription; retrying: boolean }
  | { type: "event"; event: RunEvent }
  | { type: "terminal" }
  | { type: "saved"; runId: string; metrics?: Run["metrics"]; waiting?: Run }
  | { type: "failed"; metrics?: Run["metrics"] }
  | { type: "cancel" | "cancelFailed"; subscription: Subscription };

export function isBusy(state: RunState) {
  return state.phase !== "idle" && state.phase !== "disconnected";
}

export function runReducer(state: RunState, action: Action): RunState {
  switch (action.type) {
    case "reset":
      // Replacing the draft must not lose the handle to a detached run.
      return state.subscription ? state : initialRun;
    case "begin":
      return {
        ...initialRun,
        phase: "connecting",
        snapshot: action.snapshot,
        subscription: action.subscription ?? null,
        events: action.reused,
        resumed: action.resume
          ? new Set(
              action.reused.filter((e) => e.type === "done").map((e) => e.id),
            ).size
          : null,
      };
    case "reconnect":
      return { ...state, phase: "connecting" };
    case "connection":
      return {
        ...state,
        subscription: action.subscription,
        phase: action.retrying ? "retrying" : "streaming",
      };
    case "event":
      // Even finish is only progress. Only a terminal frame confirms persistence.
      return { ...state, events: [...state.events, action.event] };
    case "terminal":
      return {
        ...state,
        phase: "settling",
        subscription: null,
        cancelling: false,
      };
    case "saved":
      if (state.phase !== "settling") return state;
      return {
        ...state,
        phase: "idle",
        subscription: null,
        cancelling: false,
        savedRunId: action.runId,
        lastMetrics: action.metrics,
        waiting: action.waiting,
      };
    case "failed":
      return {
        ...state,
        phase: state.subscription ? "disconnected" : "idle",
        cancelling: false,
        lastMetrics: action.metrics,
        savedRunId: undefined,
        waiting: undefined,
      };
    case "cancel":
    case "cancelFailed":
      if (
        state.subscription?.runId !== action.subscription.runId ||
        state.subscription.attempt !== action.subscription.attempt
      )
        return state;
      return { ...state, cancelling: action.type === "cancel" };
  }
}
