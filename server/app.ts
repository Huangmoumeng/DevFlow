import { reviewSchema } from "../shared/repository.ts";
import { patchRequestSchema } from "../shared/patch.ts";
import { PatchError, proposePatch } from "./patch.ts";
import { indexSources, type Repository } from "./repository.ts";
import express, { type ErrorRequestHandler, type Response } from "express";
import { openStore } from "./store.ts";
import { compatible, manifestHash } from "./checkpoints.ts";
import { callHash } from "./tools.ts";
import { modelsRouter } from "./models.ts";
import {
  acknowledgement,
  attemptQuery,
  RunStream,
  sequence,
} from "./streams.ts";
import { join, resolve } from "node:path";
import { root } from "./config.ts";
import { classifyFailure, ExecutionFailure } from "./failures.ts";
import { summarizeMetrics, type NodeMetric } from "../shared/metrics.ts";

import {
  flowSchema,
  persistedProgress,
  reusable,
  executionMode,
  defaultModeChanged,
  usesModel,
  type Flow,
  resumeSchema,
  forkSchema,
  forkPrefix,
  approvalSchema,
  pendingApproval,
  canResume,
  failedModelStep,
  resumedOutput,
  cancelSchema,
  cursorSchema,
  validateGraph,
  type Run,
  type RunEvent,
  type RunTerminal,
} from "../shared/flow.ts";
import { demoAgent, execute, modelAgent } from "./engine.ts";
import { supportsThinkingSwitch } from "../shared/tokens.ts";
import { callTimeoutMs } from "../shared/execution.ts";
import { executionClock } from "./execution-clock.ts";
import { verifyProject } from "./verification.ts";
import { existsSync as hasFile, readFileSync } from "node:fs";
import { workflowBudget } from "./budget.ts";
import { benchmarkDataDir, createBenchmarkCenter } from "./benchmark-center.ts";
import { benchmarkKindSchema } from "../shared/benchmark-center.ts";
import { createAuth } from "./auth.ts";
import { ownerMetrics, type AttemptResult } from "./observability.ts";

