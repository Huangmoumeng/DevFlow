// This program runs only inside bubblewrap. stdin is data, never a shell command.
import { readFileSync, writeFileSync, mkdirSync, symlinkSync } from "node:fs";
import { spawn } from "node:child_process";
import { dirname, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium } from "/runtime/node_modules/playwright-core/index.mjs";
const { files, probe, benchmarkCase } = JSON.parse(readFileSync(0, "utf8"));
let business;
for (const [name, content] of Object.entries(files)) {
  const path = resolve("/tmp/project", name);
  if (!path.startsWith("/tmp/project/")) throw Error("invalid file");
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, { flag: "wx" });
}
for (const sub of ["frontend", "backend"])
  symlinkSync(
    "/runtime/" + sub + "/node_modules",
    "/tmp/project/" + sub + "/node_modules",
  );
const checks = [];
const kids = [];
let browser;
function start(sub, args) {
  const child = spawn(process.execPath, ["--max-old-space-size=512", ...args], {
    cwd: "/tmp/project/" + sub,
    stdio: ["ignore", "pipe", "pipe"],
    env: { PATH: "/runtime/bin:/usr/bin", HOME: "/tmp", LANG: "C.UTF-8" },
  });
  let output = "";
  function read(data) {
    if (output.length < 4096)
      output += data.toString().slice(0, 4096 - output.length);
  }
  child.stdout.on("data", read);
  child.stderr.on("data", read);
  kids.push(child);
  return {
    child,
    detail: () =>
      output
        .replace(/\x1b\[[0-9;]*m/g, "")
        .trim()
        .slice(0, 1000),
  };
}
async function command(sub, ...args) {
  const { child, detail } = start(sub, args);
  const code = await new Promise((ok) => child.once("close", ok));
  if (code !== 0) throw Error(detail() || "命令退出 " + code);
}
async function check(stage, work) {
  const start = performance.now();
  const row = { stage };
  try {
    await work();
  } catch (e) {
    row.error = String(e.message || "检查失败").slice(0, 1100);
  }
  checks.push({ ...row, ms: Math.round(performance.now() - start) });
  return !row.error;
}
async function ready(sub, args, url, allowMissing = false) {
  const { child, detail } = start(sub, args);
  for (let i = 0; i < 50; i++) {
    if (child.exitCode !== null || child.signalCode)
      throw Error(detail() || "服务提前退出");
    let res;
    try {
      res = await fetch(url, {
        signal: AbortSignal.timeout(500),
        redirect: "manual",
      });
    } catch {
      await sleep(150);
      continue;
    }
    await res.body?.cancel();
    if (res.ok || (allowMissing && res.status < 500)) return child;
    throw Error(url + " HTTP " + res.status);
  }
  throw Error("无法连接 " + url + "。" + detail());
}
async function run() {
  const [api, web] = await Promise.all(
    ["backend", "frontend"].map(async (sub) => {
      const rows = [];
      const now = performance.now();
      try {
        await command(
          sub,
          "node_modules/typescript/bin/tsc",
          "--noEmit",
          "--pretty",
          "false",
        );
      } catch (e) {
        rows.push(e.message);
      }
      return {
        stage: sub,
        ms: Math.round(performance.now() - now),
        error: rows[0],
      };
    }),
  );
  checks.push(api, web);
  if (api.error || web.error) return;
  const vite = "node_modules/vite/bin/vite.js";
  if (
    !(await check("build", () =>
      command("frontend", vite, "build", "--configLoader", "runner"),
    ))
  )
    return;
  const home = "http://127.0.0.1:4173/";
  let backend;
  async function boot() {
    backend = await ready(
      "backend",
      ["--import", "tsx", "src/index.ts"],
      "http://127.0.0.1:3001" + (probe || "/api"),
      !probe,
    );
  }
  if (!(await check("api", boot))) return;
  if (
    !(await check("page", () =>
      ready(
        "frontend",
        [
          vite,
          "preview",
          "--configLoader",
          "runner",
          "--host",
          "127.0.0.1",
          "--port",
          "4173",
          "--strictPort",
        ],
        home,
      ),
    ))
  )
    return;
  browser = await chromium.launch({
    executablePath: "/runtime/bin/chrome",
    args: ["--disable-gpu", "--disable-dev-shm-usage"],
    timeout: 15000,
  });
  const passed = await check("smoke", async () => {
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const response = await page.goto(home, { timeout: 10000 });
    if (!response?.ok()) throw Error("首页未返回成功状态");
    await page.waitForTimeout(800);
    if (errors.length) throw Error(errors[0]);
    if (
      !(await page
        .locator("#root")
        .evaluate(
          (el) =>
            !!el.innerText.trim() ||
            !!el.querySelector("canvas,img,svg,input,video"),
          undefined,
          { timeout: 3000 },
        ))
    )
      throw Error("页面根节点为空");
  });
  if (passed && benchmarkCase) {
    await browser.close();
    browser = undefined;
    business = await runAcceptance(benchmarkCase, async () => {
      if (backend.exitCode !== null || backend.signalCode)
        throw Error("offline");
      const stopped = new Promise((done) => backend.once("close", done));
      backend.kill("SIGKILL");
      await stopped;
      await boot();
    });
  }
}
try {
  await run();
  process.stdout.write(JSON.stringify({ checks, business }));
} finally {
  for (const child of kids) child.kill("SIGKILL");
  await browser?.close();
}
