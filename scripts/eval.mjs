import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { createHash } from "node:crypto";
import { createApp } from "../server/app.ts";
import { root } from "../server/config.ts";
import { reviewInstruction } from "../server/repository.ts";
import { reviewSchema, linesOf } from "../shared/repository.ts";
import { runSchema, streamSchema } from "../shared/flow.ts";

const { values: options } = parseArgs({
  options: {
    mode: { type: "string", default: "stub" },
    out: { type: "string", default: ".data/eval" },
    adjudications: { type: "string" },
    from: { type: "string" },
  },
});
const jsonFile = async (path) => JSON.parse(await readFile(path, "utf8"));
const prior = options.from
  ? await jsonFile(resolve(root, options.from))
  : undefined;
const mode = prior?.mode ?? options.mode;
assert.ok(["stub", "live"].includes(mode), "--mode must be stub or live");
if (mode === "live" && !prior) {
  try {
    process.loadEnvFile(join(root, ".env"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  assert.ok(
    process.env.OPENAI_API_KEY?.trim(),
    "Live mode requires OPENAI_API_KEY",
  );
  assert.ok(
    process.env.OPENAI_MODEL?.trim(),
    "Set OPENAI_MODEL to the exact model to evaluate",
  );
}
const temperature = Number(
  prior?.temperature ?? process.env.OPENAI_TEMPERATURE ?? 0,
);
assert.ok(
  Number.isFinite(temperature) && temperature >= 0 && temperature <= 2,
  "OPENAI_TEMPERATURE must be between 0 and 2",
);
const model =
  prior?.model ??
  (mode === "stub" ? "devflow-eval-stub-v1" : process.env.OPENAI_MODEL);
const md = (text) => String(text).replace(/[\r\n|]/g, " ");
const versions = {
  a: {
    id: "baseline-v1",
    prompt: "找出具体的正确性问题，并给出有针对性的建议。",
  },
  b: {
    id: "contract-first-v1",
    prompt:
      "逐个比对函数的文档约定与实现。优先检查空输入、边界值、单位换算和返回值契约。每条观察只写一个可验证的问题，引用最小范围，避免重复。",
  },
};
function rolePrompt(version, part, total) {
  const from = part * 2 + 1;
  return (
    version.prompt +
    ` 仅报告编号 ${from}–${Math.min(from + 1, total)} 的文件，不跨区引用。`
  );
}
const fixtures = await jsonFile(join(root, "eval", "labels.json"));
const fixtureHash = createHash("sha256").update(JSON.stringify(fixtures));
for (const fixture of fixtures) {
  assert.match(fixture.id, /^[a-z0-9-]+$/);
  fixture.sources = await Promise.all(
    fixture.files.map(async (path) => ({
      path,
      text: (
        await readFile(join(root, "eval", "fixtures", fixture.id, path), "utf8")
      ).replace(/\r\n/g, "\n"),
    })),
  );
  reviewSchema.parse({ files: fixture.sources, allowModel: true });
  fixtureHash.update(JSON.stringify(fixture.sources));
  assert.ok(fixture.defects.length >= 10 && fixture.defects.length <= 15);
  assert.equal(
    new Set(fixture.defects.map((d) => d.id)).size,
    fixture.defects.length,
  );
  for (const defect of fixture.defects) {
    const source = fixture.sources.find((f) => f.path === defect.path);
    assert.ok(
      source &&
        Number.isInteger(defect.start) &&
        Number.isInteger(defect.end) &&
        defect.start >= 1 &&
        defect.end >= defect.start &&
        defect.end <= linesOf(source.text).length,
    );
  }
}
const fixtureDigest = fixtureHash.digest("hex").slice(0, 12);
if (prior)
  assert.equal(
    prior.fixtureDigest,
    fixtureDigest,
    "Fixture snapshot does not match the recorded run",
  );
const manual = options.adjudications
  ? await jsonFile(options.adjudications)
  : {};
const usedManualIds = new Set();

const makeUrl = async (server) => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return "http://127.0.0.1:" + server.address().port;
};
const stop = (server) =>
  new Promise((done) => {
    server.close(done);
    server.closeAllConnections();
  });
async function startStub() {
  const replies = await jsonFile(join(root, "eval", "stub.json"));
  const server = createServer(async (req, res) => {
    try {
      assert.equal(req.url, "/v1/chat/completions");
      const chunks = [];
      for await (const part of req) chunks.push(part);
      const {
        messages,
        model: requested,
        temperature: requestedTemperature,
      } = JSON.parse(Buffer.concat(chunks));
      assert.equal(requested, model);
      assert.equal(requestedTemperature, temperature);
      const { task, files } = JSON.parse(
        messages.find((message) => message.role === "user").content,
      );
      const [, fixtureId, arm] = task.split("/");
      const part = Number(messages[0].content.match(/仅报告编号 (\d+)–/)?.[1]);
      const reply = replies[fixtureId][arm][(part - 1) / 2];
      assert.ok(files[part - 1].lines.length && reply);
      const findings = reply.map((start, i) => ({
        file: part + (i >= 3 ? 1 : 0),
        start,
        end: start,
        note: "Stub 固定位置，用于验证回归链路。",
      }));
      // Each pass also returns findings in the second file in its partition.
      findings.push(
        ...reply.slice(0, 3).map((start) => ({
          file: part + 1,
          start,
          end: start,
          note: "Stub 固定位置，用于验证回归链路。",
        })),
      );
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify({
          id: "fixture",
          model,
          object: "chat.completion",
          created: 1,
          choices: [
            {
              index: 0,
              message: {
                role: "assistant",
                content: JSON.stringify({ findings }),
              },
              finish_reason: "stop",
            },
          ],
          usage: {
            prompt_tokens: 160,
            completion_tokens: 80,
            total_tokens: 240,
          },
        }),
      );
    } catch {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({ error: { message: "Evaluation fixture mismatch" } }),
      );
    }
  });
  return { server, url: await makeUrl(server) };
}

