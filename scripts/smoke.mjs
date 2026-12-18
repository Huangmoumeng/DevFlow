import { chromium } from "playwright-core";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { once } from "node:events";

const dir = await mkdtemp(join(tmpdir(), "devflow-smoke-"));
const server = spawn(process.execPath, ["--import", "tsx", "server/index.ts"], {
  env: { ...process.env, OPENAI_API_KEY: "", DEVFLOW_DATA_DIR: dir },
  stdio: ["ignore", "pipe", "inherit"],
});
let browser;
try {
  await Promise.race([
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
  await page.goto("http://127.0.0.1:4721/");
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
  assert.deepEqual(errors, []);
  console.log("PASS · edit, persistence, graph execution, history");
} finally {
  await browser?.close();
  if (server.exitCode === null) {
    const stopped = once(server, "exit");
    server.kill();
    await stopped;
  }
  await rm(dir, { recursive: true, force: true });
}
