import { parseArgs } from "node:util";
import { compare } from "../benchmark/compare.ts";
import { BenchError } from "../benchmark/suite.ts";

const usage = `npm run bench:compare -- [--axis all|budget|thinking|rework] [--case B01,B02] [--repeat 1] [--budget 0.2,2] [--verify]
默认只跑 B01 的 stub。预算为每个独立实验的上限，思考与返工使用最高档。
真实模式必须显式给出 --mode live --model <profile> --budget <档位> --verify，会产生多组费用。`;
const controller = new AbortController();
const stop = () => controller.abort();
try {
  const s = {type:"string"}, b = {type:"boolean"};
  const {values:v} = parseArgs({options:{
    help:b, mode:s, model:s, axis:s, budget:s, case:s, repeat:s, verify:b
  }});
  if(v.help) console.log(usage);
  else {
    process.on("SIGINT",stop);
    process.on("SIGTERM",stop);
    const report=await compare({
      mode:v.mode ?? "stub", model:v.model, axis:v.axis,
      selection:v.case, repeat:v.repeat===undefined? undefined:Number(v.repeat),
      budgets:v.budget?.split(",").map(Number), verify:v.verify,
      signal:controller.signal, log:console.log,
    });
    console.log(report.markdown);
    console.log("对照报告 · "+report.folder);
    if(controller.signal.aborted) process.exitCode=130;
    else if(report.rows.some(r=>r.paused || r.failed)) process.exitCode=2;
  }
} catch(error) {
  console.error(error instanceof BenchError ? error.message : "对照实验未完成，使用 --help 查看参数。");
  process.exitCode=controller.signal.aborted?130:1;
} finally {
  process.off("SIGINT",stop);
  process.off("SIGTERM",stop);
}
