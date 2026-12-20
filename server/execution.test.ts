import assert from "node:assert/strict";
import test from "node:test";
import { executionClock } from "./execution-clock.ts";
import { callTimeoutMs, idleTimeoutMs } from "../shared/execution.ts";

test("ongoing commits allow a run beyond 180 seconds, then inactivity stops it", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const controller = new AbortController();
  const clock = executionClock(controller, callTimeoutMs());
  for (let i = 0; i < 4; i++) {
    t.mock.timers.tick(110_000);
    assert.equal(controller.signal.aborted, false);
    clock.progress();
  }
  t.mock.timers.tick(179_999);
  assert.equal(controller.signal.aborted, false);
  t.mock.timers.tick(1);
  assert.equal(controller.signal.aborted, true);
  assert.equal(clock.cause, "idle_timeout");
  clock.stop();
});

test("deadline survives progress but not a stopped attempt", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const previous = new AbortController();
  const paused = executionClock(previous, 120_000, 1);
  paused.stop();
  t.mock.timers.tick(300_000);
  assert.equal(previous.signal.aborted, false);
  const controller = new AbortController();
  const clock = executionClock(controller, 120_000, 4);
  t.mock.timers.tick(150_000);
  clock.progress();
  t.mock.timers.tick(89_999);
  assert.equal(controller.signal.aborted, false);
  t.mock.timers.tick(1);
  assert.equal(controller.signal.aborted, true);
  assert.equal(clock.cause, "run_timeout");
  clock.stop();
});

test("slow model calls have room to time out first and cancellation is not relabelled", (t) => {
  assert.equal(callTimeoutMs(), 120_000);
  assert.equal(callTimeoutMs("8000"), 8000);
  const ms = callTimeoutMs("8000", { callSeconds: 300 });
  assert.equal(ms, 300_000);
  assert.equal(idleTimeoutMs(ms), 330_000);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const controller = new AbortController();
  const clock = executionClock(controller, ms);
  t.mock.timers.tick(310_000);
  assert.equal(controller.signal.aborted, false);
  controller.abort();
  t.mock.timers.tick(21_000);
  assert.equal(clock.cause, undefined);
  clock.stop();
});
