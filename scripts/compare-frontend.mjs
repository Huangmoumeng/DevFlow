// Compare the previous static build and the working tree on one demo API version.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";

const previous = process.argv[2];
assert.ok(previous, "Pass the path to the previous dist/web directory");
const rounds = [];
const baseline = resolve(import.meta.dirname, "baseline.mjs");
let environment;
for (let pair = 0; pair < 3; pair++) {
  for (const label of ["previous", "current"]) {
    const input = label === "previous" ? ["--web-dir", previous] : [];
    const { node, platform, browser, channel, viewport, startup, canvas } =
      JSON.parse(
        execFileSync(process.execPath, [baseline, "--json", ...input], {
          encoding: "utf8",
        }),
      );
    const current = { node, platform, browser, channel, viewport };
    environment ??= current;
    assert.deepEqual(current, environment);
    const other = rounds.find((r) => r.label === label);
    if (other) {
      assert.equal(startup.jsBytes, other.startup.jsBytes);
      assert.equal(startup.gzipBytes, other.startup.gzipBytes);
    }
    rounds.push({ label, startup, canvas });
    console.error(
      `Round ${pair + 1} ${label}: ${startup.medianReadyMs} ms, ${startup.gzipBytes} gzip bytes`,
    );
  }
}
console.log(JSON.stringify({ environment, rounds }, null, 2));