function score(fixture, run, arm) {
  const matches = new Set();
  const locations = new Map();
  const findingIds = [];
  for (const event of run.events) {
    for (const [index, citation] of (event.citations ?? []).entries()) {
      const outputDigest = createHash("sha256")
        .update(event.text)
        .digest("hex")
        .slice(0, 12);
      const id = [arm, fixture.id, event.id, index + 1, outputDigest].join("/");
      const matched = fixture.defects
        .filter(
          (label) =>
            label.path === citation.path &&
            citation.start <= label.start &&
            citation.end >= label.end,
        )
        .map(({ id }) => id);
      matched.forEach((label) => matches.add(label));
      locations.set(
        [citation.path, citation.start, citation.end].join(":"),
        matched.length > 0,
      );
      findingIds.push({ id, location: citation, matched });
    }
  }
  const reviewed = findingIds.flatMap(({ id }) => {
    if (!Object.hasOwn(manual, id)) return [];
    assert.ok(
      ["true_positive", "false_positive"].includes(manual[id]),
      "Invalid adjudication value",
    );
    usedManualIds.add(id);
    return [manual[id]];
  });
  return {
    covered: matches.size,
    total: fixture.defects.length,
    uniqueLocations: locations.size,
    hitLocations: [...locations.values()].filter(Boolean).length,
    findingIds,
    reviewed: reviewed.length,
    falsePositives: reviewed.filter((value) => value === "false_positive")
      .length,
  };
}

