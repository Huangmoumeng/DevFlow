import test from "node:test";
import assert from "node:assert/strict";
import {
  flowSchema,
  runEventSchema,
  validateGraph,
  type RunEvent,
} from "../shared/flow.ts";
import { feedbackFlow } from "../shared/templates.ts";
import { evidenceIndex } from "./evidence.ts";

const [, web, api, gate] = feedbackFlow.steps;
function part(id: string, output: string, index = 0, round = 1): RunEvent {
  return { type: "split", id, round, split: { phase: "part", index, output } };
}
const results: Record<string, RunEvent> = {
  n2: { type: "done", id: "n2" },
  n3: { type: "done", id: "n3" },
};

test("long evidence shares the budget, reallocates short parts and finds relevant middle text", () => {
  const short = "小结\n仅本人可见";
  const long =
    "开头" +
    "💡".repeat(2500) +
    " reserveSlot 非法时段返回 422 " +
    "💡".repeat(6500) +
    "结尾";
  const index = evidenceIndex([
    part("n2", short),
    part("n2", long, 1),
    part("n3", "长".repeat(3000)),
  ]);
  const { coverage, evidence } = index.select(
    { ...gate, reviewChars: 413 },
    [web, api],
    results,
    "reserveSlot 时段",
  )!;
  assert.deepEqual(
    evidence.map((e) => [e.nodeId, e.part, e.complete]),
    [
      ["n2", 1, true],
      ["n2", 2, false],
      ["n3", 1, false],
    ],
  );
  assert.deepEqual(evidence[0].passages, [short]);
  const [start, middle, end] = evidence[1].passages;
  assert.match(start, /^开头/);
  assert.match(middle, /reserveSlot/);
  assert.match(end, /结尾$/);
  assert.deepEqual(
    [coverage.full, coverage.excerpts, coverage.withheld],
    [1, 2, 0],
  );
  assert.equal(
    coverage.chars,
    evidence.flatMap((e) => e.passages).join("").length,
  );
  assert.ok(coverage.chars <= 413);
  for (const item of evidence.slice(1)) {
    const text = item.passages.join("");
    assert.ok(text.length >= 198 && text.length <= 203);
    assert.doesNotMatch(text, /[\uD800-\uDFFF]/u);
  }
});

test("summary-only mode, other profiles, skipped nodes and old rounds cannot forward split bodies", () => {
  const index = evidenceIndex([
    part("n1", "ancestor"),
    part("n2", "old"),
    part("n2", "new", 0, 2),
    part("n3", "private"),
  ]);
  const revised = { ...results, n2: { ...results.n2, round: 2 } };
  const other = { ...api, modelId: "different" };
  const selected = index.select(gate, [web, other], revised, "")!;
  assert.deepEqual(
    selected.evidence.map((e) => e.passages),
    [["new"]],
  );
  assert.deepEqual(selected.coverage, {
    parts: 2,
    full: 1,
    excerpts: 0,
    chars: 3,
    withheld: 1,
  });
  const off = index.select(
    { ...gate, reviewChars: 0 },
    [web, api],
    revised,
    "",
  )!;
  assert.deepEqual(off.evidence, []);
  assert.deepEqual(off.coverage, {
    parts: 2,
    full: 0,
    excerpts: 0,
    chars: 0,
    withheld: 0,
  });
  assert.equal(
    index.select(gate, [api], { n3: { type: "skip", id: "n3" } }, ""),
    undefined,
  );
  assert.equal(
    index.select(gate, [web], { n2: { ...results.n2, round: 3 } }, ""),
    undefined,
  );
});

test("invalid budgets and impossible coverage are rejected", () => {
  const job = structuredClone(feedbackFlow);
  for (const reviewChars of [-1, 0.2]) {
    job.steps[3].reviewChars = reviewChars;
    assert.equal(flowSchema.safeParse(job).success, false);
  }
  job.steps[3].reviewChars = 0;
  validateGraph(job);
  job.steps[1].reviewChars = 20;
  assert.throws(() => validateGraph(job), /验收正文预算/);
  const event = {
    type: "done",
    id: "n4",
    text: "ok",
    decision: { passed: true, feedback: "ok", targets: [] },
    branch: "pass",
    reviewCoverage: { parts: 1, full: 1, excerpts: 0, chars: 5, withheld: 0 },
  };
  assert.ok(runEventSchema.safeParse(event).success);
  assert.equal(
    runEventSchema.safeParse({ ...event, decision: undefined }).success,
    false,
  );
  event.reviewCoverage.excerpts = 1;
  assert.equal(runEventSchema.safeParse(event).success, false);
});
