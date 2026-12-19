import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { applyPatch } from "diff";
import { verifiedPatchSchema } from "../shared/patch.ts";
import { verifyPatch, PatchError } from "./patch.ts";

const digest = (text: string) =>
  createHash("sha256").update(text).digest("hex");
const examples = [
  {
    path: "one.ts",
    start: 1,
    end: 1,
    source: "\uFEFFconst a = 0;\r\nexport {a};\r\n",
    replacement: "const a = 2;\n// ok",
    expected: "\uFEFFconst a = 2;\r\n// ok\r\nexport {a};\r\n",
  },
  {
    path: "含 空格.js",
    start: 2,
    end: 2,
    source: "// start\nlet a = 1",
    replacement: "let a = 2",
    expected: "// start\nlet a = 2",
  },
  {
    path: "demo.tsx",
    start: 2,
    end: 3,
    source: "// start\nconst a = 1;\nconst b = a;\n// end\n",
    replacement: "const view = <div />;\n",
    expected: "// start\nconst view = <div />;\n// end\n",
  },
  {
    path: "debug.mjs",
    start: 2,
    end: 2,
    source: "// start\r\nconsole.debug('log');\r\n// end\r\n",
    replacement: "",
    expected: "// start\r\n// end\r\n",
  },
  {
    path: "sample.md",
    start: 1,
    end: 1,
    source: "old\n",
    replacement: "new",
    expected: "new\n",
  },
];
for (const { path, start, end, source, replacement, expected } of examples) {
  test(
    "unified diff passes Git apply --check without editing the snapshot · " +
      path,
    (t) => {
      const target = { path, start, end, digest: digest(source) };
      const patch = verifiedPatchSchema.parse(
        verifyPatch(
          { path, text: source },
          target,
          { ...target, replacement },
          "manual",
        ),
      );
      assert.equal(patch.syntax, path.endsWith(".md") ? "skipped" : "passed");
      assert.equal(patch.resultDigest, digest(expected));
      assert.equal(
        applyPatch(source, patch.diff, { autoConvertLineEndings: false }),
        expected,
      );
      const dir = mkdtempSync(join(tmpdir(), "devflow-diff-"));
      t.after(() => rmSync(dir, { recursive: true, force: true }));
      writeFileSync(join(dir, path), source);
      execFileSync(
        "git",
        ["-c", "core.autocrlf=false", "apply", "--check", "-"],
        { cwd: dir, input: patch.diff, windowsHide: true },
      );
      assert.equal(readFileSync(join(dir, path), "utf8"), source);
    },
  );
}

test("reject invalid or ambiguous edits, target substitution and unsafe output", () => {
  const source = { path: "test.ts", text: "const a=1;\nconst b=2;\n" };
  const target = {
    path: source.path,
    start: 1,
    end: 1,
    digest: digest(source.text),
  };
  const edit = { ...target, replacement: "const a=3;" };
  for (const change of [
    { start: 0 },
    { end: 2 },
    { path: "other.ts" },
    { digest: "0".repeat(64) },
    { path: "../outside.ts" },
    { extra: true },
    { replacement: "const a=1;" },
    { replacement: "const a=;" },
    { replacement: "\x00" },
    { replacement: "\u202e" },
    { replacement: "\ud800" },
    { replacement: "//\n".repeat(101) },
    { replacement: "const token='supersecret';" },
    { replacement: "x".repeat(12289) },
  ])
    assert.throws(
      () => verifyPatch(source, target, { ...edit, ...change }, "model"),
      PatchError,
    );
  assert.throws(
    () =>
      verifyPatch(
        { ...source, text: source.text + " " },
        target,
        edit,
        "manual",
      ),
    /快照/,
  );
  const past = { ...target, start: 3, end: 3 };
  assert.throws(
    () => verifyPatch(source, past, { ...past, replacement: "a();" }, "manual"),
    /实际行/,
  );
});
