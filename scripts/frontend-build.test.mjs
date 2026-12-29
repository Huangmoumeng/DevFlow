import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import { access, readdir, readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const web = join(root, "dist", "web");
const assets = join(web, "assets");
const html = await readFile(join(web, "index.html"), "utf8");
const entryMatch = html.match(/<script[^>]+src="([^"]+\.js)"/);
assert.ok(entryMatch, "built index must reference one module entry");
const entryName = entryMatch[1].split("/").pop();
assert.ok(entryName);
const entryPath = join(assets, entryName);
const entry = await readFile(entryPath);
assert.ok(entry.length <= 260_000, `entry chunk is too large: ${entry.length}`);
assert.equal(
  (html.match(/<script[^>]+src="[^"]+\.js"/g) ?? []).length,
  1,
  "index must load only the entry module",
);
assert.ok(!html.includes("/web/main.tsx"), "index must reference built assets");
assert.ok(
  entry.toString().includes("页面资源加载失败"),
  "entry must include the lazy-load recovery boundary",
);

const names = await readdir(assets);
const js = names.filter((name) => name.endsWith(".js"));
assert.ok(
  js.length >= 8,
  "feature routes should produce multiple JavaScript chunks",
);
const requiredPrefixes = [
  "studio-shell-",
  "run-panel-",
  "run-results-",
  "history-dialog-",
  "benchmark-center-",
  "model-settings-",
  "node-menu-",
  "project-dialog-",
  "patch-dialog-",
];
for (const prefix of requiredPrefixes)
  assert.ok(
    js.some((name) => name.startsWith(prefix)),
    `missing lazy chunk ${prefix}`,
  );

const studioName = js.find((name) => name.startsWith("studio-shell-"));
assert.ok(studioName);
const studioBytes = (await stat(join(assets, studioName))).size;
const studioBody = await readFile(join(assets, studioName));
assert.ok(studioBytes <= 500_000, `studio chunk is too large: ${studioBytes}`);

for (const stale of [
  join(root, "dist", "index.html"),
  join(root, "dist", "assets"),
]) {
  await assert.rejects(access(stale), `stale build output remains: ${stale}`);
}

const allBytes = await Promise.all(
  js.map(async (name) => (await stat(join(assets, name))).size),
);
for (const [i, bytes] of allBytes.entries())
  assert.ok(bytes <= 500_000, `oversized chunk ${js[i]}: ${bytes}`);
const result = {
  entry: entryName,
  entryBytes: entry.length,
  entryGzipBytes: gzipSync(entry).length,
  jsChunks: js.length,
  totalJsBytes: allBytes.reduce((sum, size) => sum + size, 0),
  studio: studioName,
  studioBytes,
  studioGzipBytes: gzipSync(studioBody).length,
  lazyChunks: requiredPrefixes,
};
console.log("P4.5 frontend build passed", JSON.stringify(result));
