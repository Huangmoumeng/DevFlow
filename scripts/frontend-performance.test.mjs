import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { chromium } from "playwright-core";
import { createApp } from "../dist/server/app.js";
import { listenForTest, stopHttpServer } from "./test-server.ts";

const dir = await mkdtemp(join(tmpdir(), "devflow-frontend-"));
const password = randomUUID();
const { app, close } = createApp({
  DEVFLOW_DATA_DIR: dir,
  DEVFLOW_VERIFY: "0",
  DEVFLOW_AUTH_REQUIRED: "1",
  DEVFLOW_AUTH_USER: "demo",
  DEVFLOW_AUTH_PASSWORD: password,
});
const server = createServer(app);
let browser;
try {
  const url = await listenForTest(server);
  browser = await chromium.launch({
    channel:
      process.env.BROWSER_CHANNEL ||
      (process.platform === "win32" ? "msedge" : "chrome"),
  });
  const page = await browser.newPage({
    viewport: { width: 1360, height: 840 },
  });
  page.setDefaultTimeout(12000);
  const scripts = new Set();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.name));
  page.on("request", (req) => {
    if (req.resourceType() === "script")
      scripts.add(new URL(req.url()).pathname);
  });
  const button = (name) => page.getByRole("button", { name, exact: true });
  const requirement = page.getByLabel("工作流需求", { exact: true });
  const alert = page.getByRole("alert");
  const block = (prefix) =>
    page.route("**/assets/" + prefix + "-*.js", (route) => route.abort());
  async function checkFailure() {
    await alert.getByText("页面资源加载失败").waitFor();
    assert.doesNotMatch(
      await alert.innerText(),
      /assets|\.js|https?:|import|TypeError/i,
    );
  }

  await page.goto(url);
  await page.getByLabel("用户名").fill("demo");
  await page.getByLabel("密码").fill(password);
  assert.equal(scripts.size, 1);
  assert.match([...scripts][0], /^\/assets\/index-/);
  await block("studio-shell");
  await button("登录").click();
  await checkFailure();
  assert.equal(await requirement.count(), 0);
  console.log(
    "PASS · login loads only the entry and the blocked workspace shows recovery",
  );

  await page.unroute("**/assets/studio-shell-*.js");
  scripts.clear();
  const responses = [];
  const capture = (res) => {
    if (res.request().resourceType() === "script") responses.push(res.body());
  };
  page.on("response", capture);
  await button("重新加载页面").click();
  await page.getByText("演示模式", { exact: true }).waitFor();
  await page.waitForFunction(
    () => document.querySelectorAll(".react-flow__node").length === 4,
  );
  page.off("response", capture);
  const initial = await Promise.all(responses);
  assert.equal(initial.length, 2);
  for (const file of scripts)
    assert.match(file, /^\/assets\/(index|studio-shell)-/);
  const gzipBytes = initial.reduce((n, body) => n + gzipSync(body).length, 0);
  assert.ok(gzipBytes < 228602, "workspace must improve on P4.6");
  console.log(
    "PASS · clean workspace JS",
    JSON.stringify({ scripts: initial.length, gzipBytes }),
  );

  const draft = "未保存的本地需求";
  await requirement.fill(draft);
  await block("benchmark-center");
  await button("评测中心").click();
  await checkFailure();
  await button("返回工作台").click();
  assert.equal(await requirement.inputValue(), draft);
  assert.equal(await alert.count(), 0);
  await block("model-settings");
  await button("模型设置").click();
  await checkFailure();
  await page.keyboard.press("Escape");
  await alert.waitFor({ state: "hidden" });
  assert.ok(await requirement.isEditable());
  assert.equal(await requirement.inputValue(), draft);
  console.log(
    "PASS · failed feature imports preserve the unsaved draft and release the editor lock",
  );

  const has = (prefix) =>
    [...scripts].some((file) => file.startsWith("/assets/" + prefix + "-"));
  assert.ok(!has("project-dialog"));
  await button("按需求创建全栈项目").click();
  const project = page.getByRole("dialog", { name: "创建全栈项目" });
  assert.equal(await project.getByLabel("你想做什么？").inputValue(), draft);
  assert.ok(has("project-dialog"));
  await button("关闭项目设置").click();
  await project.waitFor({ state: "hidden" });
  assert.ok(!has("history-dialog") && !has("run-results"));
  await button("历史").click();
  await page.getByText("还没有运行记录。").waitFor();
  assert.ok(has("history-dialog"));
  await button("关闭").click();
  assert.ok(!has("patch-dialog") && !has("browser"));
  console.log(
    "PASS · project and history open on demand without patch editor or ZIP",
  );

  const node = page.locator('.react-flow__node[data-id="n2"] strong');
  const box = await node.boundingBox();
  assert.ok(box);
  const x = box.x + box.width / 2,
    y = box.y + box.height / 2;
  const readPosition = async () => {
    const response = await page.request.get(url + "/api/flow");
    assert.equal(response.status(), 200);
    return (await response.json()).flow.steps.find((n) => n.id === "n2")
      .position;
  };
  const before = await readPosition();
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 70, y + 30, { steps: 12 });
  await page.mouse.up();
  assert.equal(
    await page.getByLabel("节点名称", { exact: true }).inputValue(),
    await node.innerText(),
  );
  await button("保存").click();
  await page.getByText("工作流已保存").waitFor();
  const after = await readPosition();
  assert.ok(after.x > before.x && after.y > before.y);
  await page.reload();
  await page.getByText("演示模式", { exact: true }).waitFor();
  assert.equal(await requirement.inputValue(), draft);
  await button("保存").click();
  await page.getByText("工作流已保存").waitFor();
  assert.deepEqual(await readPosition(), after);
  // A malformed draft must never be replaced by an editable default flow.
  await page.route(
    "**/api/flow",
    (route) => route.fulfill({ json: { flow: {}, mode: "demo" } }),
    { times: 1 },
  );
  await page.reload();
  await alert.getByText(/响应格式错误/).waitFor();
  assert.equal(await button("保存").count(), 0);
  await button("重新加载页面").click();
  await page.getByText("演示模式", { exact: true }).waitFor();
  assert.equal(await requirement.inputValue(), draft);
  assert.deepEqual(errors, []);
  console.log(
    "PASS · real drag, focus, save and reload preserve the changed coordinates",
  );
} finally {
  await browser?.close();
  await stopHttpServer(server);
  close();
  await rm(dir, { recursive: true, force: true, maxRetries: 3 });
}
