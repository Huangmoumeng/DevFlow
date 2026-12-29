import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { root } from "../server/config.ts";
import { grade } from "./scoring.ts";
import { setImmediate as yieldLoop } from "node:timers/promises";
import { join, resolve } from "node:path";
import { homedir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { modelReader } from "../server/models.ts";
import { execute, modelAgent, type Agent } from "../server/engine.ts";
import { soloAgent } from "./solo.ts";
import { ExecutionFailure } from "../server/failures.ts";
import { workflowBudget, type Reserve } from "../server/budget.ts";
import { verifyProject } from "../server/verification.ts";
import { assembleProject } from "../shared/project-files.ts";
import { supportsThinkingSwitch } from "../shared/tokens.ts";
import { runEventSchema, type RunEvent } from "../shared/flow.ts";
import {
  baseline,
  provenance,
  hash,
  suite,
  BenchError,
  type Case,
  presetFor,
  variantSchema,
  type Variant,
} from "./suite.ts";
import {
  account,
  now,
  openExperiment,
  type Job,
  type Config,
  type Store,
  type Mode,
  type Charge,
} from "./store.ts";

export type Options = {
  mode: Mode;
  model?: string;
  selection?: string;
  repeat?: number;
  budget?: number;
  resume?: string;
  verify?: boolean;
  variant?: Variant;
  solo?: boolean;
  dataDir?: string;
  stopAfter?: number;
  signal?: AbortSignal;
  log?: (s: string) => void;
};
export const defaultDir = () =>
  resolve(
    process.env.DEVFLOW_DATA_DIR ||
      join(
        process.env.LOCALAPPDATA ||
          process.env.XDG_DATA_HOME ||
          join(homedir(), ".local", "share"),
        "DevFlow",
        "data",
      ),
  );

function profile(mode: Mode, dir: string, name?: string) {
  if (mode === "stub") {
    if (name && name !== "stub")
      throw new BenchError("stub 模式仅支持内置 stub");
    return { model: "stub-v2", profileHash: undefined, env: undefined };
  }
  if (!name) throw new BenchError("live 必须显式指定 --model 和 --budget");
  const db = new DatabaseSync(join(dir, "devflow.sqlite"), { readOnly: true });
  try {
    const models = modelReader(db, dir);
    const matches = models.all().filter((m) => m.name === name);
    if (matches.length !== 1) throw new BenchError("未找到唯一匹配的模型配置");
    const p = matches[0],
      env = models.resolveModel(p.id, {});
    if (!env?.OPENAI_API_KEY || p.model.includes(env.OPENAI_API_KEY))
      throw new BenchError("无效的本地模型配置");
    return {
      model: p.model,
      profileHash: hash([p.id, p.model, p.baseUrl, p.maxOutputTokens]),
      env: { ...env, OPENAI_TEMPERATURE: String(baseline.temperature) },
    };
  } finally {
    db.close();
  }
}

export function fixtureFiles(id: string) {
  if (!/^B0[1-5]$/.test(id)) throw new BenchError("未知验收需求");
  return ["support", id].map((name) => ({
    path: "backend/src/" + (name === id ? "index" : name) + ".ts",
    content: readFileSync(
      join(root, "benchmark", "fixtures", name + ".ts"),
      "utf8",
    ).replaceAll("\r\n", "\n"),
  }));
}
function stub(item: Case, reserve: Reserve, variant?: Variant): Agent {
  return async (step, task, upstream, signal, metric, context) => {
    await yieldLoop();
    signal.throwIfAborted();
    const label = JSON.stringify(item.id + " · " + item.name + " · stub");
    const fault = variant?.fixture === "frontend-error" && context?.round === 1;
    // With verification enabled the real compiler stops the first review.
    // Without it the deterministic reviewer exercises the same feedback edge.
    const reject = fault && !item.flow.execution?.verifyProject;
    const output =
      step.role === "condition"
        ? JSON.stringify({
            passed: !reject,
            feedback: reject ? "修复前端 TS2322" : "仅验证评测流程",
            targets: reject
              ? [item.flow.steps.find((s) => s.role === "web")!.id]
              : [],
          })
        : step.format === "files"
          ? JSON.stringify({
              summary: "固定回归样例，仅供沙箱测试",
              files:
                step.role === "web"
                  ? [
                      {
                        path: "frontend/src/App.tsx",
                        content:
                          (fault ? 'const broken: number = "wrong";\n' : "") +
                          "export default function App(){return <main>{" +
                          label +
                          "}</main>}\n",
                      },
                    ]
                  : fixtureFiles(item.id),
            })
          : "stub 为固定回归样例，业务评分以独立验收结果为准";
    const body = JSON.stringify({
      task,
      prompt: step.prompt,
      upstream,
      // Real timings vary by machine and must not affect simulated charges.
      context: context?.verification
        ? {
            ...context,
            verification: {
              checks: context.verification.checks.map(({ stage, error }) => ({
                stage,
                error,
              })),
            },
          }
        : context,
    });
    const tokens = (s: string) => Math.ceil(Buffer.byteLength(s) / 4);
    const m = metric!;
    m.model = "stub-v2";
    if (variant) m.thinkingEffort = item.flow.execution?.thinkingEffort;
    m.maxOutputTokens = step.maxOutputTokens!;
    const settle = reserve(step.id, m, body, m.maxOutputTokens);
    m.usage = { input: tokens(body), output: tokens(output) };
    settle();
    return output;
  };
}

// Dispatches are persisted before I/O and settled only with valid provider usage.
// Uncertain requests remain reserved after a crash, including retries.
export function ledger(
  rates: Parameters<typeof workflowBudget>[0],
  prior: number,
  job: Job,
  persist: () => void,
): Reserve {
  const reserve = workflowBudget(rates, prior);
  return (id, m, body, max) => {
    const before = m.budgetCny ?? 0;
    const settle = reserve(id, m, body, max);
    const charge: Charge = {
      nodeId: id,
      at: now(),
      maxOutputTokens: max,
      reserved: m.budgetCny! - before,
    };
    job.charges.push(charge);
    persist();
    return () => {
      if (charge.settled !== undefined || !m.usage) return;
      settle();
      Object.assign(charge, {
        settled: m.budgetCny! - before,
        input: m.usage.input,
        output: m.usage.output,
        cached: m.cachedInputTokens ?? 0,
      });
      persist();
    };
  };
}

async function trial(
  store: Store,
  config: Config,
  job: Job,
  item: Case,
  prior: number,
  env: NodeJS.ProcessEnv | undefined,
  signal: AbortSignal,
  log: (s: string) => void,
  solo: boolean,
) {
  const began = performance.now(),
    previous = job.durationMs;
  job.status = "running";
  job.started ??= now();
  job.attempts++;
  delete job.error;
  let closed = false;
  function persist() {
    if (closed) throw new ExecutionFailure("checkpoint_failed");
    job.updated = now();
    job.durationMs = previous + Math.round(performance.now() - began);
    try {
      store.save(job);
    } catch {
      throw new ExecutionFailure("checkpoint_failed");
    }
  }
  persist();
  const rates = {
    ...config.preset.ratesCnyPerMillion,
    limit: config.budgets.at(-1)!.limit,
  };
  const reserve = ledger(rates, prior, job, persist);
  const flow = item.flow;
  // 单次调用对照臂只有一次生成机会，不进入返工循环。
  if (solo)
    for (const step of flow.steps)
      if (step.role === "condition") step.maxRevisions = 0;
  const agent = env
    ? solo
      ? soloAgent(env, { ...flow.execution, reserve })
      : modelAgent(env, undefined, undefined, { ...flow.execution, reserve })
    : stub(item, reserve, config.variant);
  const emit = (event: RunEvent) => {
    if (closed) return;
    if (
      env?.OPENAI_API_KEY &&
      JSON.stringify(event).includes(env.OPENAI_API_KEY)
    )
      throw new ExecutionFailure("invalid_output");
    job.events.push(runEventSchema.parse(event));
    persist();
    if (event.type === "done")
      log(item.id + " #" + job.repeat + " " + event.id + " done");
  };
  const run = () =>
    execute(
      flow,
      (step, ...args) =>
        step.format === "contract"
          ? Promise.resolve(JSON.stringify(item.contract))
          : agent(step, ...args),
      emit,
      signal,
      (m) => {
        if (!closed && m.requests) {
          job.metrics.push(m);
          persist();
        }
      },
      [...job.events],
      (s) => s.format !== "contract",
      flow.execution?.verifyProject
        ? async (files, signal) => {
            const { business, ...verification } = await verifyProject(
              files,
              signal,
              item.id,
            );
            // Keep the independent assessment out of review prompts and repair feedback.
            if (verification.checks.some((c) => c.error)) delete job.business;
            else {
              try {
                job.business = grade(item.id, business);
              } catch {
                throw new ExecutionFailure("verification_unavailable");
              }
            }
            return verification;
          }
        : undefined,
      config.variant?.rework === "full" ? "full" : "targeted",
    );
  try {
    // The contract is a versioned input, not an additional model prediction.
    if (!["pause", "finish"].includes(job.events.at(-1)?.type ?? ""))
      await run();
    if (job.events.at(-1)?.type === "pause") {
      signal.throwIfAborted();
      const gate = job.events.at(-1)!;
      if (
        gate.id !== "n7" ||
        hash(job.events.find((e) => e.contract)?.contract) !==
          hash(item.contract)
      )
        throw new ExecutionFailure("invalid_output");
      emit({
        type: "done",
        id: gate.id,
        text: "固定契约已校验",
        contract: item.contract,
        approval: {
          at: Date.now(),
          choice: "approve",
          comment: "使用基准固定契约",
        },
      });
      await run();
    }
    const output = assembleProject(flow, job.events, job.runId);
    const files = Object.entries(output.contents)
      .filter(([p]) => p !== "manifest.json")
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    job.artifact = {
      sha256: hash(files),
      digests: Object.fromEntries(files.map(([p, body]) => [p, hash(body)])),
      files: files.length,
      review: env ? (output.accepted ? "passed" : "failed") : "stub",
      execution: output.execution,
    };
    job.status = "completed";
  } catch (e) {
    const code = e instanceof ExecutionFailure ? e.code : "execution_failed";
    if (code === "checkpoint_failed")
      throw new BenchError("实验写入失败，已停止");
    job.error = signal.aborted ? "interrupted" : code;
    job.status =
      signal.aborted ||
      code === "wsl_unavailable" ||
      code === "verification_unavailable" ||
      code === "verification_timeout"
        ? "paused"
        : code === "budget_exceeded"
          ? "budget_exceeded"
          : "failed";
  } finally {
    closed = true;
  }
  store.save({
    ...job,
    updated: now(),
    durationMs: previous + Math.round(performance.now() - began),
  });
}

export async function benchmark(o: Options) {
  const dir = resolve(o.dataDir ?? defaultDir());
  if (o.resume === "") throw new BenchError("请提供实验 ID");
  const id = o.resume ?? randomUUID();
  const log = o.log ?? (() => {});
  if (o.mode !== "stub" && o.mode !== "live")
    throw new BenchError("模式必须是 stub 或 live");
  if (o.mode === "live" && (!o.model || (!o.resume && !o.budget)))
    throw new BenchError("真实实验必须指定模型配置名和费用上限");
  if (
    o.resume &&
    (o.selection !== undefined ||
      o.repeat !== undefined ||
      o.verify !== undefined ||
      o.variant !== undefined ||
      o.solo !== undefined)
  )
    throw new BenchError("续跑不能改变需求、次数或验证模式");
  for (const n of [o.repeat, o.stopAfter])
    if (n !== undefined && (!Number.isSafeInteger(n) || n < 1))
      throw new BenchError("次数应为正整数");
  if (o.budget !== undefined && (!Number.isFinite(o.budget) || o.budget <= 0))
    throw new BenchError("预算应为正数");
  const variant = variantSchema.optional().parse(o.variant);
  const preset = presetFor(variant);
  const fresh = o.resume ? undefined : suite(o.selection, o.verify, preset);
  const environment = provenance();
  const model = profile(o.mode, dir, o.model);
  if (
    variant &&
    o.mode === "live" &&
    (variant.fixture !== "clean" || !supportsThinkingSwitch(model.model))
  )
    throw new BenchError(
      "live 对照要求支持思考强度的模型，且禁止注入 stub 故障",
    );
  const store = openExperiment(join(dir, "benchmarks"), id, !o.resume);
  try {
    if (fresh)
      store.init({
        version: 1,
        experimentId: id,
        mode: o.mode,
        model: model.model,
        profileHash: model.profileHash,
        created: now(),
        ownerId: process.env.DEVFLOW_AUTH_USER?.trim() || "local",
        environment,
        preset,
        ...(variant && { variant, variantHash: hash({ baseline, variant }) }),
        ...(o.solo && { solo: true }),
        cases: fresh,
        repeat: o.repeat ?? 1,
        budgets: [{ at: now(), limit: o.budget ?? 5 }],
      });
    const c = store.config();
    if (
      c.experimentId !== id ||
      c.version !== 1 ||
      c.mode !== o.mode ||
      c.profileHash !== model.profileHash ||
      c.model !== model.model
    )
      throw new BenchError("恢复时须显式使用原模式和相同模型配置");
    if (o.resume) {
      const restored = variantSchema.optional().parse(c.variant);
      const expected = presetFor(restored);
      const current = suite(
        c.cases.map((v) => v.id).join(","),
        c.cases[0].flow.execution?.verifyProject,
        expected,
      );
      if (
        hash(current) !== hash(c.cases) ||
        hash(c.preset) !== hash(expected) ||
        c.variantHash !==
          (restored ? hash({ baseline, variant: restored }) : undefined) ||
        c.environment.sourceHash !== environment.sourceHash ||
        c.environment.lockHash !== environment.lockHash ||
        c.environment.node !== environment.node
      )
        throw new BenchError(
          "代码、依赖、Node 版本或基准已改变，请在原环境续跑或新建实验",
        );
      if (o.budget !== undefined && o.budget !== c.budgets.at(-1)!.limit) {
        if (o.budget < c.budgets.at(-1)!.limit)
          throw new BenchError("续跑只能提高总预算");
        c.budgets.push({ at: now(), limit: o.budget });
        store.updateConfig(c);
      }
    }
    log(
      "experimentId " +
        id +
        " · " +
        c.mode +
        " · " +
        c.cases.map((x) => x.id).join(",") +
        " × " +
        c.repeat,
    );
    const signal = o.signal ?? new AbortController().signal;
    const solo = o.resume ? Boolean(c.solo) : Boolean(o.solo);
    const ids = store.ids();
    let spent = store.export().occupiedCny,
      started = 0;
    for (const runId of ids) {
      if (signal.aborted || started === o.stopAfter) break;
      const job = store.get(runId);
      if (job.status === "completed" || job.status === "failed") continue;
      started++;
      const old = account(job.charges).occupiedCny;
      await trial(
        store,
        c,
        job,
        c.cases.find((x) => x.id === job.caseId)!,
        spent,
        model.env,
        signal,
        log,
        solo,
      );
      spent += account(job.charges).occupiedCny - old;
      log(
        job.caseId +
          " #" +
          job.repeat +
          " " +
          job.status +
          " " +
          (job.error ?? ""),
      );
      if (job.status === "budget_exceeded" || job.status === "paused") break;
      await yieldLoop();
    }
    return store.export();
  } finally {
    store.close();
  }
}
