import { chromium } from "playwright-core";
import { unzipSync, strFromU8 } from "fflate";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import {
  listenForTest,
  startTestProcess,
  stopHttpServer,
  stopTestProcess,
} from "./test-server.ts";
import { createServer } from "node:http";
import { execFileSync } from "node:child_process";

const dir = await mkdtemp(join(tmpdir(), "devflow-smoke-"));
let server;
let browser;
try {
  const { child, url } = await startTestProcess(() =>
    spawn(
      process.execPath,
      [resolve(import.meta.dirname, "../dist/server/index.js")],
      {
        cwd: dir,
        env: {
          ...process.env,
          HOST: "127.0.0.1",
          PORT: "0",
          OPENAI_API_KEY: "",
          DEVFLOW_VERIFY: process.env.DEVFLOW_TEST_VERIFY === "1" ? "1" : "0",
          DEVFLOW_DATA_DIR: dir,
        },
        stdio: ["ignore", "pipe", "inherit"],
      },
    ),
  );
  server = child;
  browser = await chromium.launch({
    channel:
      process.env.BROWSER_CHANNEL ||
      (process.platform === "win32" ? "msedge" : "chrome"),
    headless: true,
  });
  const page = await browser.newPage({
    viewport: { width: 1360, height: 840 },
  });
  page.setDefaultTimeout(6000);
  const errors = [];
  const chunks = new Set();
  page.on("request", (req) => {
    if (req.resourceType() === "script")
      chunks.add(new URL(req.url()).pathname);
  });
  const requested = (name) =>
    [...chunks].some((path) => path.startsWith("/assets/" + name + "-"));
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(url);
  await page.getByText("演示模式").waitFor();
  await page.waitForTimeout(450);
  if (process.env.SCREENSHOT)
    await page.screenshot({ path: process.env.SCREENSHOT });
  const opener = page.getByRole("button", { name: "按需求创建全栈项目" });
  const project = page.getByRole("dialog", { name: "创建全栈项目" });
  await opener.click();
  assert.equal(
    await project
      .getByRole("button", { name: "完整全栈" })
      .getAttribute("aria-pressed"),
    "true",
  );
  await project.getByLabel("你想做什么？").fill("客服工单");
  if (process.env.PROJECT_SCREENSHOT)
    await project.screenshot({ path: process.env.PROJECT_SCREENSHOT });
  await project.getByText("生成画布并自定义").click();
  assert.equal(await page.locator(".card").count(), 15);
  assert.equal(await page.getByLabel("工作流需求").inputValue(), "客服工单");
  await page.getByRole("button", { name: "撤销", exact: true }).click();
  assert.equal(await page.locator(".card").count(), 4);
  await page.reload();
  await page.getByText("演示模式").waitFor();
  await page.waitForTimeout(450);
  // Exercise the settings dialog and inline controls without calling any provider.
  await page.getByRole("button", { name: "模型设置", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "模型设置" });
  await settings.getByLabel("显示名称").fill("审查模型");
  await settings.getByLabel("模型 ID").fill("local-review");
  await settings.getByLabel(/接口地址/).fill("http://127.0.0.1:12345/v1");
  await settings.getByLabel("API Key").fill("only-for-smoke");
  await settings.getByLabel("模型最大输出 Token").fill("5200");
  await settings.getByText("费用估算 · 可选").click();
  await settings.getByLabel("输入单价").fill("2");
  await settings.getByLabel("输出单价").fill("5");
  await settings.getByRole("button", { name: "保存模型" }).click();
  await settings.getByText("已添加，可在节点下方选择").waitFor();
  assert.equal(await settings.getByLabel("API Key").inputValue(), "");
  assert.equal(
    await settings.getByLabel("模型最大输出 Token").inputValue(),
    "5200",
  );
  if (process.env.MODEL_SCREENSHOT)
    await page.screenshot({ path: process.env.MODEL_SCREENSHOT });
  await settings.getByLabel("关闭模型设置").click();
  const reviewCard = page.locator(".card").filter({ hasText: "交叉审查" });
  const beforeDrag = await reviewCard.locator("strong").boundingBox();
  assert.ok(beforeDrag);
  await page.mouse.move(beforeDrag.x + 8, beforeDrag.y + 8);
  await page.mouse.down();
  await page.mouse.move(beforeDrag.x + 55, beforeDrag.y + 8, { steps: 10 });
  await page.mouse.up();
  assert.equal(await page.getByLabel("节点名称").inputValue(), "交叉审查");
  assert.ok(
    (await reviewCard.locator("strong").boundingBox()).x > beforeDrag.x + 20,
  );
  const inline = page.getByLabel("交叉审查的模型");
  await inline.selectOption({ label: "审查模型" });
  const profileId = await inline.inputValue();
  assert.ok(profileId);
  assert.equal(await page.getByLabel("节点模型").inputValue(), profileId);
  const nodeLimit = page.getByLabel("节点最大输出 Token");
  assert.equal(await nodeLimit.getAttribute("placeholder"), "5200");
  await nodeLimit.fill("6100");
  await page.getByText("混合模式").waitFor();
  await page.getByLabel("节点模型").selectOption("");
  assert.equal(await inline.inputValue(), "");
  await page.getByLabel("节点模型").selectOption(profileId);
  assert.equal(await inline.inputValue(), profileId);
  await page.getByText("保存", { exact: true }).click();
  await page.getByText("工作流已保存").waitFor();
  await page.reload();
  await page.getByText("混合模式").waitFor();
  assert.equal(await inline.inputValue(), profileId);
  assert.equal(await page.getByLabel("需求分析的模型").inputValue(), "");
  await reviewCard.locator("strong").click();
  assert.equal(await nodeLimit.inputValue(), "6100");
  await nodeLimit.fill("");
  await page
    .locator(".card strong")
    .filter({ hasText: "需求分析" })
    .first()
    .click();
  await page.getByText("应用到全部角色节点").click();
  assert.equal(await inline.inputValue(), "");
  await page.getByText("保存", { exact: true }).click();
  await page.getByText("工作流已保存").waitFor();
  await page.getByLabel("模型设置", { exact: true }).click();
  page.once("dialog", (d) => d.accept());
  await settings.getByRole("button", { name: "删除模型" }).click();
  await settings.getByText("已删除模型").waitFor();
  await settings.getByLabel("关闭模型设置").click();
  await inline.selectOption("add");
  await settings.getByLabel("显示名称").fill("临时配置");
  await settings.getByLabel("模型 ID").fill("local-second");
  await settings.getByLabel(/接口地址/).fill("http://localhost:12345/v1");
  await settings.getByLabel("API Key").fill("only-for-smoke");
  await settings
    .getByRole("button", { name: "保存并用于「交叉审查」" })
    .click();
  await settings.waitFor({ state: "hidden" });
  assert.equal(await inline.locator("option:checked").innerText(), "临时配置");
  await page.reload();
  await page.getByText("演示模式").waitFor();
  await page.waitForTimeout(450);
  async function connect(source, target) {
    const handle = (id, type) =>
      page.locator(`.react-flow__handle.${type}[data-nodeid="${id}"]`);
    const start = await handle(source, "source").boundingBox();
    const end = await handle(target, "target").boundingBox();
    assert.ok(start && end);
    await page.mouse.move(
      start.x + start.width / 2,
      start.y + start.height / 2,
    );
    await page.mouse.down();
    await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, {
      steps: 16,
    });
    await page.mouse.up();
  }
  await connect("n4", "n1");
  await page.getByText("连线会形成循环，已取消").waitFor();
  await connect("n2", "n2");
  await page.getByText("不能将节点连接到自身").waitFor();
  assert.equal(await page.locator(".react-flow__edge").count(), 4);
  await connect("n2", "n3");
  await page.locator(".react-flow__edge").nth(4).waitFor({ state: "attached" });
  await page.reload();
  await page.getByText("演示模式").waitFor();
  await page.getByText("添加节点").click();
  const shelf = page.locator(".library-panel");
  assert.equal(await shelf.locator(".library-node").count(), 12);
  if (process.env.NODE_SCREENSHOT)
    await page.screenshot({ path: process.env.NODE_SCREENSHOT });
  await shelf.getByRole("button", { name: "添加自定义任务" }).click();
  assert.equal(await page.locator(".card").count(), 5);
  await page.getByLabel("删除节点").click();
  assert.equal(await page.locator(".card").count(), 4);
  await page.getByText("添加节点").click();
  await shelf.getByRole("button", { name: "添加后端开发" }).click();
  assert.equal(await page.getByLabel("节点名称").inputValue(), "后端开发");
  assert.match(await page.getByLabel("角色提示词").inputValue(), /数据库约束/);
  await page.getByLabel("删除节点").click();
  await page.getByText("添加节点").click();
  await shelf
    .getByRole("button", { name: "添加测试设计" })
    .dragTo(page.locator(".react-flow__pane"), {
      targetPosition: { x: 810, y: 275 },
    });
  await page.getByLabel("测试设计的模型").waitFor();
  assert.equal(await page.getByLabel("节点名称").inputValue(), "测试设计");
  await page.getByLabel("删除节点").click();
  await page.getByLabel("关闭提示", { exact: true }).click();
  const openTemplates = () =>
    page.getByRole("button", { name: "流程模板", exact: true }).click();
  await openTemplates();
  if (process.env.TEMPLATE_SCREENSHOT)
    await page.screenshot({ path: process.env.TEMPLATE_SCREENSHOT });
  await shelf.getByLabel("插入后端接口设计").click();
  assert.equal(await page.locator(".card").count(), 10);
  await page.locator(".react-flow__edge").nth(6).waitFor({ state: "attached" });
  await openTemplates();
  page.once("dialog", (d) => d.dismiss());
  await shelf.getByLabel("使用需求与验收").click();
  assert.equal(await page.locator(".card").count(), 10);
  page.once("dialog", (d) => d.accept());
  await shelf.getByLabel("使用需求与验收").click();
  assert.equal(await page.locator(".card").count(), 4);
  await page.getByText("保存", { exact: true }).click();
  await page.getByText("工作流已保存").waitFor();
  await page.reload();
  await page.getByLabel("文档编写的模型").waitFor();
  await openTemplates();
  page.once("dialog", (d) => d.accept());
  await shelf.getByLabel("使用全栈功能开发").click();
  assert.equal(await page.locator(".card").count(), 6);
  assert.equal(await page.getByLabel("人工审批的模型").count(), 0);
  await page.waitForTimeout(350);
  const rightClick = async (label) =>
    page
      .locator(".card strong")
      .filter({ hasText: label })
      .first()
      .click({ button: "right" });
  await rightClick("前端开发");
  const menu = page.getByRole("dialog", { name: "节点操作" });
  await menu.waitFor();
  if (process.env.MENU_SCREENSHOT)
    await page.screenshot({ path: process.env.MENU_SCREENSHOT });
  assert.equal(await menu.getByLabel("替换为本地静态检查").isDisabled(), true);
  await menu.getByLabel("替换为前端页面开发").click();
  assert.equal(await page.locator(".card").count(), 10);
  await page.getByText("撤销", { exact: true }).click();
  assert.equal(await page.locator(".card").count(), 6);
  await rightClick("前端开发");
  await menu.getByLabel("替换为前端页面开发").click();
  assert.equal(await page.locator(".card").count(), 10);
  await page.locator(".card.gate").waitFor();
  await page.waitForTimeout(350);
  await page.getByText("保存", { exact: true }).click();
  await page.getByText("工作流已保存").waitFor();
  await page.reload();
  await page.getByLabel("页面验收的模型").waitFor();
  await page.waitForTimeout(350);
  if (process.env.REPLACED_SCREENSHOT)
    await page.screenshot({ path: process.env.REPLACED_SCREENSHOT });
  await rightClick("后端开发");
  await menu.getByText("删除节点").click();
  assert.equal(await page.locator(".card").count(), 9);
  await page.getByText("撤销", { exact: true }).click();
  assert.equal(await page.locator(".card").count(), 10);
  await rightClick("后端开发");
  await menu.getByLabel("替换为后端接口设计").click();
  assert.equal(await page.locator(".card").count(), 15);
  await page.getByText("保存", { exact: true }).click();
  await page.getByText("工作流已保存").waitFor();
  await page.reload();
  await page.getByLabel("接口验收的模型").waitFor();
  await page.locator(".react-flow__minimap").waitFor();
  await page.waitForTimeout(350);
  const cardPositions = () =>
    page
      .locator(".react-flow__node")
      .evaluateAll((nodes) => nodes.map((n) => n.style.transform));
  const arranged = await cardPositions();
  assert.equal(new Set(arranged).size, 15);
  assert.equal(await page.locator(".card.gate").count(), 2);
  if (process.env.LAYOUT_SCREENSHOT)
    await page.screenshot({ path: process.env.LAYOUT_SCREENSHOT });
  const backend = page.locator(".card strong").filter({ hasText: "后端开发" });
  const boxBefore = await backend.boundingBox();
  assert.ok(boxBefore);
  await page.mouse.move(boxBefore.x + 8, boxBefore.y + 4);
  await page.mouse.down();
  await page.mouse.move(boxBefore.x + 68, boxBefore.y + 14, { steps: 10 });
  await page.mouse.up();
  const moved = await cardPositions();
  assert.notDeepEqual(moved, arranged);
  const arrange = page.getByRole("button", { name: "自动布局", exact: true });
  await arrange.click();
  assert.deepEqual(await cardPositions(), arranged);
  await page.getByText("撤销", { exact: true }).click();
  assert.deepEqual(await cardPositions(), moved);
  await arrange.click();
  await page.waitForTimeout(350);
  await backend.dblclick();
  await page.waitForTimeout(350);
  assert.ok((await backend.boundingBox()).width > boxBefore.width);
  await page.getByText("添加节点", { exact: true }).click();
  await shelf.getByRole("button", { name: "添加自定义任务" }).click();
  assert.equal(await page.locator(".card").count(), 16);
  await openTemplates();
  await shelf.getByLabel("插入前端页面开发").click();
  assert.equal(await page.locator(".card").count(), 21);
  page.once("dialog", (d) => d.accept());
  await page.getByLabel("恢复示例").click();
  assert.equal(await page.locator(".card").count(), 4);
  await page.getByLabel("工作流需求", { exact: true }).fill("验证审批工作流");
  await page.getByText("保存", { exact: true }).click();
  await page.getByText("工作流已保存").waitFor();
  await page.reload();
  await page.getByText("演示模式").waitFor();
  assert.equal(
    await page.getByLabel("工作流需求", { exact: true }).inputValue(),
    "验证审批工作流",
  );
  await page.getByText("运行工作流", { exact: true }).click();
  await page.getByText("运行完成", { exact: false }).waitFor();
  assert.equal(await page.locator(".card.done").count(), 4);

  // P4.3: a draft edit must stay on the canvas, never in either result view.
  const nodeTitles = (container) =>
    page
      .locator(container + " [data-result-node] > summary")
      .evaluateAll((items) =>
        items.map(
          (item) =>
            item.firstChild.textContent.trim() +
            " · " +
            item.querySelector("small").textContent.trim(),
        ),
      );
  const savedTitles = await nodeTitles("aside");
  assert.equal(savedTitles.length, 4);
  assert.deepEqual(
    (
      await page
        .locator(".card")
        .evaluateAll((cards) =>
          cards.map((card) => card.getAttribute("aria-label")),
        )
    ).sort(),
    [...savedTitles].sort(),
  );
  const savedResults = await page.locator("aside pre").allTextContents();
  const savedUsage = await page.locator("aside .usage-total").textContent();
  const configTab = page.getByText("配置", { exact: true });
  const resultsTab = page.getByText("运行结果", { exact: true });
  const nodeName = page.getByLabel("节点名称", { exact: true });
  await configTab.click();
  const originalName = await nodeName.inputValue();
  await nodeName.fill("仅修改当前草稿");
  await page.locator('.card[aria-label="仅修改当前草稿"]').waitFor();
  await resultsTab.click();
  await page.getByText(/当前画布与快照不同/).waitFor();
  assert.equal(await page.locator(".card.done").count(), 0);
  assert.deepEqual(await nodeTitles("aside"), savedTitles);
  assert.deepEqual(
    await page.locator("aside pre").allTextContents(),
    savedResults,
  );
  await page.getByText("历史", { exact: true }).click();
  await page.locator("article summary").first().click();
  assert.equal(await page.locator("article pre").count(), 4);
  assert.deepEqual(await nodeTitles("article"), savedTitles);
  assert.deepEqual(
    await page.locator("article pre").allTextContents(),
    savedResults,
  );
  assert.equal(
    await page.locator("article .usage-total").textContent(),
    savedUsage,
  );
  await page.getByText("关闭", { exact: true }).click();
  await configTab.click();
  assert.equal(await nodeName.inputValue(), "仅修改当前草稿");
  await nodeName.fill(originalName);
  await resultsTab.click();
  assert.equal(await page.locator(".card.done").count(), 4);
  assert.equal(await page.getByText(/当前画布与快照不同/).count(), 0);
  console.log(
    "PASS · P4.3 canvas, configuration, result snapshot and history agree",
  );

  // Fail only the second run's history insert in the disposable database.
  const db = new DatabaseSync(join(dir, "devflow.sqlite"));
  try {
    db.exec(`CREATE TRIGGER reject_run BEFORE INSERT ON docs WHEN NEW.id != 'draft'
      BEGIN SELECT RAISE(ABORT, 'simulated write failure'); END;`);
  } finally {
    db.close();
  }
  await page.getByText("运行工作流", { exact: true }).click();
  await page.getByText("运行记录保存失败", { exact: false }).waitFor();
  assert.equal(
    await page.getByText("结果已存入历史", { exact: false }).count(),
    0,
  );
  assert.equal(await page.locator("aside pre").count(), 4);
  await page.getByText("历史", { exact: true }).click();
  await page.getByText("运行历史 · 第 1 页").waitFor();
  assert.equal(await page.locator("article > details").count(), 1);
  await page.getByText("关闭", { exact: true }).click();

  // Seed the disposable history with ten more runs, then follow both cursors.
  const historyDb = new DatabaseSync(join(dir, "devflow.sqlite"));
  try {
    historyDb.exec("DROP TRIGGER reject_run");
    const row = historyDb
      .prepare("SELECT body FROM docs WHERE id!='draft'")
      .get();
    const record = JSON.parse(row.body);
    const insert = historyDb.prepare("INSERT INTO docs VALUES (?,?)");
    for (let i = 0; i < 10; i++) {
      record.data.id = crypto.randomUUID();
      record.data.flow.task = "翻页测试 " + i;
      insert.run(record.data.id, JSON.stringify(record));
    }
  } finally {
    historyDb.close();
  }
  await page.getByText("历史", { exact: true }).click();
  await page.getByText("下一页").click();
  await page.getByText("运行历史 · 第 2 页").waitFor();
  assert.equal(await page.locator("article > details").count(), 1);
  assert.ok(await page.getByText("下一页").isDisabled());
  await page.getByText("上一页").click();
  await page.getByText("运行历史 · 第 1 页").waitFor();
  assert.equal(await page.locator("article > details").count(), 10);

  // A late page must not replace history opened again after closing the dialog.
  const delayedPage = Promise.withResolvers();
  const isOlderPage = /\/api\/runs\?before=/;
  await page.route(
    isOlderPage,
    async (route) => {
      await delayedPage.promise;
      await route.continue();
    },
    { times: 1 },
  );
  const olderPage = page.waitForRequest(isOlderPage);
  await page.getByText("下一页").click();
  await olderPage;
  await page.getByText("关闭", { exact: true }).click();
  await page.getByText("历史", { exact: true }).click();
  await page.getByText("运行历史 · 第 1 页").waitFor();
  const olderResponse = page.waitForResponse(isOlderPage);
  delayedPage.resolve();
  await (await olderResponse).finished();
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
  assert.equal(await page.locator("article > details").count(), 10);
  assert.ok(await page.getByText("上一页").isDisabled());
  await page.getByText("关闭", { exact: true }).click();

  const simulated = crypto.randomUUID();
  await page.route("**/api/runs", (route) =>
    route.fulfill({
      contentType: "text/event-stream",
      headers: {
        "X-Run-Id": simulated,
        "X-Run-Attempt": "1",
        "X-After-Seq": "0",
      },
      body: [
        { type: "start", id: "n1" },
        { type: "error", nodeId: "n1", text: "模拟中断" },
        {
          type: "failed",
          runId: simulated,
          stage: "execution",
          text: "模拟中断",
        },
      ]
        .map(
          (event, i) =>
            "id: " +
            (i + 1) +
            "\ndata: " +
            JSON.stringify({
              ...event,
              runId: simulated,
              attempt: 1,
              seq: i + 1,
            }) +
            "\n\n",
        )
        .join(""),
    }),
  );
  await page.getByText("运行工作流", { exact: true }).click();
  await page.getByText("模拟中断", { exact: true }).waitFor();
  await page
    .locator(".card.interrupted")
    .getByText(/已中断/)
    .waitFor();
  await page.locator("aside").getByText("已中断").waitFor();
  assert.equal(await page.locator(".card.skipped").count(), 3);
  assert.equal(await page.locator("aside").getByText("未执行").count(), 3);
  await page.unroute("**/api/runs");
  // Truncate a real run's response after one event, including half a second frame.
  let submissions = 0;
  await page.route("**/api/runs", async (route) => {
    submissions++;
    const response = await route.fetch();
    const text = await response.text();
    const end = text.indexOf("\n\n") + 2;
    await route.fulfill({ response, body: text.slice(0, end + 10) });
  });
  // Hold replay until the disconnected UI has been checked. No timing assumptions.
  const replayPattern = "**/api/runs/*/events?attempt=1&afterSeq=1";
  const unblock = Promise.withResolvers();
  await page.route(replayPattern, async (route) => {
    await unblock.promise;
    await route.continue();
  });
  const catchUp = page.waitForRequest(
    (req) =>
      req.method() === "GET" &&
      req.url().includes("/events?attempt=1&afterSeq=1"),
  );
  await page.getByText("运行工作流", { exact: true }).click();
  await catchUp;
  try {
    await page
      .getByRole("status")
      .filter({ hasText: "连接中断，正在补回进度" })
      .waitFor();
    assert.equal(
      await page.getByText("运行工作流", { exact: true }).count(),
      0,
    );
    assert.ok(
      await page
        .getByRole("button", { name: "保存", exact: true })
        .isDisabled(),
    );
    assert.ok(await page.getByRole("button", { name: "取消运行" }).isEnabled());
  } finally {
    unblock.resolve();
  }
  await page.getByText("运行完成 · 结果已存入历史").waitFor();
  await page.unroute(replayPattern);
  assert.ok(
    await page.getByRole("button", { name: "保存", exact: true }).isEnabled(),
  );
  assert.equal(await page.getByRole("button", { name: "取消运行" }).count(), 0);
  assert.equal(await page.locator("aside pre").count(), 4);
  assert.equal(submissions, 1);
  await page.unroute("**/api/runs");
  // Reload and reattach to the existing attempt. Only explicit cancellation stops it.
  const reattach = page.waitForRequest((req) =>
    req.url().includes("/events?attempt=1&afterSeq=0"),
  );
  await page.getByText("运行工作流", { exact: true }).click();
  await page.getByRole("button", { name: "取消运行" }).waitFor();
  await page.reload();
  await reattach;
  await page.getByText("运行完成 · 结果已存入历史").waitFor();
  assert.equal(await page.locator("aside pre").count(), 4);
  await page.getByText("运行工作流", { exact: true }).click();
  // Require progress from this attempt, not a done card left by the previous run.
  await page
    .locator(".react-flow:has(.card.start) .card.done")
    .first()
    .waitFor();
  const cancelling = page.waitForResponse(
    (res) => res.request().method() === "POST" && res.url().endsWith("/cancel"),
  );
  await page.getByRole("button", { name: "取消运行" }).click();
  const cancellation = await cancelling;
  assert.equal(cancellation.status(), 202);
  await page.getByText("运行已取消", { exact: true }).waitFor();
  const runUrl = cancellation.url().slice(0, -"/cancel".length);
  async function readCancelledRun() {
    const response = await page.request.get(runUrl);
    assert.equal(response.status(), 200);
    return (await response.json()).run;
  }
  // Parallel siblings may commit before the server processes the click.
  const cancelledRun = await readCancelledRun();
  assert.equal(cancelledRun.events.at(-1).code, "cancelled");
  const completed = new Set(
    cancelledRun.events.filter((e) => e.type === "done").map((e) => e.id),
  );
  assert.equal(cancelledRun.flow.steps.length, 4);
  assert.ok(completed.has("n1") && completed.size < 4);
  const remaining = cancelledRun.flow.steps
    .map((step) => step.id)
    .filter((id) => !completed.has(id));
  await page.getByText("配置", { exact: true }).click();
  await page.getByLabel("工作流需求", { exact: true }).fill("保留未保存的修改");
  await page.getByText("历史", { exact: true }).click();
  await page.locator("article > details > summary").first().click();
  await page.getByText(`复用 ${completed.size} / 4 个节点`).waitFor();
  await page.getByRole("button", { name: "从检查点继续" }).click();
  await page.getByText("续跑完成 · 已更新原记录").waitFor();
  const resumedRun = await readCancelledRun();
  assert.equal(resumedRun.checkpoint.attempt, 2);
  assert.deepEqual(
    resumedRun.events
      .slice(cancelledRun.events.length)
      .filter((event) => event.type === "start")
      .map((event) => event.id)
      .sort(),
    remaining.sort(),
  );
  console.log(
    `PASS · cancelled run reused ${completed.size} of 4 nodes and started only the remaining nodes`,
  );
  assert.equal(await page.locator("aside pre").count(), 4);
  assert.equal(await page.locator(".card.done").count(), 0);
  await page.getByText("配置", { exact: true }).click();
  assert.equal(
    await page.getByLabel("工作流需求", { exact: true }).inputValue(),
    "保留未保存的修改",
  );
  const repo = join(dir, "sample");
  await mkdir(join(repo, "src"), { recursive: true });
  const file = join(repo, "src", "example.ts");
  const original =
    "export function demo() {\n  // TODO: test boundary\n  return 1;\n}\n";
  await writeFile(file, original);
  await writeFile(join(repo, ".env"), "private fixture");
  await writeFile(join(repo, "ignored.ts"), "const ignored = 123;");
  const picker = page.locator("input[webkitdirectory]");
  await picker.setInputFiles(repo);
  assert.equal(await page.locator(".file-list input").count(), 2);
  await page.getByLabel("筛选源文件").fill("example");
  await page.getByRole("checkbox", { name: "src/example.ts" }).click();
  await page.getByText("预览 · src/example.ts").waitFor();
  assert.ok(
    await page.getByRole("checkbox", { name: "src/example.ts" }).isChecked(),
  );
  const sent = page.waitForRequest(
    (req) => req.url().endsWith("/api/runs") && req.method() === "POST",
  );
  await page.getByText("运行审查 (1)").click();
  const body = (await sent).postDataJSON();
  assert.deepEqual(body.review, {
    allowModel: false,
    files: [{ path: "src/example.ts", text: original }],
  });
  await page.getByText("运行完成 · 结果已存入历史").waitFor();
  const cite = page.locator("aside .citation").first();
  await cite.locator("summary").click();
  assert.match(
    await cite.locator(".cited").innerText(),
    /2  .*TODO: test boundary/,
  );
  // Validate, invalidate the first approval, then download exactly the second diff.
  assert.ok(!requested("patch-dialog"));
  await page.locator("aside .patch-action").first().click();
  const dialog = page.getByRole("dialog", { name: "补丁提案" });
  const editor = dialog.getByLabel("替换文本");
  assert.match(await editor.inputValue(), /TODO: test boundary/);
  assert.ok(requested("patch-dialog"));
  const verify = dialog.getByRole("button", { name: "验证修改" });
  await editor.fill("  const = ;");
  await verify.click();
  await dialog.getByText(/未通过语法检查/).waitFor();
  assert.equal(await dialog.locator(".patch-diff").count(), 0);
  await editor.fill("  const value = 2;");
  await verify.click();
  const approve = dialog.getByRole("checkbox");
  const save = dialog.getByRole("button", { name: "导出 .patch" });
  await dialog.getByText(/JS\/TS 语法通过/).waitFor();
  assert.ok(await save.isDisabled());
  await approve.check();
  assert.ok(await save.isEnabled());
  await editor.fill("  // Keep the default for an empty input.");
  assert.equal(await save.count(), 0);
  await verify.click();
  await dialog.getByText(/差异回放一致/).waitFor();
  assert.ok(await save.isDisabled());
  assert.equal(await approve.isChecked(), false);
  await approve.check();
  const downloaded = page.waitForEvent("download");
  await save.click();
  const download = await downloaded;
  assert.equal(download.suggestedFilename(), "example.ts.patch");
  const patch = await readFile(await download.path(), "utf8");
  assert.match(patch, /-  \/\/ TODO: test boundary\n\+  \/\/ Keep the default/);
  assert.doesNotMatch(patch, /const value = 2/);
  execFileSync("git", ["-c", "core.autocrlf=false", "apply", "--check", "-"], {
    cwd: repo,
    input: patch,
    windowsHide: true,
  });
  await dialog.getByLabel("关闭补丁").click();
  await page.getByText("历史", { exact: true }).click();
  await page.locator("article > details > summary").first().click();
  await page.locator("article .patch-action").first().click();
  await dialog.getByRole("button", { name: "生成演示建议" }).click();
  await dialog.getByText(/演示规则仅建议/).waitFor();
  await page.keyboard.press("Escape");
  await page.getByText("关闭", { exact: true }).click();
  assert.equal(await readFile(file, "utf8"), original);
  await page.getByText("配置", { exact: true }).click();
  await writeFile(file, original + "// changed\n");
  await picker.setInputFiles(repo);
  await page.getByRole("checkbox", { name: "src/example.ts" }).click();
  await page.getByText("预览 · src/example.ts").waitFor();
  assert.ok(
    await page.getByRole("checkbox", { name: "src/example.ts" }).isChecked(),
  );
  await page.getByText("历史", { exact: true }).click();
  await page.locator("article > details > summary").first().click();
  const prior = page.locator("article .citation").first();
  await prior.locator("summary").click();
  await prior.getByText(/文件已变更/).waitFor();
  assert.equal(await prior.locator("pre").count(), 0);
  assert.ok(await page.locator("article .patch-action").first().isDisabled());
  await page.getByText("关闭", { exact: true }).click();
  // Exercise the documented offline example including a deletion suggestion.
  const exampleDir = resolve(import.meta.dirname, "../examples/patch");
  await picker.setInputFiles(exampleDir);
  await page.getByRole("checkbox", { name: "cart.ts" }).click();
  await page.getByText("预览 · cart.ts").waitFor();
  await page
    .getByLabel("工作流需求", { exact: true })
    .fill("检查购物车小计计算，去掉调试日志。");
  await page.getByText("运行审查 (1)").click();
  await page.getByText("运行完成 · 结果已存入历史").waitFor();
  await page.locator("aside .patch-action").first().click();
  await dialog.getByRole("button", { name: "生成演示建议" }).click();
  await dialog.getByText(/差异回放一致/).waitFor();
  assert.equal(await editor.inputValue(), "");
  assert.match(
    await dialog.locator(".patch-diff .remove").innerText(),
    /console.debug/,
  );
  if (process.env.PATCH_SCREENSHOT)
    await page.screenshot({ path: process.env.PATCH_SCREENSHOT });
  await dialog.getByLabel("关闭补丁").click();
  // Attach the deterministic source node and inspect its own evidence in demo mode.
  await page.getByText("配置", { exact: true }).click();
  await page.getByRole("button", { name: "静态检查", exact: true }).click();
  await page.getByText("静态检查已连接到「交叉审查」").waitFor();
  assert.equal(await page.getByLabel("静态检查的模型").count(), 0);
  await writeFile(file, "// check line numbers\nconst failed = n === NaN;\n");
  await picker.setInputFiles(repo);
  await page.getByRole("checkbox", { name: "src/example.ts" }).click();
  await page.getByText("预览 · src/example.ts").waitFor();
  const checking = page.waitForRequest(
    (req) => req.url().endsWith("/api/runs") && req.method() === "POST",
  );
  await page.getByText("运行审查 (1)").click();
  const checkedFlow = (await checking).postDataJSON();
  const check = checkedFlow.steps.find((s) => s.role === "static");
  assert.ok(
    checkedFlow.links.some((e) => e.source === check.id && e.target === "n4"),
  );
  await page.getByText("运行完成 · 结果已存入历史").waitFor();
  await page
    .locator("aside pre")
    .filter({ hasText: "[nan-comparison]" })
    .waitFor();
  await page.locator("aside .citation").last().locator("summary").click();
  await page
    .locator("aside .citation")
    .last()
    .getByText(/n === NaN/)
    .waitFor();
  // Start with an empty source selection. Test both outlets and persistence.
  await page.reload();
  await page.getByText("演示模式").waitFor();
  await openTemplates();
  page.once("dialog", (d) => d.accept());
  await shelf.getByLabel("使用全栈联调与反馈").click();
  await page.locator(".card.gate strong").click();
  await page.getByLabel("验收正文预算（字符）").fill("22000");
  await page.locator(".execution-panel summary").click();
  await page.getByLabel("工作流统一要求").fill("本轮只做评论");
  await page.getByText("追加「精简交付」要求").click();
  await page.getByLabel("单次模型调用（秒）").fill("240");
  await page.getByLabel("总时限（分钟）").fill("20");
  await page.locator(".execution-panel summary").click();
  await page.locator(".shared-notes summary").click();
  await page
    .getByLabel("共享上下文", { exact: true })
    .fill("评论统一用 content");
  await page.getByText("保存", { exact: true }).click();
  await page.getByText("工作流已保存").waitFor();
  await page.reload();
  await page.locator(".card.gate strong").click();
  assert.match(
    await page.getByLabel("工作流统一要求").inputValue(),
    /本轮只做评论\n先完成/,
  );
  assert.equal(await page.getByLabel("单次模型调用（秒）").inputValue(), "240");
  assert.equal(await page.getByLabel("总时限（分钟）").inputValue(), "20");
  assert.equal(
    await page.getByLabel("共享上下文", { exact: true }).inputValue(),
    "评论统一用 content",
  );
  await page.getByLabel("最多退回修改").waitFor();
  assert.equal(
    await page.getByLabel("验收正文预算（字符）").inputValue(),
    "22000",
  );
  assert.equal(await page.getByLabel("最多退回修改").inputValue(), "2");
  assert.equal(await page.locator(".react-flow__edge.branch-pass").count(), 1);
  assert.equal(await page.locator(".react-flow__edge.branch-fail").count(), 1);
  await page.getByLabel("最多退回修改").scrollIntoViewIfNeeded();
  await page.waitForTimeout(350);
  if (process.env.FEEDBACK_SCREENSHOT)
    await page.screenshot({ path: process.env.FEEDBACK_SCREENSHOT });
  await page.getByText("运行工作流", { exact: true }).click();
  await page.getByText("运行完成 · 结果已存入历史").waitFor();
  await page.getByText("第 1 轮 · 退回修改").waitFor();
  await page.getByText("第 2 轮 · 通过").waitFor();
  await page
    .locator(".card.skipped")
    .filter({ hasText: "待解决问题" })
    .waitFor();
  await page.locator(".card.gate strong").click();
  await page.getByLabel("最多退回修改").selectOption("0");
  await page.getByText("运行工作流", { exact: true }).click();
  await page.getByText("验收未通过 · 已执行未通过分支并保存").waitFor();
  await page.locator(".card.skipped").filter({ hasText: "交付汇总" }).waitFor();
  await page.locator(".card.done").filter({ hasText: "待解决问题" }).waitFor();
  await openTemplates();
  page.once("dialog", (d) => d.accept());
  await shelf.getByLabel("使用需求与验收").click();
  await page.getByText("保存", { exact: true }).click();
  await page.getByText("工作流已保存").waitFor();
  await page.getByText("运行工作流", { exact: true }).click();
  await page.getByText("已暂停并保存 · 可在历史中审批").waitFor();
  await page.reload();
  const box = page.locator("aside .approval-box");
  await box.waitFor();
  assert.equal(await page.locator(".card.paused").count(), 1);
  await box.getByText(/核对需求分析/).click();
  await box.getByLabel("审批意见").fill("确认权限和边界条件，补充 403 用例。");
  await page.waitForTimeout(350);
  if (process.env.APPROVAL_SCREENSHOT)
    await page.screenshot({ path: process.env.APPROVAL_SCREENSHOT });
  await box.getByText("通过并继续").click();
  await page.getByText("续跑完成 · 已更新原记录").waitFor();
  assert.equal(await page.locator(".card.done").count(), 4);
  await page.getByText("历史", { exact: true }).click();
  await page.locator("article > details > summary").first().click();
  await page.locator("article .versions > summary").first().click();
  await page.getByText(/人工审批 · 第 1 轮 · 已通过/).waitFor();
  await page.locator("article .versions details summary").first().click();
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "从此版本另开运行" }).click();
  await box.waitFor();
  await page.getByText("历史", { exact: true }).click();
  await page.locator("article > details > summary").first().click();
  const historyBox = page.locator("article .approval-box").first();
  assert.ok(await historyBox.getByText("拒绝并结束").isDisabled());
  await historyBox.getByLabel("审批意见").fill("需补充验收条件");
  page.once("dialog", (d) => d.accept());
  await historyBox.getByText("拒绝并结束").click();
  await page.getByText("审批已拒绝 · 运行已结束").waitFor();
  assert.equal(await page.locator(".card.declined").count(), 1);
  await openTemplates();
  page.once("dialog", (d) => d.accept());
  await shelf.getByLabel("使用沙箱工具调用").click();
  await page.getByLabel("请求来源").selectOption("manual");
  await page
    .getByLabel("沙箱脚本", { exact: false })
    .fill("return { sum: 40 + 2 };");
  await page.getByText("运行工作流", { exact: true }).click();
  await box.locator("pre").filter({ hasText: "40 + 2" }).waitFor();
  if (process.env.SANDBOX_SCREENSHOT)
    await page.screenshot({ path: process.env.SANDBOX_SCREENSHOT });
  await box.getByText("通过并继续").click();
  await page.getByText("续跑完成 · 已更新原记录").waitFor();
  await page.locator("aside .tool-audit").waitFor();
  await page.locator("aside pre").filter({ hasText: '"sum":42' }).waitFor();
  // Exercise the real browser -> API -> local provider path. No real credentials.
  const limits = [];
  const options = [];
  const provider = createServer(async (req, res) => {
    let data = "";
    for await (const chunk of req) data += chunk;
    const request = JSON.parse(data);
    limits.push(request.max_tokens ?? request.max_completion_tokens);
    options.push([
      request.thinking?.type,
      request.messages[0].content.includes("最小前端示例"),
    ]);
    const failed = limits.length === 1;
    const { split, repair } =
      JSON.parse(request.messages[1].content).context ?? {};
    const content =
      split?.phase === "plan"
        ? !repair
          ? '{"tasks":[]}'
          : JSON.stringify({
              tasks: [
                { title: "登录表单", scope: "输入验证", dependsOn: [] },
                { title: "任务列表", scope: "列表状态", dependsOn: [1] },
              ],
            })
        : split?.phase === "part"
          ? "摘要：" +
            split.current.title +
            "完成\n实现片段 " +
            (split.index + 1)
          : failed
            ? "partial"
            : "complete";
    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify({
        id: "local",
        object: "chat.completion",
        model: "local",
        created: 1,
        choices: [
          {
            index: 0,
            message: {
              role: "assistant",
              content,
            },
            finish_reason: failed ? "length" : "stop",
          },
        ],
        usage: {
          prompt_tokens: 120,
          completion_tokens: failed ? 1600 : 2200,
          completion_tokens_details: { reasoning_tokens: failed ? 1100 : 0 },
          total_tokens: failed ? 1720 : 2320,
        },
      }),
    );
  });
  const providerUrl = await listenForTest(provider);
  try {
    page.once("dialog", (d) => d.accept());
    await page.getByLabel("恢复示例").click();
    await page.getByLabel("前端开发的模型").selectOption("add");
    await settings.getByLabel("显示名称").fill("输出测试");
    await settings.getByLabel("模型 ID").fill("deepseek-flash");
    await settings.getByLabel(/接口地址/).fill(providerUrl + "/v1");
    await settings.getByLabel("API Key").fill("fixture-only");
    await settings.getByLabel("模型最大输出 Token").fill("4800");
    await settings
      .getByRole("button", { name: "保存并用于「前端开发」" })
      .click();
    await settings.waitFor({ state: "hidden" });
    await nodeLimit.fill("1600");
    await page.getByText("运行工作流", { exact: true }).click();
    await page
      .locator("aside")
      .getByText(/已输出 1600 Token.*其中推理 1100/)
      .waitFor();
    await page
      .locator("aside .usage-total")
      .filter({ hasText: /累计截断 1 次.*前端开发/ })
      .waitFor();
    await page.getByText("历史", { exact: true }).click();
    await page.locator("article > details > summary").first().click();
    const retry = page.locator("article details[open] .retry-limit").first();
    const output = retry.getByLabel("续跑最大输出 Token");
    assert.equal(await output.getAttribute("placeholder"), "1600");
    await output.fill("8192");
    await retry.getByLabel("关闭此节点的 DeepSeek 思考模式").check();
    await retry.getByLabel("精简前端输出").check();
    await retry.getByRole("button", { name: "从检查点继续" }).click();
    await page.getByText("续跑完成 · 已更新原记录").waitFor();
    assert.deepEqual(limits, [1600, 8192]);
    assert.deepEqual(options, [
      [undefined, false],
      ["disabled", true],
    ]);
    await page.getByText("配置", { exact: true }).click();
    assert.equal(await nodeLimit.inputValue(), "1600");
    await page.locator(".execution-panel summary").click();
    await page.getByLabel("自动拆分任务", { exact: true }).check();
    await page.getByLabel("子任务正文预算（字符）").fill("9000");
    await page.getByLabel("每个节点最多拆成").fill("8");
    await page.getByLabel("格式错误自动修复").selectOption("1");
    await page.getByLabel("允许普通方案降级为文本").check();
    await page.getByText("保存", { exact: true }).click();
    await page.getByText("工作流已保存").waitFor();
    await page.reload();
    await page.getByText(/已开启拆分/).waitFor();
    assert.equal(await page.getByLabel("每个节点最多拆成").inputValue(), "8");
    assert.equal(
      await page.getByLabel("子任务正文预算（字符）").inputValue(),
      "9000",
    );
    assert.equal(await page.getByLabel("格式错误自动修复").inputValue(), "1");
    assert.ok(await page.getByLabel("允许普通方案降级为文本").isChecked());
    await page.getByText("运行工作流", { exact: true }).click();
    await page.getByText("运行完成 · 结果已存入历史").waitFor();
    await page
      .locator("aside")
      .getByText(/子任务 2\/2/)
      .waitFor();
    const details = page.locator("aside .split-results");
    await details.getByText(/2\. 任务列表/).click();
    await details.getByText(/实现片段 2/).waitFor();
    await details.getByText(/依赖子任务 1/).waitFor();
    await page
      .locator("aside")
      .getByText(/格式修复 1 · tasks/)
      .waitFor();
    assert.deepEqual(limits.slice(2), [1600, 1600, 1600, 1600]);
  } finally {
    await stopHttpServer(provider);
  }
  await page.getByText("配置", { exact: true }).click();
  await opener.click();
  await project.getByLabel("你想做什么？").fill("队列处理");
  const baseModel = project.getByLabel("项目模型", { exact: true });
  const outputModel = await page.getByLabel("前端开发的模型").inputValue();
  assert.ok(outputModel);
  const openSteps = () => project.locator(".project-models summary").click();
  const frontModel = project.getByLabel("前端开发 · 模型配置");
  const backModel = project.getByLabel("后端开发 · 模型配置");
  await baseModel.selectOption("");
  await openSteps();
  assert.equal(await project.locator(".project-steps select").count(), 14);
  await frontModel.selectOption(outputModel);
  await project.getByText("创建并运行").waitFor();
  await backModel.selectOption("");
  await baseModel.selectOption(outputModel);
  assert.equal(await backModel.inputValue(), "");
  await project.getByRole("button", { name: "快速方案" }).click();
  await openSteps();
  assert.equal(await project.locator(".project-steps select").count(), 6);
  assert.equal(await frontModel.inputValue(), "inherit");
  await project.getByRole("button", { name: "完整全栈" }).click();
  await openSteps();
  assert.equal(await frontModel.inputValue(), outputModel);
  assert.equal(await backModel.inputValue(), "");
  await project.getByText("生成画布并自定义").click();
  assert.equal(
    await page.getByLabel("前端开发的模型").inputValue(),
    outputModel,
  );
  assert.equal(await page.getByLabel("后端开发的模型").inputValue(), "");
  await opener.click();
  await baseModel.selectOption("");
  if (!(await frontModel.isVisible())) await openSteps();
  await frontModel.selectOption(outputModel);
  await project.getByText("全部恢复跟随").click();
  assert.equal(await frontModel.inputValue(), "inherit");
  await backModel.selectOption(outputModel);
  const panel = project.locator(".budget-panel");
  if (!(await panel.getByLabel("动态分配输出 Token").isVisible()))
    await panel.locator("summary").click();
  assert.equal(await panel.getByLabel("动态分配输出 Token").isChecked(), true);
  await panel.getByLabel("DeepSeek 思考强度").selectOption("high");
  await panel.getByLabel("限制工作流预估费用").check();
  await panel.getByLabel("本次工作流上限（元）").fill("0");
  assert.equal(await project.getByText("创建并运行").isDisabled(), true);
  await panel.getByLabel("本次工作流上限（元）").fill("3.25");
  let projectRequest;
  await page.route(
    "**/api/runs",
    async (route) => {
      projectRequest = route.request().postDataJSON();
      await route.fulfill({ status: 403, json: { error: "已拦截分配测试" } });
    },
    { times: 1 },
  );
  await project.getByText("创建并运行").click();
  await page.getByText("已拦截分配测试").waitFor();
  assert.equal(projectRequest.execution.thinkingEffort, "high");
  assert.equal(projectRequest.execution.retryTruncated, true);
  assert.deepEqual(projectRequest.execution.costBudget, {
    limit: 3.25,
    input: 2,
    cached: 0.04,
    output: 8,
  });
  assert.deepEqual(
    projectRequest.steps
      .filter((s) => s.modelId)
      .map((s) => [s.role, s.modelId]),
    [["api", outputModel]],
  );
  assert.doesNotMatch(
    JSON.stringify(projectRequest),
    /apiKey|fixture-only|baseUrl/,
  );
  await page.getByText("配置", { exact: true }).click();
  await opener.click();
  await baseModel.selectOption("");
  await project.getByText("创建并演示").click();
  await page.getByText("已暂停并保存 · 可在历史中审批").waitFor();
  assert.equal(await page.getByText(/当前画布与快照不同/).count(), 0);
  await page.locator("aside .usage-total").waitFor();
  const contractBox = page.locator("aside .contract-editor");
  await contractBox.locator("summary").click();
  const contractInput = contractBox.getByLabel("共享契约 JSON");
  const contractData = JSON.parse(await contractInput.inputValue());
  const proposal = page
    .locator("aside .approval-box")
    .getByText(/核对接口契约/);
  await proposal.click();
  for (const [format, label] of [
    ["json", "导出 JSON"],
    ["d.ts", "导出 TypeScript 类型"],
  ]) {
    const file = page.waitForEvent("download");
    await page
      .locator("aside .approval-box")
      .getByRole("button", { name: label })
      .click();
    const download = await file;
    assert.equal(download.suggestedFilename(), "contract." + format);
    const text = await readFile(await download.path(), "utf8");
    if (format === "json") assert.deepEqual(JSON.parse(text), contractData);
    else assert.ok(text.includes('"GET /api/items": ContractTypes["Item"][]'));
    await download.delete();
  }
  await proposal.click();
  await contractInput.fill("{}");
  assert.ok(await page.locator("aside").getByText("通过并继续").isDisabled());
  await contractBox.getByText("恢复原契约").click();
  assert.deepEqual(JSON.parse(await contractInput.inputValue()), contractData);
  await contractInput.fill(
    JSON.stringify({ ...contractData, summary: "更新后的演示契约" }),
  );
  await page.locator("aside").getByText("通过并继续").click();
  await page.getByText("续跑完成 · 已更新原记录").waitFor({ timeout: 15000 });
  assert.equal(
    await page
      .locator("aside .contract-result")
      .getByText("更新后的演示契约")
      .count(),
    1,
  );
  assert.equal(await page.getByText(/当前画布与快照不同/).count(), 0);
  await page.getByText("配置", { exact: true }).click();
  await opener.click();
  await project.getByRole("button", { name: "项目源码" }).click();
  await baseModel.selectOption("");
  await project.getByLabel("你想做什么？").fill("待办事项");
  await project.getByText("创建并演示").click();
  await page.getByText("已暂停并保存 · 可在历史中审批").waitFor();
  await page.locator("aside").getByText("通过并继续").click();
  const preview = page.locator("aside .project-export");
  await preview.locator("summary").click({
    timeout: process.env.DEVFLOW_TEST_VERIFY === "1" ? 150000 : 15000,
  });
  await preview.getByRole("button", { name: "frontend/src/App.tsx" }).click();
  assert.match(await preview.locator("pre").innerText(), /ContractTypes/);
  const zipReady = page.waitForEvent("download");
  assert.ok(!requested("browser"));
  await preview.getByText("下载项目 ZIP").click();
  const zip = await zipReady;
  assert.ok(requested("browser"));
  const sources = unzipSync(await readFile(await zip.path()));
  assert.match(strFromU8(sources["backend/src/index.ts"]), /node:sqlite/);
  assert.match(strFromU8(sources["shared/contracts.ts"]), /Task/);
  assert.equal(
    JSON.parse(strFromU8(sources["manifest.json"])).execution,
    process.env.DEVFLOW_TEST_VERIFY === "1" ? "passed" : "unverified",
  );
  await zip.delete();
  // A model review must ask before sending any source, including repeat runs.
  await page.route("**/api/flow", async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      json: { ...(await response.json()), mode: "model" },
    });
  });
  let requests = 0;
  await page.route("**/api/runs", async (route) => {
    requests++;
    const payload = route.request().postDataJSON();
    assert.equal(payload.review.allowModel, true);
    await route.fulfill({ status: 403, json: { error: "测试请求已拦截" } });
  });
  await page.reload();
  await page.getByText("模型模式", { exact: true }).waitFor();
  await picker.setInputFiles(repo);
  await page.getByRole("checkbox", { name: "src/example.ts" }).click();
  await page.getByText("预览 · src/example.ts").waitFor();
  const reviewButton = page.getByText("运行审查 (1)");
  let prompt = "";
  page.once("dialog", async (d) => {
    prompt = d.message();
    await d.dismiss();
  });
  await reviewButton.click();
  assert.match(prompt, /src\/example.ts/);
  assert.equal(requests, 0);
  page.once("dialog", (d) => d.accept());
  await reviewButton.click();
  await page.getByText("测试请求已拦截").waitFor();
  assert.equal(requests, 1);
  assert.deepEqual(errors, []);
  console.log(
    "PASS · token limits and adjusted resume, large graph, layout and focus, template replacement, delete/undo, approved sandbox execution, approval, pause, version fork, rejection, branching, revisions, shared context, node library, workflow templates, model settings, per-node selection, connections, edit, persistence, execution, pagination, failed save, interrupted nodes, SSE reattach, cancel, manual resume, read-only review, static analysis, source verification, model consent, patch approval and Git validation",
  );
} finally {
  await browser?.close();
  if (server) await stopTestProcess(server);
  await rm(dir, { recursive: true, force: true });
}
