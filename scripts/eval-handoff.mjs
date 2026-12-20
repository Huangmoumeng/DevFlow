// Synthetic checkpoints deliberately omit operational details from the first line.
// Only the planner and the consumer are model calls. Never execute generated code.
import { isDeepStrictEqual, parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { execute, modelAgent } from "../server/engine.ts";

const scenarios = [
  {
    name: "etl",
    role: "custom",
    label: "数据转换",
    task: "第一项确认导入映射和异常数据处理规范。第二项按第一项映射转换下列三行，按输入顺序返回通过的记录和被拒行号。行号从 1 开始。输入 shop,price,ts 分别为 [A,12.30,2026-02-01 00:15]、[B,-1.25,2026-02-01 07:20]、[C,0.07,2026-02-01 08:00]。第二项正文的 JSON 形式为 {rows:[{store,amount,day}],rejected:[行号]}，day 使用 YYYY-MM-DD。",
    fixture:
      "摘要：已确认导入映射和异常处理规范\nshop 原样映射到 store。price 按元输入，换算成整数分存入 amount。负数整行拒绝。ts 为东八区时间，day 为转换到 UTC 后的日期。",
    expected: {
      rows: [
        { store: "A", amount: 1230, day: "2026-01-31" },
        { store: "C", amount: 7, day: "2026-02-01" },
      ],
      rejected: [2],
    },
  },
  {
    name: "queue",
    role: "test",
    label: "异步消费测试",
    task: "第一项确认消息消费幂等策略和重试约定。第二项按其约定依次推导测试结果。输入 (租户,编号,投递次数,处理结果) 为 (A,7,1,成功)、(A,7,2,成功)、(B,7,1,失败)、(B,7,2,失败)、(B,7,3,失败)。第二项正文返回 JSON {actions:[动作字符串]}，顺序与输入一致。",
    fixture:
      "摘要：已定义消费幂等与重试策略\n按租户和编号组合去重，成功写入去重记录并输出 ACK；已成功的重复投递直接输出 SKIP。失败不占用去重键，第 1 次失败输出 WAIT_5S，第 2 次失败输出 WAIT_30S，第 3 次转死信输出 DLQ。",
    expected: { actions: ["ACK", "SKIP", "WAIT_5S", "WAIT_30S", "DLQ"] },
  },
  {
    name: "rollout",
    role: "docs",
    label: "灰度发布手册",
    task: "第一项确认发布止损规则，第二项按这些规则生成值班演练记录。四个窗口依次为 (请求数,错误率百分数) (90,8.0)、(300,2.0)、(260,2.5)、(500,3.2)。第二项正文返回 JSON {states:[每个窗口的状态字符串],owner:最终负责团队代号}。",
    fixture:
      "摘要：已确认灰度发布止损与值班规则\n请求不足 100 时标记 LOW，不计入连续窗口。错误率严格大于 2% 标记 WATCH，连续两个有效窗口超标时第二个改为 REVERT，并交给团队 REL-42。其余有效窗口标记 GO，清零超标计数。",
    expected: { states: ["LOW", "GO", "WATCH", "REVERT"], owner: "REL-42" },
  },
];

function matches(output, expected) {
  const body = output
    .trim()
    .replace(/^摘要[：:][^\r\n]*\r?\n/, "")
    .trim()
    .replace(/^```(?:json)?\s*([\s\S]+?)\s*```$/i, "$1");
  try {
    return isDeepStrictEqual(JSON.parse(body), expected);
  } catch {
    return false;
  }
}

export async function runHandoff(env, report = console.log) {
  const live = !!env;
  const settings = { splitLimit: 2, repairLimit: 0 };
  const model = live ? modelAgent(env, undefined, undefined, settings) : null;
  const results = [];
  for (const scenario of scenarios) {
    const step = {
      id: "nsource",
      label: scenario.label,
      role: scenario.role,
      position: { x: 0, y: 0 },
      split: true,
      maxOutputTokens: 4096,
      prompt:
        "本轮交付两个相互依赖的部分，第二项依赖第一项。规划中仅描述分工，规则来自第一项，不预测参数或结果。第二项交付时第一行写摘要，后续只输出指定 JSON，规则不足的值用 null 表示。",
    };
    const history = [];
    const row = { scenario: scenario.name, plan: false };
    if (live) row.calls = [];
    for (const variant of ["summary", "body"]) {
      const flow = {
        task: scenario.task,
        steps: [step],
        links: [],
        execution: {
          ...settings,
          handoffChars: variant === "body" ? 12000 : 0,
        },
      };
      let seen = false;
      const events = [];
      const agent = async (s, t, u, signal, metrics, ctx) => {
        const split = ctx.split;
        if (split.phase === "part" && split.index === 0)
          return scenario.fixture;
        if (split.phase === "part")
          seen = !!split.dependencies?.some(
            (e) => e.complete && e.passages[0] === scenario.fixture,
          );
        if (model) return model(s, t, u, signal, metrics, ctx);
        if (split.phase === "plan")
          return JSON.stringify({
            tasks: [
              { title: "确认规则", scope: "读取规则", dependsOn: [] },
              { title: "应用规则", scope: "计算结果", dependsOn: [1] },
            ],
          });
        return (
          "摘要：已计算\n" + JSON.stringify(seen ? scenario.expected : null)
        );
      };
      const controller = new AbortController();
      try {
        await execute(
          flow,
          agent,
          (e) => {
            events.push(e);
            if (e.split?.phase === "plan") {
              row.plan =
                e.split.plan.tasks.length === 2 &&
                isDeepStrictEqual(e.split.plan.tasks[1].dependsOn, [1]);
              if (!row.plan) controller.abort();
            }
          },
          controller.signal,
          (metric) => {
            if (live && metric.requests)
              row.calls.push({
                stage: metric.splitStage === "plan" ? "plan" : variant,
                requests: metric.requests,
                durationMs: Math.round(metric.durationMs),
                usage: metric.usage,
                reasoningTokens: metric.reasoningTokens,
              });
          },
          history,
          () => true,
        );
        const part = events.find(
          (e) => e.split?.phase === "part" && e.split.index === 1,
        );
        row[variant] = {
          received: seen,
          match: !!part && matches(part.split.output, scenario.expected),
        };
      } catch {
        row[variant] = { error: true };
      }
      if (variant === "summary") {
        if (!row.plan || !events.some((e) => e.split?.index === 0)) break;
        history.push(
          ...events.filter(
            (e) => e.split?.phase === "plan" || e.split?.index === 0,
          ),
        );
      }
    }
    results.push(row);
    report(row);
  }
  return results;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const {
    values: { live },
  } = parseArgs({ options: { live: { type: "boolean" } } });
  if (live && (!process.env.OPENAI_MODEL || !process.env.OPENAI_API_KEY))
    throw Error("live 需要 OPENAI_MODEL 和 OPENAI_API_KEY");
  console.log(live ? "live · 真实模型" : "stub · 仅校验传递与计分");
  const results = await runHandoff(live ? process.env : undefined, (r) =>
    console.log(JSON.stringify(r)),
  );
  if (
    !results.every(
      (r) =>
        r.plan &&
        r.summary?.received === false &&
        (live || r.summary.match === false) &&
        r.body?.received &&
        r.body.match,
    )
  )
    process.exitCode = 1;
}
