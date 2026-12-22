import { parseArgs } from "node:util";
import { budgetMatrix } from "../benchmark/matrix.ts";
import { BenchError } from "../benchmark/suite.ts";

const usage = `npm run bench:matrix -- [--budget 0.2,0.6,2] [--case all|B05] [--repeat 1] [--verify] [--holdout]
默认使用 stub，不加载 .env，不调用网络模型。每个预算档位都是独立实验。`;
const { values: v } = parseArgs({
  options: {
    help: { type: "boolean" },
    budget: { type: "string" },
    case: { type: "string" },
    repeat: { type: "string" },
    mode: { type: "string" },
    model: { type: "string" },
    verify: { type: "boolean" },
    holdout: { type: "boolean" },
  },
});
if (v.help) console.log(usage);
else {
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  try {
    if (v.holdout && v.case)
      throw new BenchError("--holdout 不能和 --case 同时使用");
    const budgets = (v.budget ?? "0.2,0.6,2").split(",").map(Number);
    const result = await budgetMatrix({
      mode: v.mode ?? "stub",
      model: v.model,
      selection: v.holdout ? "B05" : (v.case ?? "all"),
      holdout: !!v.holdout,
      repeat: v.repeat === undefined ? 1 : Number(v.repeat),
      verify: v.verify,
      budgets,
      signal: controller.signal,
      log: console.log,
    });
    console.log("矩阵报告 · " + result.folder + "/report.md");
    console.log(JSON.stringify(result.results, null, 2));
    if (controller.signal.aborted) process.exitCode = 130;
  } catch (error) {
    console.error(
      error instanceof BenchError ? error.message : "矩阵评测未完成",
    );
    process.exitCode = 1;
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}
