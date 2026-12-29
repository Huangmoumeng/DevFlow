// Measure the compiled, local demo with an empty database and no provider settings.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import express from "express";
import { chromium } from "playwright-core";
import { createApp } from "../dist/server/app.js";
import { listenForTest, stopHttpServer } from "./test-server.ts";
import { p95 } from "./load-metrics.ts";

const root = resolve(import.meta.dirname, "..");
const read = (path) => readFile(join(root, path), "utf8");
const fixed = "docs/p4.1-baseline.json";
const channel =
  process.env.BROWSER_CHANNEL ||
  (process.platform === "win32" ? "msedge" : "chrome");
const viewport = { width: 1360, height: 840 };
const round = (n) => Number(n.toFixed(2));
const median = (numbers) =>
  numbers.toSorted((a, b) => a - b)[Math.floor(numbers.length / 2)];

async function codeSize() {
  const result = {};
  const files = [
    "web/main.tsx",
    "server/app.ts",
    "shared/flow.ts",
    "server/engine.ts",
    "server/runtime.ts",
    "web/style.css",
  ];
  for (const path of files) {
    const text = await read(path);
    result[path] = text.trimEnd().split("\n").length;
  }
  // Measure the workbench coordinator, excluding the provider and data loader.
  const sources = await readdir(join(root, "web"), { recursive: true });
  for (const file of sources.filter((name) => name.endsWith(".tsx"))) {
    const path = "web/" + file.replaceAll("\\", "/");
    const text = await read(path);
    const studio = text.match(
      /^(?:export (?:default )?)?function StudioWorkspace\([^]*?^\}/m,
    )?.[0];
    if (!studio) continue;
    result.studioLines = studio.split("\n").length;
    result.studioStateCount = (
      studio.match(/^  const \[\w+,[^\]]+\]\s*=\s*useState\b/gm) ?? []
    ).length;
  }
  assert.ok(
    result.studioLines,
    "Update the StudioWorkspace measurement when renaming this component",
  );
  return result;
}

async function ready(page, url, count) {
  await page.goto(url);
  await page.waitForFunction(
    (n) =>
      document.querySelectorAll(".react-flow__node").length === n &&
      [...document.querySelectorAll("header button")].some(
        (b) => !b.disabled && b.textContent.trim() === "运行工作流",
      ),
    count,
  );
  return page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() =>
          requestAnimationFrame(() => resolve(performance.now())),
        ),
      ),
  );
}

async function startup(browser, url) {
  const times = [];
  let sizes;
  for (let sample = 0; sample <= 5; sample++) {
    const page = await browser.newPage({ viewport });
    const scripts = new Map();
    page.on("response", (res) => {
      if (
        res.request().resourceType() === "script" &&
        new URL(res.url()).origin === url
      )
        scripts.set(res.url(), res.body());
    });
    const ms = await ready(page, url, 4);
    const entry = await page
      .locator('script[type="module"][src]')
      .first()
      .evaluate((el) => el.src);
    assert.ok(scripts.has(entry));
    const bodies = await Promise.all([...scripts.values()]);
    const bytes = bodies.reduce((sum, b) => sum + b.length, 0);
    const gzipBytes = bodies.reduce((sum, b) => sum + gzipSync(b).length, 0);
    const current = {
      entryBytes: (await scripts.get(entry)).length,
      jsFiles: bodies.length,
      jsBytes: bytes,
      gzipBytes,
    };
    if (sample > 0) {
      if (sizes)
        assert.deepEqual(
          current,
          sizes,
          "Initial scripts changed between samples",
        );
      sizes = current;
      times.push(round(ms));
    }
    await page.close();
  }
  return { ...sizes, readyMs: times, medianReadyMs: median(times) };
}

