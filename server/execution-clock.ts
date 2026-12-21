import { idleTimeoutMs } from "../shared/execution.ts";

// Per-attempt timers. Node progress and one bounded length retry refresh idle;
// heartbeats, reconnects and browser activity never extend a deadline.
export function executionClock(
  controller: AbortController,
  callMs: number,
  runMinutes?: number,
) {
  const idleMs = idleTimeoutMs(callMs);
  let cause: "run_timeout" | "idle_timeout" | undefined;
  const expire = (reason: NonNullable<typeof cause>) => {
    if (controller.signal.aborted) return;
    cause = reason;
    controller.abort(new DOMException(reason, "TimeoutError"));
  };
  const armIdle = () => setTimeout(() => expire("idle_timeout"), idleMs);
  let idle = armIdle();
  let stopped = false;
  const total =
    runMinutes === undefined
      ? undefined
      : setTimeout(() => expire("run_timeout"), runMinutes * 60_000);
  return {
    progress() {
      if (controller.signal.aborted || stopped) return;
      clearTimeout(idle);
      idle = armIdle();
    },
    get cause() {
      return cause;
    },
    stop() {
      stopped = true;
      clearTimeout(idle);
      clearTimeout(total);
    },
  };
}
