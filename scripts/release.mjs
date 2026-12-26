// Exercise the compiled service and the real browser with isolated, disposable fixtures.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { chromium } from "playwright-core";
import { createApp } from "../dist/server/app.js";
import { benchmark } from "../benchmark/runner.ts";
import { listenForTest, stopHttpServer } from "./test-server.ts";
import { recorder } from "./release-gif.mjs";

const recording = process.argv.includes("--record");
const { version } = JSON.parse(
  await readFile(new URL("../package.json", import.meta.url)),
);
const dir = await mkdtemp(join(tmpdir(), "devflow-release-"));
const task = "为团队看板添加任务评论，支持回复，只有作者可以删除。";
const replies = {
  需求分析:
    "验收路径：成员发表评论，其他人可以回复。仅评论作者能删除自己的评论。",
  前端开发:
    "评论区显示作者与回复数。仅对作者展示删除按钮，收到 403 时保留原评论。",
  后端开发:
    "DELETE /comments/:id 校验当前用户。作者删除返回 204，其他用户返回 403。",
  交叉审查: "接口约定一致。回归时验证作者删除后列表刷新，非作者请求返回 403。",
};
const calls = [];
// Keep each step visible while recording, independently of the capture speed.
const gates = Array.from({ length: 5 }, () => Promise.withResolvers());

// Only seed the disposable release database, after checking the guest's empty history.
async function checkGuestPages(page, url, flow) {
  const database = new DatabaseSync(join(dir, "devflow.sqlite"));
  const expected = [];
  try {
    const insert = database.prepare("INSERT INTO docs(id, body) VALUES (?, ?)");
    for (let i = 0; i < 12; i++) {
      for (const ownerId of ["demo", "guest"]) {
        const task = ownerId + " #" + i;
        const run = {
          id: randomUUID(),
          ownerId,
          created: i,
          mode: "demo",
          flow: { ...flow, task },
          events: [{ type: "finish" }],
        };
        insert.run(run.id, JSON.stringify({ version: 1, data: run }));
        if (ownerId === "guest") expected.unshift(task);
      }
    }
  } finally {
    database.close();
  }
  await page.goto(url);
  const button = (name) => page.getByRole("button", { name, exact: true });
  async function check(number, titles) {
    await page.getByText("运行历史 · 第 " + number + " 页").waitFor();
    const rows = await page
      .locator("article > details > summary")
      .evaluateAll((summaries) =>
        summaries.map((summary) => summary.firstChild.textContent.trim()),
      );
    assert.deepEqual(rows, titles);
  }
  await button("历史").click();
  await check(1, expected.slice(0, 10));
  assert.ok(await button("上一页").isDisabled());
  await button("下一页").click();
  await check(2, expected.slice(10));
  assert.ok(await button("下一页").isDisabled());
  await button("上一页").click();
  await check(1, expected.slice(0, 10));
}

