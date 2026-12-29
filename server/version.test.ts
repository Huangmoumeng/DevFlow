import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { root } from "./config.ts";

test("package, lockfile, README badge and latest changelog release agree", () => {
  const read = (name: string) => readFileSync(join(root, name), "utf8");
  const { version } = JSON.parse(read("package.json"));
  const lock = JSON.parse(read("package-lock.json"));
  assert.equal(lock.version, version);
  assert.equal(lock.packages[""].version, version);
  const first = read("CHANGELOG.md").match(/^## \[v([\d.]+)\]\(([^)]+)\)/m);
  const url =
    "https://github.com/Huangmoumeng/DevFlow/releases/tag/v" + version;
  assert.equal(first?.[1], version);
  assert.equal(first?.[2], url);
  const badge = read("README.md").match(
    /^\[!\[版本 v([\d.]+)\]\(([^)]+)\)\]\(([^)]+)\)/m,
  );
  assert.equal(badge?.[1], version);
  assert.ok(badge?.[2].includes("/badge/release-v" + version + "-"));
  assert.equal(badge?.[3], url);
});
