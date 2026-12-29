import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { homedir } from "node:os";

// 对照臂汇总：npm run bench:ablation -- <实验ID> <实验ID>
// 两个参数依次为「编排臂」和「单次调用对照臂」，只读实验产物，不写仓库。
const dir = resolve(
  process.env.DEVFLOW_DATA_DIR ||
    join(
      process.env.LOCALAPPDATA ||
        process.env.XDG_DATA_HOME ||
        join(homedir(), ".local", "share"),
      "DevFlow",
      "data",
    ),
  "benchmarks",
);
const ids = process.argv.slice(2).filter((a) => !a.startsWith("--"));
if (ids.length !== 2) {
  console.error("用法: npm run bench:ablation -- <编排臂实验ID> <对照臂实验ID>");
  process.exit(1);
}
const num = (x) => (typeof x === "number" ? x : 0);
const cny = (x) => "¥" + num(x).toFixed(6);
function load(id) {
  const folder = join(dir, id);
  const config = JSON.parse(readFileSync(join(folder, "config.json"), "utf8"));
  const rows = readFileSync(join(folder, "results.jsonl"), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  return { id, config, rows };
}
function line(r) {
  const business = r.business
    ? `${r.business.passed}/${r.business.total}`
    : "未验收";
  const failed = r.business
    ? Object.entries(r.business.results)
        .filter(([, v]) => v !== "pass")
        .map(([k, v]) => `${k}:${v}`)
    : [];
  return [
    r.repeat,
    r.status,
    r.artifact?.execution ?? "-",
    business,
    String(r.requests),
    String(num(r.inputTokens)),
    String(num(r.outputTokens)),
    cny(r.estimatedCny),
    (r.durationMs / 1000).toFixed(0) + "s",
    failed.join(" "),
  ];
}
const header = [
  "次数",
  "状态",
  "运行",
  "业务",
  "请求",
  "输入",
  "输出",
  "费用",
  "耗时",
  "未通过项",
];
for (const arm of ids.map(load)) {
  const final = arm.rows.filter(
    (r) => r.status === "completed" || r.status === "failed",
  );
  const running = final.filter((r) => r.artifact?.execution === "passed");
  const accepted = running.filter((r) => r.business?.accepted).length;
  const groups = running.reduce((n, r) => n + num(r.business?.passed), 0);
  const total = running.reduce((n, r) => n + num(r.business?.total), 0);
  const sum = (k) => arm.rows.reduce((n, r) => n + num(r[k]), 0);
  console.log(
    `\n## ${arm.config.solo ? "单次调用" : "编排"} · ${arm.config.cases.map((c) => c.id).join(",")} × ${arm.config.repeat} · ${arm.config.model}`,
  );
  console.log(
    [
      "实验ID", arm.id,
      "运行通过", running.length + "/" + final.length,
      "业务通过", accepted + "/" + final.length,
      "评分项", groups + "/" + total,
      "请求数", sum("requests"),
      "输入", sum("inputTokens"),
      "输出", sum("outputTokens"),
      "费用", cny(sum("estimatedCny")),
    ].join(" · "),
  );
  console.log(header.join("\t"));
  for (const r of arm.rows) console.log(line(r).join("\t"));
}
