import assert from "node:assert/strict";
import { test } from "node:test";
import { indexSources, parseReview } from "./repository.ts";
import { ExecutionFailure } from "./failures.ts";

const files = indexSources([
  {
    path: "src/demo.ts",
    text: "// example\r\n\r\n" + "export const value=1;\n".repeat(25),
  },
]);
const finding = { file: 1, start: 3, end: 3, note: "检查边界值" };

test("citations reject nonexistent files, reversed, blank, excessive and out-of-bounds ranges", () => {
  for (const patch of [
    { file: 2 },
    { start: 0 },
    { start: 4 },
    { start: 2, end: 2 },
    { end: 23 },
    { start: 100, end: 100 },
    { note: " " },
  ]) {
    const raw = JSON.stringify({
      findings: [finding, { ...finding, ...patch }],
    });
    assert.throws(
      () => parseReview(files, raw, "n2"),
      (e) =>
        e instanceof ExecutionFailure &&
        e.code === "invalid_citation" &&
        e.nodeId === "n2",
    );
  }
  for (const raw of ["not JSON", '{"findings":[]}'])
    assert.throws(() => parseReview(files, raw, "n2"), ExecutionFailure);
});

test("citation labels and digests come from the selected source, not model-provided metadata", () => {
  const raw = JSON.stringify({
    findings: [{ ...finding, path: "invented.ts", digest: "fake", end: 22 }],
  });
  const { text, citations } = parseReview(files, raw, "n1");
  assert.match(text, /src\/demo.ts:L3-L22/);
  assert.equal(citations[0].path, "src/demo.ts");
  assert.equal(citations[0].digest, files[0].digest);
});