async function evaluate(url, fixture, arm) {
  const parts = Math.ceil(fixture.sources.length / 2);
  const flow = {
    task:
      "eval/" + fixture.id + "/" + arm + "/审查文件中的确定性逻辑和输出契约",
    steps: Array.from({ length: parts }, (_, i) => ({
      id: "n" + (i + 1),
      role: "review",
      label: "测试审查 " + (i + 1),
      prompt: rolePrompt(versions[arm], i, fixture.sources.length),
      position: { x: 0, y: i },
    })),
    links: [],
  };
  // The stub case identifier is transport metadata. Live prompts never receive the arm ID.
  if (mode === "live") flow.task = "审查文件中的确定性逻辑和输出契约。";
  const response = await fetch(url + "/api/runs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      ...flow,
      review: { files: fixture.sources, allowModel: true },
    }),
    signal: AbortSignal.timeout(190000),
  });
  assert.equal(response.status, 200);
  const stream = (await response.text())
    .trimEnd()
    .split("\n\n")
    .map((line) => {
      assert.ok(line.startsWith("data: "));
      return streamSchema.parse(JSON.parse(line.slice(6)));
    });
  const terminal = stream.at(-1);
  assert.ok(["saved", "failed"].includes(terminal.type));
  assert.notEqual(
    terminal.stage,
    "persistence",
    "Evaluation failed to save a run",
  );
  const history = await fetch(url + "/api/runs", {
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(history.status, 200);
  const run = runSchema.parse(
    (await history.json()).find((entry) => entry.id === terminal.runId),
  );
  return {
    fixture: fixture.id,
    arm,
    status: terminal.type,
    run,
    scores: score(fixture, run, arm),
  };
}

const pct = (n, d) =>
  d ? `${((100 * n) / d).toFixed(1)}% (${n}/${d})` : "未测";
const percentile = (data, p) =>
  data.length
    ? Math.round(
        [...data].sort((a, b) => a - b)[Math.ceil(data.length * p) - 1],
      )
    : "—";
const sum = (items, get) => items.reduce((total, item) => total + get(item), 0);
function summarize(cases) {
  const metrics = cases.map(({ run }) => run.metrics);
  const nodes = metrics.flatMap((m) => m.nodes);
  const json = nodes.filter((node) => node.jsonCompliant !== undefined);
  const refs = nodes.filter((node) => node.citationsValid !== undefined);
  const scores = cases.map(({ scores }) => scores);
  const errors = cases.flatMap(({ run }) =>
    run.events
      .filter((e) => e.type === "error")
      .map((e) => e.code ?? "unknown"),
  );
  const priced = nodes.filter((node) => node.estimatedUsd !== undefined);
  return {
    runs: cases.length,
    nodes: nodes.length,
    failures: cases.filter((c) => c.status === "failed").length,
    timeouts: errors.filter((code) => code === "timeout").length,
    errors: Object.fromEntries(
      [...new Set(errors)].map((code) => [
        code,
        errors.filter((e) => e === code).length,
      ]),
    ),
    json: [json.filter((node) => node.jsonCompliant).length, json.length],
    refs: [refs.filter((node) => node.citationsValid).length, refs.length],
    recall: [sum(scores, (s) => s.covered), sum(scores, (s) => s.total)],
    hits: [
      sum(scores, (s) => s.hitLocations),
      sum(scores, (s) => s.uniqueLocations),
    ],
    falsePositives: [
      sum(scores, (s) => s.falsePositives),
      sum(scores, (s) => s.reviewed),
    ],
    duration: [0.5, 0.95].map((p) =>
      percentile(
        metrics.map((m) => m.durationMs),
        p,
      ),
    ),
    nodeDuration: [0.5, 0.95].map((p) =>
      percentile(
        nodes.map((node) => node.durationMs),
        p,
      ),
    ),
    tokens: [
      sum(metrics, (m) => m.inputTokens),
      sum(metrics, (m) => m.outputTokens),
    ],
    requestCount: sum(metrics, (m) => m.requests),
    pricedNodes: priced.length,
    measuredResponses: sum(metrics, (m) => m.measuredResponses),
    cost: priced.length ? sum(priced, (node) => node.estimatedUsd) : null,
    retries: sum(metrics, (m) => m.retries),
  };
}
const dir = await mkdtemp(join(tmpdir(), "devflow-eval-"));
let stub, service, instance;
try {
  if (!prior && mode === "stub") stub = await startStub();
  const env = {
    ...(stub ? {} : process.env),
    OPENAI_API_KEY: stub ? "eval-local-only" : process.env.OPENAI_API_KEY,
    OPENAI_BASE_URL: stub ? stub.url + "/v1" : process.env.OPENAI_BASE_URL,
    OPENAI_MODEL: model,
    OPENAI_TEMPERATURE: String(temperature),
    DEVFLOW_DATA_DIR: dir,
  };
  const cases = [];
  if (prior) {
    for (const entry of prior.cases) {
      const fixture = fixtures.find((example) => example.id === entry.fixture);
      assert.ok(fixture && Object.hasOwn(versions, entry.arm));
      const run = runSchema.parse(entry.run);
      cases.push({ ...entry, run, scores: score(fixture, run, entry.arm) });
    }
  } else {
    instance = createApp(env);
    service = createServer(instance.app);
    const url = await makeUrl(service);
    for (const fixture of fixtures) {
      // Alternate the order by case to reduce systematic warm-up effects.
      const arms = cases.length % 4 === 0 ? ["a", "b"] : ["b", "a"];
      for (const arm of arms) cases.push(await evaluate(url, fixture, arm));
    }
  }
  assert.equal(
    usedManualIds.size,
    Object.keys(manual).length,
    "Unknown adjudication ID",
  );
  const results = Object.fromEntries(
    Object.keys(versions).map((arm) => [
      arm,
      summarize(cases.filter((entry) => entry.arm === arm)),
    ]),
  );
  if (stub) {
    assert.deepEqual(results.a.recall, [20, 24]);
    assert.deepEqual(results.b.recall, [24, 24]);
    for (const value of Object.values(results)) {
      assert.deepEqual(value.json, [4, 4]);
      assert.deepEqual(value.refs, [4, 4]);
      assert.deepEqual(value.tokens, [640, 320]);
      assert.equal(value.retries, 0);
      assert.equal(value.failures, 0);
    }
  }
  const date = prior?.date ?? new Date().toISOString();
  const promptVersions =
    prior?.promptVersions ??
    Object.entries(versions).map(([arm, version]) => {
      const prompt =
        reviewInstruction +
        "\n" +
        rolePrompt(version, 0, 4) +
        "\n" +
        rolePrompt(version, 1, 4);
      const digest = createHash("sha256")
        .update(prompt)
        .digest("hex")
        .slice(0, 12);
      return `${arm.toUpperCase()} ${version.id} (${digest})`;
    });
  const rows = [
    ["JSON 格式合规", (s) => pct(...s.json)],
    ["引用校验通过", (s) => pct(...s.refs)],
    ["运行失败", (s) => pct(s.failures, s.runs)],
    ["运行超时", (s) => pct(s.timeouts, s.runs)],
    [
      "错误码分布",
      (s) =>
        Object.entries(s.errors)
          .map(([key, n]) => key + " × " + n)
          .join(", ") || "无",
    ],
    ["引用位置命中", (s) => pct(...s.hits)],
    ["缺陷位置召回", (s) => pct(...s.recall)],
    ["人工抽检误报", (s) => pct(...s.falsePositives)],
    ["运行 P50 / P95 (ms)", (s) => s.duration.join(" / ")],
    ["节点 P50 / P95 (ms)", (s) => s.nodeDuration.join(" / ")],
    [
      "已报告输入 / 输出 token",
      (s) => s.tokens.join(" / ") + ` (${s.measuredResponses}/${s.nodes} 节点)`,
    ],
    ["请求 / 重试", (s) => `${s.requestCount} / ${s.retries}`],
    [
      "估计费用 (USD)",
      (s) =>
        s.cost === null
          ? "未估算"
          : `${s.cost.toFixed(6)} (${s.pricedNodes}/${s.nodes} 节点)`,
    ],
  ];
  const report = [
    "# DevFlow 只读审查 Prompt A/B",
    "",
    `- ${date} · ${mode} · 模型 \`${md(model)}\` · 温度 ${temperature}`,
    `- ${promptVersions.join(" · ")}`,
    `- ${fixtures.length} 组 · ${sum(fixtures, (f) => f.files.length)} 个文件 · ${sum(fixtures, (f) => f.defects.length)} 个标签 · 每组每版本运行 1 次 · 数据摘要 ${fixtureDigest}`,
    "",
    "| 指标 | A | B |",
    "| --- | --- | --- |",
    ...rows.map(
      ([label, value]) =>
        `| ${label} | ${value(results.a)} | ${value(results.b)} |`,
    ),
    "",
    "JSON 分母为有可判定审查文本的节点。引用合法性在合规 JSON 上统计。无回复、截断和 HTTP 错误另计为运行失败。位置命中要求预测区间完全覆盖标签，同一案例的相同引用去重。缺陷位置召回每个标签最多计一次。位置指标仅衡量定位，意见是否正确需人工复核。",
    "P50 / P95 使用最近秩法，样本量较小。费用按已报告 token 与配置的输入、输出单价估算，未报告的用量保持未知。",
    "",
    mode === "stub"
      ? "本次为本地假模型回归。引用位置和 token 均为固定样例，时延是本机执行结果。A/B 差值用于验证评测能区分结果，模型质量需要真实评测。"
      : "本次为真实接口的小样本比较。合成样本和单次运行的结果仅适用于本次配置。",
    "",
  ].join("\n");
  const out = resolve(root, options.out);
  await mkdir(out, { recursive: true });
  await writeFile(join(out, mode + ".md"), report);
  await writeFile(
    join(out, mode + ".json"),
    JSON.stringify(
      {
        date,
        mode,
        model,
        temperature,
        promptVersions,
        fixtureDigest,
        results,
        cases,
        ratesUsdPerMillion: prior?.ratesUsdPerMillion ?? [
          env.OPENAI_INPUT_USD_PER_MTOK ?? null,
          env.OPENAI_OUTPUT_USD_PER_MTOK ?? null,
        ],
      },
      null,
      2,
    ) + "\n",
  );
  console.log(report);
} finally {
  if (service?.listening) await stop(service);
  instance?.close();
  if (stub) await stop(stub.server);
  await rm(dir, { recursive: true, force: true });
}
