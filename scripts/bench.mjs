import { parseArgs } from "node:util";
import { join } from "node:path";
import { benchmark, defaultDir } from "../benchmark/runner.ts";
import { suite, BenchError } from "../benchmark/suite.ts";
const usage = `npm run bench -- [--case B01,B02|all] [--repeat N] [--budget CNY] [--stop-after N] [--verify]
npm run bench -- --resume <experimentId> [--budget CNY]
npm run bench -- --mode live --model <profile> --budget CNY [--verify] [--solo]
npm run bench -- --list
默认 stub，仅模拟费用，默认不含留出集。--verify 在真实沙箱运行项目并验收业务 API。--solo 改用单次调用对照臂（前后端合并成一次请求）。真实续跑必须再次指定 --mode live 和 --model。`;
async function main() {
  const s = { type: "string" },
    b = { type: "boolean" };
  const { values: v } = parseArgs({
    options: {
      help: b,
      list: b,
      case: s,
      repeat: s,
      mode: s,
      model: s,
      budget: s,
      resume: s,
      verify: b,
      solo: b,
      "stop-after": s,
    },
  });
  if (v.help) return console.log(usage);
  if (v.list) {
    for (const item of suite("all"))
      console.log(
        item.id,
        item.name,
        item.difficulty,
        item.holdout ? "留出" : "开发",
        item.digest.slice(0, 12),
      );
    return;
  }
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  try {
    const summary = await benchmark({
      mode: v.mode ?? "stub",
      model: v.model,
      selection: v.case,
      repeat: v.repeat === undefined ? undefined : Number(v.repeat),
      budget: v.budget === undefined ? undefined : Number(v.budget),
      resume: v.resume,
      verify: v.verify,
      solo: v.solo,
      stopAfter:
        v["stop-after"] === undefined ? undefined : Number(v["stop-after"]),
      signal: controller.signal,
      log: console.log,
    });
    console.log(
      summary.simulated
        ? "stub · Token 与费用均为模拟值，真实费用为 0"
        : "live · 费用为估算值",
    );
    console.log(JSON.stringify(summary, null, 2));
    console.log(
      "评测报告 · " +
        join(defaultDir(), "benchmarks", summary.experimentId, "report.md"),
    );
    if (summary.budgetExceeded)
      console.log(
        "预算不足，尚未发出下一次请求。可使用 --resume 和更高的总预算继续。",
      );
    if (summary.completed + summary.failed < summary.planned)
      console.log(
        "恢复实验 · npm run bench -- --resume " +
          summary.experimentId +
          (summary.mode === "live" ? " --mode live --model <profile>" : ""),
      );
    if (controller.signal.aborted) process.exitCode = 130;
    else if (
      summary.failed ||
      summary.completed < summary.planned ||
      (summary.verify && summary.accepted !== summary.planned)
    )
      process.exitCode = 2;
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}
main().catch((e) => {
  console.error(
    e instanceof BenchError
      ? e.message
      : "评测未完成，请检查参数、数据目录、模型配置或实验记录。使用 --help 查看说明。",
  );
  process.exitCode = 1;
});