// A fixed grid and chain keep fixture geometry and edge count comparable.
async function measureCanvas(browser, url, base, count) {
  const page = await browser.newPage({ viewport });
  const columns = Math.ceil(Math.sqrt(count * 1.5));
  const steps = Array.from({ length: count }, (_, i) => ({
    ...base.steps[0],
    id: "n" + (i + 1),
    label: "节点 " + (i + 1),
    position: { x: (i % columns) * 300, y: Math.floor(i / columns) * 165 },
  }));
  const links = steps
    .slice(1)
    .map((s, i) => ({ source: steps[i].id, target: s.id }));
  const saved = await page.request.put(url + "/api/flow", {
    data: { task: "画布回归测试", steps, links },
  });
  assert.equal(saved.status(), 200);
  await ready(page, url, count);
  await page.waitForTimeout(500);
  const mid = Math.floor(count / 2);
  const node = page.locator(
    '.react-flow__node[data-id="' + steps[mid].id + '"] strong',
  );
  const box = await node.boundingBox();
  assert.ok(box && box.width > 0);
  const x = box.x + box.width / 2,
    y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 8, y);
  await node.evaluate((el) => {
    const card = el.closest(".react-flow__node");
    let last = card.style.transform;
    window.changes = 0;
    window.intervals = [];
    function frame(time) {
      if (window.previous) window.intervals.push(time - window.previous);
      if (last !== card.style.transform) {
        window.changes++;
        last = card.style.transform;
      }
      window.previous = time;
      window.handle = requestAnimationFrame(frame);
    }
    window.handle = requestAnimationFrame(frame);
  });
  for (let i = 1; i <= 60; i++)
    await page.mouse.move(x + 8 + i, y + 25 * Math.sin((i * Math.PI) / 30));
  await page.mouse.up();
  const { intervals, changes } = await page.evaluate(() => {
    cancelAnimationFrame(window.handle);
    return { intervals: window.intervals, changes: window.changes };
  });
  assert.ok(intervals.length > 5);
  assert.ok(changes > 0, "No visible position changes sampled");
  const after = await node.boundingBox();
  assert.ok(
    after && after.x - box.x > 40,
    "Synthetic drag did not move the selected node",
  );
  await page.close();
  const durationMs = intervals.reduce((a, b) => a + b);
  return {
    nodes: count,
    edges: links.length,
    frames: intervals.length,
    changes,
    durationMs: round(durationMs),
    changesPerSec: round((1000 * changes) / durationMs),
    rafFps: round((1000 * intervals.length) / durationMs),
    p95FrameMs: p95(intervals),
  };
}

const option = process.argv.indexOf("--web-dir");
if (option >= 0)
  assert.ok(
    process.argv[option + 1] && !process.argv[option + 1].startsWith("--"),
    "--web-dir requires a built frontend directory",
  );
const web =
  option < 0 ? join(root, "dist/web") : resolve(process.argv[option + 1]);
await readFile(join(web, "index.html"));
const dir = await mkdtemp(join(tmpdir(), "devflow-baseline-"));
const { app, close } = createApp({
  DEVFLOW_DATA_DIR: dir,
  DEVFLOW_VERIFY: "0",
});
// Only serve the chosen static build. Missing assets must never fall back
// to another frontend version. Both builds use the same disposable demo API.
const site = express();
site.use(express.static(web));
const server = createServer((req, res) =>
  req.url?.startsWith("/api/") ? app(req, res) : site(req, res),
);
let browser;
try {
  const url = await listenForTest(server);
  const { flow, mode } = await (await fetch(url + "/api/flow")).json();
  assert.equal(mode, "demo");
  browser = await chromium.launch({ channel });
  const startupMetrics = await startup(browser, url);
  const canvas = [];
  for (const n of [50, 100, 200])
    canvas.push(await measureCanvas(browser, url, flow, n));
  const result = {
    webBuild: option < 0 ? "current" : "external",
    version: JSON.parse(await read("package.json")).version,
    commit:
      option >= 0
        ? null
        : execFileSync("git", ["rev-parse", "HEAD"], {
            cwd: root,
            encoding: "utf8",
          }).trim(),
    platform: process.platform + "-" + process.arch,
    node: process.version,
    channel,
    browser: browser.version(),
    viewport,
    code: option >= 0 ? {} : await codeSize(),
    startup: startupMetrics,
    canvas,
  };
  if (process.argv.includes("--json"))
    console.log(JSON.stringify(result, null, 2));
  else {
    const base = JSON.parse(await read(fixed));
    console.log(
      "Baseline",
      base.commit.slice(0, 7),
      "Current",
      result.commit?.slice(0, 7) ?? "external",
    );
    if (
      ["node", "channel", "browser", "platform"].some(
        (k) => base[k] !== result[k],
      )
    )
      console.warn(
        "Environment differs. Timing comparisons are informational.",
      );
    const rows = [];
    function compare(metric, a, b) {
      rows.push({ metric, baseline: a, current: b, delta: round(b - a) });
    }
    for (const section of ["code", "startup"])
      for (const [key, value] of Object.entries(result[section]))
        if (typeof value === "number") compare(key, base[section][key], value);
    for (const row of canvas) {
      const old = base.canvas.find((item) => item.nodes === row.nodes);
      for (const key of ["durationMs", "changesPerSec", "rafFps", "p95FrameMs"])
        compare(row.nodes + " nodes " + key, old[key], row[key]);
    }
    console.table(rows);
  }
} finally {
  await browser?.close();
  await stopHttpServer(server);
  close();
  await rm(dir, { recursive: true, force: true, maxRetries: 3 });
}
