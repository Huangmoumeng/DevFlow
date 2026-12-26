import assert from "node:assert/strict";
import { test } from "node:test";
import { latencyWindow } from "./observability.ts";

test("P3.5 bounded nearest-rank percentiles discard the oldest sample, not the largest", () => {
  const window = latencyWindow();
  assert.deepEqual(window.snapshot(), { samples: 0, p50Ms: null, p95Ms: null });
  for (let i = 1; i <= 256; i++) window.add(i);
  assert.deepEqual(window.snapshot(), { samples: 256, p50Ms: 128, p95Ms: 244 });
  window.add(257);
  assert.deepEqual(window.snapshot(), { samples: 256, p50Ms: 129, p95Ms: 245 });
});