const stub = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  const system = JSON.parse(body).messages[0].content;
  const role = Object.keys(replies).find((name) => system.includes(name));
  calls.push(role);
  // Inject exactly one empty response at the join, after both siblings commit.
  const fail = role === "交叉审查" && calls.length === 4;
  if (recording) await gates[calls.length - 1].promise;
  res.writeHead(200, { "Content-Type": "application/json" }).end(
    JSON.stringify({
      id: "stub",
      model: "release-stub",
      object: "chat.completion",
      created: 1,
      choices: [
        {
          index: 0,
          finish_reason: "stop",
          message: { role: "assistant", content: fail ? "" : replies[role] },
        },
      ],
      usage: {
        prompt_tokens: 100,
        completion_tokens: fail ? 0 : 40,
        total_tokens: fail ? 100 : 140,
      },
    }),
  );
});
let browser, service;
try {
  const endpoint = await listenForTest(stub);
  const password = randomUUID();
  const visitor = randomUUID();
  process.env.DEVFLOW_AUTH_USER = "demo";
  const report = await benchmark({
    mode: "stub",
    dataDir: dir,
    selection: "B01,B02",
    repeat: 1,
  });
  assert.equal(report.completed, 2);
  const config = {
    DEVFLOW_DATA_DIR: dir,
    DEVFLOW_AUTH_REQUIRED: "1",
    DEVFLOW_AUTH_USER: "demo",
    DEVFLOW_AUTH_PASSWORD: password,
    DEVFLOW_AUTH_USERS: JSON.stringify({ guest: visitor }),
    OPENAI_BASE_URL: endpoint + "/v1",
    OPENAI_MODEL: "release-stub",
    OPENAI_API_KEY: randomUUID(),
    OPENAI_INPUT_USD_PER_MTOK: "2",
    OPENAI_OUTPUT_USD_PER_MTOK: "6",
    DEVFLOW_VERIFY: "0",
  };
  service = createApp(config);
  const server = createServer((req, res) => service.app(req, res));
  const url = await listenForTest(server);
  try {
    const health = await (await fetch(url + "/api/health")).json();
    assert.equal(health.version, version);
    assert.equal(health.database, "ok");
    assert.equal((await fetch(url + "/api/metrics")).status, 401);
    browser = await chromium.launch({
      channel:
        process.env.BROWSER_CHANNEL ||
        (process.platform === "win32" ? "msedge" : "chrome"),
    });
    const page = await browser.newPage({
      viewport: { width: 1360, height: 840 },
      locale: "zh-CN",
    });
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.name));
    const demo = recording && (await recorder(page, dir, url, version));
    const ui = demo ? demo.ui : page;
    const shot = demo ? demo.shot : async () => {};
    const button = (name) => ui.getByRole("button", { name, exact: true });
    const get = async (path) => {
      const res = await page.request.get(url + "/api/" + path);
      assert.equal(res.status(), 200);
      return res.json();
    };
    if (!demo) await page.goto(url);
    await ui.getByLabel("用户名").fill("demo");
    await ui.getByLabel("密码").fill(password);
    await shot(3, "登录独立工作区", button("登录"));
    await button("登录").click();
    const requirement = ui.getByLabel("工作流需求", { exact: true });
    await requirement.fill(task);
    await button("保存").click();
    await ui.getByText("工作流已保存").waitFor();
    await shot(4, "输入需求，保存四节点工作流", requirement);
    await shot(2, "分析需求，再并行设计前端和后端", button("运行工作流"));
    await button("运行工作流").click();
    if (demo) {
      await ui.getByText(/关闭页面后任务仍会继续/).waitFor();
      await shot(2, "需求分析开始执行");
      gates[0].resolve();
      await demo.waitForCalls(calls, 3);
      await shot(3, "前后端同时执行，各自保存检查点");
      gates[1].resolve();
      gates[2].resolve();
      await demo.waitForCalls(calls, 4);
      await shot(2, "两条分支汇合，开始交叉审查");
      gates[3].resolve();
    }
    await ui
      .locator("aside")
      .getByText(/模型未返回有效文本/)
      .first()
      .waitFor();
    await shot(3, "注入一次空响应，审查节点中断");
    const [failed] = await get("runs");
    assert.equal(failed.events.at(-1).code, "empty_response");
    assert.equal(failed.events.filter((e) => e.type === "done").length, 3);
    assert.equal((await get("metrics")).runs.failed, 1);
    // Replace the app (including its SQLite connection) while keeping the browser origin.
    service.close();
    service = createApp(config);
    await ui.getByText("历史", { exact: true }).click();
    await ui.locator("article > details > summary").first().click();
    const resume = button("从检查点继续");
    await resume.scrollIntoViewIfNeeded();
    await shot(4, "重启服务后，历史保留了三个节点的结果", resume);
    await resume.click();
    if (demo) {
      await demo.waitForCalls(calls, 5);
      await shot(2, "只重跑失败的交叉审查");
      gates[4].resolve();
    }
    await ui.getByText("续跑完成 · 已更新原记录").waitFor();
    const history = await get("runs");
    assert.equal(history.length, 1);
    const [saved] = history;
    assert.equal(saved.id, failed.id);
    assert.equal(saved.flow.task, task);
    assert.equal(saved.events.at(-1).type, "finish");
    assert.equal(saved.checkpoint.attempt, 2);
    assert.equal(saved.metrics.requests, 5);
    assert.equal(saved.metrics.inputTokens, 500);
    assert.equal(saved.metrics.outputTokens, 160);
    assert.deepEqual(calls.slice(0, 4).sort(), Object.keys(replies).sort());
    assert.equal(calls[4], "交叉审查");
    const metrics = await get("metrics");
    assert.equal(metrics.runs.saved, 1);
    assert.equal(metrics.model.requests, 1);
    assert.equal(metrics.model.inputTokens, 100);
    assert.equal(metrics.model.outputTokens, 40);
    assert.ok(Math.abs(metrics.model.estimatedUsd - 0.00044) < 1e-10);
    await shot(
      4,
      "同一条运行记录，累计五次请求",
      ui.locator("aside .usage-total").first(),
    );
    await button("评测中心").click();
    await ui.locator(".benchmark-list button").first().click();
    await ui.locator(".benchmark-download").waitFor();
    assert.match(await ui.locator(".benchmark-detail").innerText(), /B01、B02/);
    await shot(
      4,
      "查看独立的 B01、B02 模拟评测报告",
      ui.locator(".benchmark-metrics"),
    );
    await button("关闭评测中心").click();
    await shot(3, "退出后，原会话立即失效", button("退出"));
    const old = (await page.context().cookies()).find(
      (c) => c.name === "devflow_session",
    );
    assert.ok(old?.httpOnly);
    await button("退出").click();
    await ui.getByLabel("用户名").waitFor();
    await shot(4, "回到登录页，数据保留在 SQLite 中");
    const path = url + "/api/runs/" + saved.id;
    assert.equal(
      (await fetch(path, { headers: { Cookie: old.name + "=" + old.value } }))
        .status,
      401,
    );
    const login = await page.request.post(url + "/api/auth/login", {
      data: { username: "guest", password: visitor },
    });
    assert.equal(login.status(), 200);
    assert.equal((await page.request.get(path)).status(), 404);
    assert.deepEqual(await get("runs"), []);
    assert.equal((await get("metrics")).runs.started, 0);
    assert.equal((await get("benchmarks")).experiments.length, 0);
    await checkGuestPages(page, url, saved.flow);
    assert.deepEqual(errors, []);
    if (demo) await demo.finish();
    console.log(
      JSON.stringify({
        version,
        verified: true,
        stubCalls: calls.length,
        reused: 3,
        attempts: 2,
        historyRows: 1,
        benchmarks: report.completed,
        sessionRevoked: true,
        ownerIsolation: true,
        historyPagination: true,
      }),
    );
  } finally {
    await stopHttpServer(server);
  }
} finally {
  await browser?.close();
  service?.close();
  await stopHttpServer(stub);
  await rm(dir, { recursive: true, force: true, maxRetries: 3 });
}
