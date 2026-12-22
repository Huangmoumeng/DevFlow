import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { root } from "./config.ts";

test("package, lockfile and first changelog version agree", () => {
  const read = (name: string) => readFileSync(join(root, name), "utf8");
  const { version } = JSON.parse(read("package.json"));
  const lock = JSON.parse(read("package-lock.json"));
  assert.equal(lock.version, version);
  assert.equal(lock.packages[""].version, version);
  const first = read("CHANGELOG.md").match(/^## (.+)$/m)?.[1];
  assert.equal(first?.match(/^\[?v?(\d+\.\d+\.\d+)\b/)?.[1], version);
});