export function createApp(env: NodeJS.ProcessEnv = process.env) {
  const folder = resolve(root, env.DEVFLOW_DATA_DIR || ".data");
  const verificationAvailable =
    env.DEVFLOW_VERIFY === "1" ||
    (!env.DEVFLOW_VERIFY && hasFile(resolve(folder, "verify-v1.enabled")));
  const store = openStore(folder);
  const auth = createAuth(store.database, env);
  const ownerId = (req?: express.Request) =>
    auth.enabled ? (req?.authUser?.id ?? auth.user.id) : undefined;
  if (auth.enabled) {
    store.models.migrateLegacy(auth.user.id);
    store.migrateDraft(auth.user.id);
    store.migrateRuns(auth.user.id);
  }
  let version = "unknown";
  try {
    version = JSON.parse(
      readFileSync(join(root, "package.json"), "utf8"),
    ).version;
  } catch {
    // A dist-only copy can run without package metadata.
  }
  const benchmarkCenter = createBenchmarkCenter(
    env.DEVFLOW_DATA_DIR?.trim() ? folder : benchmarkDataDir(env),
    undefined,
  );
  const mode = env.OPENAI_API_KEY?.trim() ? "model" : "demo";
  function missingProfile(
    flow: Flow,
    completed: RunEvent[] = [],
    userId?: string,
  ) {
    const available = new Set(store.models.all(userId).map((p) => p.id));
    return flow.steps.some(
      (s) =>
        s.modelId &&
        !available.has(s.modelId) &&
        !reusable(flow, s.id, completed),
    );
  }
  const missing = { error: "节点引用的模型已删除，请重新选择模型后运行" };
  const app = express();
  const byOwner = new Map<string, ReturnType<typeof ownerMetrics>>();
  function metricsFor(req: express.Request) {
    const id = ownerId(req) ?? "local";
    let metrics = byOwner.get(id);
    if (!metrics) {
      metrics = ownerMetrics(env.DEVFLOW_LOG_RUNS === "1");
      byOwner.set(id, metrics);
    }
    return metrics;
  }
  function busy(res: Response) {
    metricsFor(res.req).busy();
    return res.status(409).json({ error: "已有工作流在运行" });
  }

  app.use("/api", (req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    const host = req.hostname;
    if (!["127.0.0.1", "localhost", "[::1]"].includes(host))
      return res.status(403).json({ error: "请求来源或内容类型不受支持" });
    if (
      req.method !== "GET" &&
      (!req.is("application/json") ||
        req.get("sec-fetch-site") === "cross-site")
    )
      return res.status(403).json({ error: "请求来源或内容类型不受支持" });
    next();
  });
  app.use("/api", express.json({ limit: "256kb" }));
  app.get("/api/auth/me", (req, res) => {
    const user = auth.current(req);
    if (!user) return res.status(401).json({ error: "请先登录" });
    res.json({ authenticated: true, user });
  });
  app.post("/api/auth/login", (req, res) => auth.login(req, res));
  app.post("/api/auth/logout", (req, res) => auth.logout(req, res));
  app.use("/api", (req, res, next) => {
    if (req.path === "/health" || req.path.startsWith("/auth/")) return next();
    return auth.requireUser(req, res, next);
  });
  app.get("/api/health", (_, res) => {
    try {
      store.draft(auth.enabled ? auth.user.id : "local");
      return res.json({
        status: "ok",
        version,
        mode,
        database: "ok",
        verification: verificationAvailable ? "enabled" : "disabled",
        uptimeSec: Math.floor(process.uptime()),
      });
    } catch {
      return res.status(503).json({
        status: "degraded",
        version,
        mode,
        database: "error",
        verification: verificationAvailable ? "enabled" : "disabled",
        uptimeSec: Math.floor(process.uptime()),
      });
    }
  });
  app.get("/api/metrics", (req, res) => {
    res.json({
      version,
      process: {
        uptimeSec: Math.floor(process.uptime()),
        rssBytes: process.memoryUsage.rss(),
        peakRssBytes: process.resourceUsage().maxRSS * 1024,
      },
      ...metricsFor(req).snapshot(),
    });
  });
  app.use("/api", (req, res, next) => {
    if (!req.path.startsWith("/auth/")) metricsFor(req).observeHttp(res);
    next();
  });
  app.get("/api/flow", (req, res) => {
    res.json({
      flow: store.draft(ownerId(req) ?? "local"),
      mode,
    });
  });
  app.get("/api/benchmarks", (req, res) => {
    res.json(
      createBenchmarkCenter(
        env.DEVFLOW_DATA_DIR?.trim() ? folder : benchmarkDataDir(env),
        ownerId(req),
      ).list(),
    );
  });
  app.get("/api/benchmarks/:kind/:id", (req, res) => {
    const kind = benchmarkKindSchema.safeParse(req.params.kind);
    if (!kind.success)
      return res.status(400).json({ error: "评测记录类型无效" });
    const detail = createBenchmarkCenter(
      env.DEVFLOW_DATA_DIR?.trim() ? folder : benchmarkDataDir(env),
      ownerId(req),
    ).detail(kind.data, req.params.id);
    if (!detail) return res.status(404).json({ error: "评测记录不存在" });
    res.json(detail);
  });
  app.get("/api/runs", (req, res) => {
    const before = cursorSchema.optional().safeParse(req.query.before);
    if (!before.success)
      return res.status(400).json({ error: "历史游标格式错误" });
    const page = store.history(before.data);
    if (!page)
      return res.status(400).json({ error: "历史游标已失效，请重新打开历史" });
    if (page.next) res.setHeader("X-Next-Cursor", page.next);
    res.json(
      auth.enabled
        ? page.runs.filter((run) => owns(run, ownerId(req) ?? "local"))
        : page.runs,
    );
  });
  app.put("/api/flow", (req, res) => {
    const flow = flowSchema.safeParse(req.body);
    if (!flow.success)
      return res
        .status(400)
        .json({ error: "请检查需求、节点配置及连线，至少保留一个节点" });
    try {
      validateGraph(flow.data);
    } catch (e) {
      return res.status(400).json({ error: (e as Error).message });
    }
    if (missingProfile(flow.data, [], ownerId(req)))
      return res.status(409).json(missing);
    store.saveDraft(flow.data, ownerId(req) ?? "local");
    res.json({ saved: true });
  });

  let active: { stream: RunStream; controller: AbortController } | undefined;
  let unsaved: RunStream | undefined;
  let closing = false;
  function owns(run: Run, userId = auth.user.id) {
    // Records from before P3.2 have no owner. The configured account is the
    // migration owner so existing local history remains readable.
    return !auth.enabled || !run.ownerId || run.ownerId === userId;
  }
  function findRun(id: string, userId = auth.user.id) {
    const run =
      active?.stream.run.id === id
        ? active.stream.run
        : unsaved?.run.id === id
          ? unsaved.run
          : store.loadRun(id);
    return run && owns(run, userId) ? run : undefined;
  }
  app.get("/api/runs/active", (req, res) => {
    res.json({
      run:
        active && owns(active.stream.run, ownerId(req) ?? "local")
          ? active.stream.run
          : null,
    });
  });
  app.get("/api/runs/:id", (req, res) => {
    const id = cursorSchema.safeParse(req.params.id);
    if (!id.success) return res.status(400).json({ error: "运行编号无效" });
    const run = findRun(id.data, ownerId(req) ?? "local");
    if (!run) return res.status(404).json({ error: "运行记录不存在" });
    res.json({ run });
  });
  app.get("/api/runs/:id/events", (req, res) => {
    const id = cursorSchema.safeParse(req.params.id);
    const after = sequence
      .optional()
      .safeParse(req.get("Last-Event-ID") ?? req.query.afterSeq);
    const attempt = attemptQuery.optional().safeParse(req.query.attempt);
    if (!id.success || !after.success || !attempt.success)
      return res
        .status(400)
        .json({ error: "运行编号、执行次数或事件序号无效" });
    const run = findRun(id.data, ownerId(req) ?? "local");
    if (!run) return res.status(404).json({ error: "运行记录不存在" });
    const latest = run.checkpoint?.attempt ?? 1;
    if (attempt.data && attempt.data > latest)
      return res.status(404).json({ error: "指定的执行次数不存在" });
    const stream =
      [active?.stream, unsaved].find(
        (s) => s?.run === run && s.attempt === (attempt.data ?? latest),
      ) ?? new RunStream(run, attempt.data);
    return stream.subscribe(res, after.data);
  });
  app.post("/api/runs/:id/cancel", (req, res) => {
    const id = cursorSchema.safeParse(req.params.id);
    const input = cancelSchema.safeParse(req.body ?? {});
    if (!id.success || !input.success)
      return res.status(400).json({ error: "取消参数无效" });
    if (!findRun(id.data, ownerId(req) ?? "local"))
      return res.status(404).json({ error: "运行记录不存在" });
    if (
      !active ||
      active.stream.run.id !== id.data ||
      (input.data.attempt !== undefined &&
        input.data.attempt !== active.stream.attempt)
    )
      return res.status(409).json({ error: "本次执行已结束，请查看运行历史" });
    active.controller.abort();
    res.status(202).json({ cancelling: true });
  });
  let suggesting = false;
  app.use(
    "/api/models",
    modelsRouter(
      store.models,
      env,
      store.draft,
      () => !!active || suggesting,
      verificationAvailable,
      ownerId,
    ),
  );
  app.post("/api/runs/:id/patch", async (req, res) => {
    const id = cursorSchema.safeParse(req.params.id);
    const input = patchRequestSchema.safeParse(req.body);
    if (!id.success || !input.success)
      return res
        .status(400)
        .json({ error: "请检查引用、文件和替换文本（最多 100 行、12 KiB）" });
    const run = findRun(id.data, ownerId(req) ?? "local");
    if (!run) return res.status(404).json({ error: "没有已保存的运行记录" });
    const step = run.flow.steps.find((s) => s.id === input.data.nodeId);
    if (!step) return res.status(404).json({ error: "未找到对应的审查节点" });
    const outbound =
      input.data.kind === "suggest" &&
      usesModel(step, run.defaultMode ?? run.mode);
    if (outbound && suggesting)
      return res.status(409).json({ error: "已有补丁建议在生成，请稍后再试" });
    if (outbound) suggesting = true;
    const controller = new AbortController();
    res.once("close", () => controller.abort());
    try {
      const config =
        outbound && step.modelId
          ? store.models.resolveModel(
              step.modelId,
              env,
              run.ownerId ?? ownerId(req),
            )
          : env;
      if (!config) return res.status(409).json(missing);
      const result = await proposePatch(
        run,
        input.data,
        config,
        controller.signal,
      );
      if (!res.destroyed) res.json(result);
    } catch (error) {
      if (res.destroyed) return;
      if (error instanceof PatchError)
        return res.status(error.status).json({ error: error.message });
      if (error instanceof ExecutionFailure) {
        console.error(
          JSON.stringify({
            level: "error",
            event: "patch.model_failed",
            runId: run.id,
            nodeId: input.data.nodeId,
            code: error.code,
          }),
        );
        return res
          .status(error.code === "timeout" ? 504 : 502)
          .json({ error: error.message });
      }
      res.status(500).json({ error: "无法验证补丁，请检查原文件和替换内容" });
    } finally {
      if (outbound) suggesting = false;
    }
  });
  app.post("/api/runs", async (req, res) => {
    if (active) return busy(res);
    const parsed = flowSchema.safeParse(req.body);
    if (!parsed.success)
      return res
        .status(400)
        .json({ error: "请填写需求和节点信息，至少保留一个节点" });
    try {
      validateGraph(parsed.data);
    } catch (e) {
      return res.status(400).json({ error: (e as Error).message });
    }
    if (parsed.data.execution?.verifyProject && !verificationAvailable)
      return res
        .status(409)
        .json({ error: "服务端尚未启用隔离验证，请先安装验证环境。" });
    const review = reviewSchema.optional().safeParse(req.body.review);
    if (!review.success)
      return res
        .status(400)
        .json({ error: "请检查审查文件的路径、内容、大小及数量" });
    if (!review.data && parsed.data.steps.some((s) => s.role === "static"))
      return res.status(400).json({ error: "静态检查需要先选择审查文件" });
    if (missingProfile(parsed.data, [], ownerId(req)))
      return res.status(409).json(missing);
    if (
      parsed.data.steps.some((s) => usesModel(s, mode)) &&
      review.data &&
      !review.data.allowModel
    )
      return res
        .status(403)
        .json({ error: "未确认向模型发送选中文件，请刷新后重新确认" });
    const repository = review.data
      ? indexSources(review.data.files)
      : undefined;
    const run: Run = {
      id: crypto.randomUUID(),
      created: Date.now(),
      ownerId: auth.current(req)?.id ?? "local",
      flow: parsed.data,
      mode: executionMode(parsed.data, mode),
      defaultMode: parsed.data.steps.some((s) => s.modelId) ? mode : undefined,
      events: [],
      checkpoint: {
        attempt: 1,
        files: repository?.map(({ path, digest }) => ({ path, digest })),
      },
    };
    return streamRun(res, run, repository);
  });

  app.post("/api/runs/:id/fork", (req, res) => {
    if (active) return busy(res);
    const id = cursorSchema.safeParse(req.params.id);
    const input = forkSchema.safeParse(req.body);
    if (!id.success || !input.success)
      return res.status(400).json({ error: "请指定检查点版本和事件序号" });
    const original = findRun(id.data, ownerId(req) ?? "local");
    if (!original) return res.status(404).json({ error: "运行记录不存在" });
    const { revision, seq, review } = input.data;
    const index = original.checkpoint?.index;
    const events = forkPrefix(original, seq);
    if (
      !events ||
      !index ||
      index.revision !== revision ||
      !compatible(original)
    )
      return res.status(409).json({
        error: "版本已更新或不可复用，请选择首次人工审批前的节点结果",
      });
    if (defaultModeChanged(original, mode))
      return res
        .status(409)
        .json({ error: "请恢复原运行模式后再从该版本运行" });
    if (missingProfile(original.flow, events, ownerId(req)))
      return res.status(409).json(missing);
    const repository = review && indexSources(review.files);
    const files = repository?.map(({ path, digest }) => ({ path, digest }));
    if (manifestHash(files) !== index.sourceHash)
      return res
        .status(409)
        .json({ error: "请按原顺序选择相同版本的审查文件" });
    if (
      review &&
      !review.allowModel &&
      original.flow.steps.some((s) => usesModel(s, mode))
    )
      return res.status(403).json({ error: "请重新确认向模型发送审查文件" });
    const run: Run = {
      id: crypto.randomUUID(),
      created: Date.now(),
      ownerId: auth.current(req)?.id ?? "local",
      flow: original.flow,
      mode: original.mode,
      defaultMode: original.defaultMode,
      events,
      checkpoint: { attempt: 1, base: { runId: original.id, seq }, files },
    };
    return streamRun(res, run, repository);
  });
  app.post(
    ["/api/runs/:id/resume", "/api/runs/:id/approval"],
    async (req, res) => {
      if (active) return busy(res);
      const id = cursorSchema.safeParse(req.params.id);
      const deciding = /\/approval\/?$/i.test(req.path);
      const approval = deciding
        ? approvalSchema.safeParse(req.body)
        : undefined;
      const input = approval ?? resumeSchema.safeParse(req.body ?? {});
      if (!id.success || !input.success)
        return res.status(400).json({
          error: deciding
            ? "审批参数无效，拒绝时请填写原因"
            : "续跑参数无效，请使用原运行记录",
        });
      const run = findRun(id.data, ownerId(req) ?? "local");
      if (unsaved?.run.id === id.data) unsaved = undefined;
      if (!run) return res.status(404).json({ error: "运行记录不存在" });
      const { attempt, review, revision } = input.data;
      const decision = approval?.data;
      const pending = pendingApproval(run);
      if (
        (decision ? pending?.id !== decision.nodeId : !canResume(run)) ||
        !run.checkpoint ||
        (revision !== undefined &&
          revision !== run.checkpoint.index?.revision) ||
        (attempt !== undefined && attempt !== run.checkpoint.attempt)
      )
        return res
          .status(409)
          .json({ error: "记录已更新或无法续跑，请刷新历史" });
      if (!compatible(run))
        return res.status(409).json({
          error: "检查点版本与运行快照不一致，已阻止复用，请重新运行",
        });
      const override =
        "outputOverride" in input.data ? input.data.outputOverride : undefined;
      if (override) {
        if (!attempt || (run.checkpoint.index && revision === undefined))
          return res
            .status(400)
            .json({ error: "调整上限时请提供当前执行次数和检查点版本" });
        const failed = failedModelStep(run);
        if (failed?.id !== override.nodeId)
          return res.status(409).json({ error: "只能调整本次失败的模型节点" });
        if (override.disableThinking) {
          const model = failed.modelId
            ? store.models
                .all(run.ownerId ?? ownerId())
                .find((p) => p.id === failed.modelId)?.model
            : env.OPENAI_MODEL;
          if (!supportsThinkingSwitch(model))
            return res
              .status(400)
              .json({ error: "当前模型不支持 DeepSeek 思考模式开关" });
        }
        if (
          override.conciseFrontend &&
          (failed.role !== "web" ||
            failed.format ||
            run.checkpoint.files?.length)
        )
          return res
            .status(400)
            .json({ error: "仅普通前端开发节点可以精简输出" });
      }
      if (decision) {
        const { nodeId, choice, comment } = decision;
        if (
          decision.contract &&
          !run.flow.links.some(
            (l) =>
              l.target === nodeId &&
              run.events.some(
                (e) => e.id === l.source && e.contract && !e.approval,
              ),
          )
        )
          return res
            .status(400)
            .json({ error: "只能在共享接口契约的直接审批节点修订契约" });
        const source = run.flow.links.find((l) => l.target === nodeId)?.source;
        const call = run.events.findLast(
          (e) => e.id === source && e.type === "done",
        )?.call;
        run.events.push({
          type: "done",
          id: nodeId,
          ...(decision.contract ? { contract: decision.contract } : {}),
          approval: {
            choice,
            comment,
            at: Date.now(),
            callHash: call ? callHash(call) : undefined,
          },
          text:
            (choice === "approve" ? "审批通过" : "审批拒绝") +
            (comment ? " · " + comment : ""),
        });
        if (choice === "reject") {
          // No model or source is needed to decline. Persist the decision and
          // the terminal event atomically before acknowledging this attempt.
          run.checkpoint.attempt++;
          delete run.checkpoint.files;
          run.events.push({ type: "finish" });
          const finish = metricsFor(req).begin(run);
          try {
            store.saveRun(run);
          } catch (error) {
            finish("persistence_failed");
            throw error;
          }
          finish("rejected");
          return new RunStream(run).subscribe(res);
        }
      }
      if (defaultModeChanged(run, mode))
        return res.status(409).json({ error: "请恢复原运行模式后续跑" });
      if (missingProfile(run.flow, run.events, ownerId(req)))
        return res.status(409).json(missing);
      const repository = review && indexSources(review.files);
      const files = run.checkpoint.files;
      if (
        files?.length !== repository?.length ||
        files?.some(
          ({ path, digest }, i) =>
            path !== repository?.[i].path || digest !== repository[i].digest,
        )
      )
        return res
          .status(409)
          .json({ error: "请重新选择与原审查路径、内容和顺序一致的文件" });
      if (
        run.flow.steps.some((s) => usesModel(s, mode)) &&
        review &&
        !review.allowModel
      )
        return res.status(403).json({ error: "请重新确认向模型发送审查文件" });
      run.checkpoint.attempt++;
      if (override)
        (run.checkpoint.outputOverrides ??= []).push({
          ...override,
          attempt: run.checkpoint.attempt,
        });
      return streamRun(res, run, repository);
    },
  );

  async function streamRun(res: Response, run: Run, repository?: Repository) {
    const finish = metricsFor(res.req).begin(run);
    let result: AttemptResult = "checkpoint_failed";
    try {
      store.checkpoint(run);
      result = "execution_failed";
      const stream = new RunStream(run);
      const controller = new AbortController();
      active = { stream, controller };
      stream.subscribe(res);
      // Only the run owns the abort signal. Disconnecting removes a subscriber.
      result = await executeRun(stream, controller, repository);
    } finally {
      active = undefined;
      finish(result);
      if (closing) store.close();
    }
  }

  async function executeRun(
    stream: RunStream,
    controller: AbortController,
    repository?: Repository,
  ): Promise<AttemptResult> {
    const { run } = stream;
    const offset = run.events.length;
    const began = performance.now();
    const priorMs = run.metrics?.durationMs ?? 0;
    const metrics: NodeMetric[] = [...(run.metrics?.nodes ?? [])];
    // A graph error can close the run before a cancelled sibling's promise
    // settles. Snapshot only requests already dispatched; never infer usage.
    const inFlight = new Map<string, () => NodeMetric>();
    const rates = run.flow.execution?.costBudget;
    const measure = () =>
      summarizeMetrics(
        rates
          ? [
              ...metrics,
              ...Array.from(inFlight.values(), (snapshot) => snapshot()).filter(
                (m) => m.requests || m.priorTruncation,
              ),
            ]
          : metrics,
        priorMs + performance.now() - began,
      );
    let collecting = true;
    const callMs = callTimeoutMs(env.OPENAI_TIMEOUT_MS, run.flow.execution);
    const clock = executionClock(
      controller,
      callMs,
      run.flow.execution?.runMinutes,
    );
    function emit(event: RunEvent) {
      if (!collecting) return;
      run.events.push(event);
      if (
        event.type === "start" ||
        event.type === "verified" ||
        event.type === "repair" ||
        persistedProgress(event)
      ) {
        run.metrics = measure();
        try {
          // Commit each sibling independently before a done frame or downstream work.
          store.checkpoint(run);
          if (
            persistedProgress(event) ||
            event.type === "repair" ||
            event.type === "verified"
          )
            clock.progress();
        } catch {
          run.events.pop();
          throw new ExecutionFailure("checkpoint_failed", event.id);
        }
      }
      stream.publish(event);
    }
    let executionError: string | undefined;
    let failureCode: ExecutionFailure["code"] | undefined;
    try {
      const reserve =
        rates &&
        workflowBudget(rates, run.metrics?.budgetCny, () => {
          if (!collecting || controller.signal.aborted)
            throw new ExecutionFailure("cancelled");
          run.metrics = measure();
          store.checkpoint(run);
        });
      const local = demoAgent(repository);
      const staticId = run.flow.steps.find((s) => s.role === "static")?.id;
      const agents = new Map<string, ReturnType<typeof modelAgent>>();
      await execute(
        run.flow,
        (step, task, upstream, signal, measured, context) => {
          if (!usesModel(step, mode))
            return local(step, task, upstream, signal, measured, context);
          const override = resumedOutput(run, step.id);
          // A retry can use different generation options than a sibling on the same model.
          const key = JSON.stringify([
            step.modelId,
            override?.disableThinking,
            override?.conciseFrontend,
          ]);
          let agent = agents.get(key);
          if (!agent) {
            const config = step.modelId
              ? store.models.resolveModel(
                  step.modelId,
                  env,
                  run.ownerId ?? ownerId(),
                )
              : env;
            if (!config)
              throw new ExecutionFailure("execution_failed", step.id);
            agent = modelAgent(config, repository, staticId, {
              ...run.flow.execution,
              ...override,
              ...(override ? { dynamicTokens: false } : {}),
              reserve,
              onRetry: () => clock.progress(),
            });
            agents.set(key, agent);
          }
          if (measured) {
            const started = performance.now();
            inFlight.set(step.id, () => ({
              ...measured,
              nodeId: step.id,
              round:
                context && (context.round > 1 || step.role === "condition")
                  ? context.round
                  : undefined,
              durationMs: performance.now() - started,
              outcome: "error",
            }));
          }
          return agent(
            override
              ? { ...step, maxOutputTokens: override.maxOutputTokens }
              : step,
            task,
            upstream,
            signal,
            measured,
            context,
          );
        },
        emit,
        controller.signal,
        (metric) => {
          inFlight.delete(metric.nodeId);
          if (collecting) metrics.push(metric);
        },
        run.events.slice(0, offset),
        (step) => !repository && usesModel(step, mode),
        verificationAvailable ? verifyProject : undefined,
      );
    } catch (error) {
      const failure = clock.cause
        ? new ExecutionFailure(clock.cause)
        : classifyFailure(error, controller.signal);
      // A graph-wide cancellation may arrive before the node promise rejects.
      const pending = run.events
        .slice(offset)
        .filter(
          (e) =>
            e.type === "start" &&
            !run.events.some(
              (done) =>
                done.type === "done" &&
                done.id === e.id &&
                done.round === e.round,
            ),
        );
      const nodeId =
        failure.nodeId ?? (pending.length === 1 ? pending[0].id : undefined);
      failureCode = failure.code;
      executionError = failure.message;
      if (failure.code === "truncated") {
        const metric = metrics.findLast(
          (n) => n.nodeId === nodeId && n.outcome === "error",
        );
        const label = run.flow.steps.find((s) => s.id === nodeId)?.label;
        if (metric?.maxOutputTokens) {
          const usage = metric.usage
            ? `已输出 ${metric.usage.output} Token${metric.reasoningTokens === undefined ? "" : "（其中推理 " + metric.reasoningTokens + "）"}`
            : "服务商未报告输出用量";
          executionError = `「${label}」触发输出长度上限，${usage}，本次请求上限 ${metric.maxOutputTokens} Token。可在历史中调整上限后续跑。`;
        }
      }
      controller.abort();
      console.error(
        JSON.stringify({
          level: failure.code === "cancelled" ? "info" : "error",
          event: "run.execution_failed",
          runId: run.id,
          nodeId: nodeId ?? null,
          activeNodeIds:
            !nodeId && pending.length ? pending.map((e) => e.id) : undefined,
          code: failure.code,
          mode: run.mode,
        }),
      );
      emit({ type: "error", code: failure.code, nodeId, text: executionError });
    } finally {
      collecting = false;
      clock.stop();
      for (const snapshot of inFlight.values()) {
        const metric = snapshot();
        if (metric.requests || metric.priorTruncation) metrics.push(metric);
      }
      inFlight.clear();
    }
    run.metrics = measure();
    if (run.events.at(-1)?.type === "finish" && run.checkpoint)
      delete run.checkpoint.files;

    let terminal: RunTerminal;
    try {
      store.saveRun(run);
      terminal = acknowledgement(run);
    } catch (error) {
      unsaved = stream;
      const sqlite = error as NodeJS.ErrnoException & { errcode?: number };
      console.error(
        JSON.stringify({
          level: "error",
          event: "run.save_failed",
          runId: run.id,
          code: sqlite.code ?? "UNKNOWN",
          sqliteCode: sqlite.errcode,
        }),
      );
      terminal = {
        type: "failed",
        runId: run.id,
        stage: "persistence",
        text: executionError
          ? executionError + "；运行记录也未能保存"
          : "执行已完成，但运行记录保存失败，请保留当前结果",
      };
    }
    stream.finish(terminal);
    if (terminal.type !== "failed") return terminal.type;
    return terminal.stage === "persistence"
      ? "persistence_failed"
      : (failureCode ?? "execution_failed");
  }
  app.use("/api", (_, res) => res.status(404).json({ error: "接口不存在" }));
  const handleError: ErrorRequestHandler = (error, _req, res, next) => {
    if (res.headersSent) return next(error);
    if (error.type === "entity.parse.failed")
      return res.status(400).json({ error: "请求中的 JSON 格式错误" });
    if (error.status === 413)
      return res.status(413).json({ error: "请求内容超过 256 KB" });
    if (error.status === 415)
      return res.status(415).json({ error: "不支持该请求编码" });
    res
      .status(500)
      .json({ error: "服务端数据读写失败，请检查数据库与数据版本" });
  };
  app.use("/api", handleError);
  app.use(express.static(join(root, "dist", "web")));
  return {
    app,
    mode,
    close() {
      closing = true;
      if (active) active.controller.abort();
      else store.close();
    },
  };
}
