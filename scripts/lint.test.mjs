import assert from "node:assert/strict";
import test from "node:test";
import { ESLint } from "eslint";

const eslint = new ESLint();
const cases = [
  ["shared/probe.ts", 'import fs from "node:fs";', "no-restricted-imports"],
  [
    "shared/probe.ts",
    "const value: string = window.name;",
    "no-restricted-globals",
  ],
  [
    "web/studio/probe.tsx",
    'import "../../server/store.ts";',
    "no-restricted-imports",
  ],
  [
    "server/probe.ts",
    'export * from "../web/api.ts";',
    "no-restricted-imports",
  ],
  ["server/probe.test.ts", 'import "../web/api.ts";', null],
  [
    "web/probe.tsx",
    'import type { Flow } from "../shared/flow.ts"; const view = <div />;',
    null,
  ],
  [
    "scripts/probe.mjs",
    "new Promise(async () => {});",
    "no-async-promise-executor",
  ],
];
for (const [filePath, code, rule] of cases) {
  test(`${filePath} · ${rule ?? "allowed"}`, async () => {
    const [report] = await eslint.lintText(code, { filePath });
    assert.deepEqual(
      report.messages.map((m) => m.ruleId),
      rule ? [rule] : [],
    );
  });
}
