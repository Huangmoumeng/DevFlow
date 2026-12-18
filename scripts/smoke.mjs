import { chromium } from "playwright-core";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { once } from "node:events";

const dir = await mkdtemp(join(tmpdir(), "devflow-smoke-"));
const server = spawn(
  process.execPath,
  [resolve(import.meta.dirname, "../dist/server/index.js")],
  {
    cwd: dir,
    env: {
      ...process.env,
      HOST: "127.0.0.1",
      PORT: "0",
      OPENAI_API_KEY: "",
      DEVFLOW_DATA_DIR: dir,
    },
    stdio: ["ignore", "pipe", "inherit"],
  },
);
let browser;
try {
  const [line] = await Promise.race([
    once(server.stdout, "data"),
    once(server, "exit").then(() => {
      throw Error("API failed to start");
    }),
  ]);
  browser = await chromium.launch({
    channel: process.env.BROWSER_CHANNEL || "msedge",
    headless: true,
  });
  const page = await browser.newPage({
    viewport: { width: 1360, height: 840 },
  });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const url = String(line).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  assert.ok(url);
  await page.goto(url);
  await page.getByText("演示模式").waitFor();
  await page.waitForTimeout(450);
  if (process.env.SCREENSHOT)
    await page.screenshot({ path: process.env.SCREENSHOT });
  await page.getByText("添加节点").click();
  assert.equal(await page.locator(".card").count(), 5);
  await page.getByLabel("删除节点").click();
  assert.equal(await page.locator(".card").count(), 4);
  await page.getByLabel("工作流需求").fill("验证审批工作流");
  await page.getByText("保存", { exact: true }).click();
  await page.getByText("工作流已保存").waitFor();
  await page.reload();
  await page.getByText("演示模式").waitFor();
  assert.equal(
    await page.getByLabel("工作流需求").inputValue(),
    "验证审批工作流",
  );
  await page.getByText("运行工作流", { exact: true }).click();
  await page.getByText("运行完成", { exact: false }).waitFor();
  assert.equal(await page.locator(".card.done").count(), 4);
  await page.getByText("历史", { exact: true }).click();
  await page.locator("article summary").first().click();
  assert.equal(await page.locator("article pre").count(), 4);
  await page.getByText("关闭", { exact: true }).click();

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
  await page.getByText("最近 10 次运行").waitFor();
  assert.equal(await page.locator("article > details").count(), 1);
  assert.deepEqual(errors, []);
  console.log(
    "PASS · edit, persistence, graph execution, history, failed save",
  );
} finally {
  await browser?.close();
  if (server.exitCode === null) {
    const stopped = once(server, "exit");
    server.kill();
    await stopped;
  }
  await rm(dir, { recursive: true, force: true });
}
