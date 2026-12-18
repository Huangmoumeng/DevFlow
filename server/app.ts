import { reviewSchema } from "../shared/repository.ts";
import { indexSources } from "./repository.ts";
import express, { type ErrorRequestHandler } from "express";
import { openStore } from "./store.ts";
import { join, resolve } from "node:path";
import { root } from "./config.ts";
import { classifyFailure } from "./failures.ts";
import { summarizeMetrics, type NodeMetric } from "../shared/metrics.ts";

import {
  flowSchema,
  cursorSchema,
  validateGraph,
  type Run,
  type RunEvent,
  type RunStreamEvent,
  type RunTerminal,
} from "../shared/flow.ts";
import { demoAgent, execute, modelAgent } from "./engine.ts";

export function createApp(env: NodeJS.ProcessEnv = process.env) {
  const folder = resolve(root, env.DEVFLOW_DATA_DIR || ".data");
  const store = openStore(folder);
  const mode = env.OPENAI_API_KEY?.trim() ? "model" : "demo";
  const app = express();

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
  app.get("/api/flow", (_, res) => {
    res.json({ flow: store.draft(), mode });
  });
  app.get("/api/runs", (req, res) => {
    const before = cursorSchema.optional().safeParse(req.query.before);
    if (!before.success)
      return res.status(400).json({ error: "历史游标格式错误" });
    const page = store.history(before.data);
    if (!page)
      return res.status(400).json({ error: "历史游标已失效，请重新打开历史" });
    if (page.next) res.setHeader("X-Next-Cursor", page.next);
    res.json(page.runs);
  });
  app.put("/api/flow", (req, res) => {
    const flow = flowSchema.safeParse(req.body);
    if (!flow.success)
      return res
        .status(400)
        .json({ error: "请检查需求、节点配置及数量（1–12 个）" });
    try {
      validateGraph(flow.data);
    } catch (e) {
      return res.status(400).json({ error: (e as Error).message });
    }
    store.saveDraft(flow.data);
    res.json({ saved: true });
  });

  let busy = false;
  app.post("/api/runs", async (req, res) => {
    if (busy) return res.status(409).json({ error: "已有工作流在运行" });
    const parsed = flowSchema.safeParse(req.body);
    if (!parsed.success)
      return res
        .status(400)
        .json({ error: "请填写需求和节点信息，最多 12 个节点" });
    try {
      validateGraph(parsed.data);
    } catch (e) {
      return res.status(400).json({ error: (e as Error).message });
    }
    const review = reviewSchema.optional().safeParse(req.body.review);
    if (!review.success)
      return res
        .status(400)
        .json({ error: "请检查审查文件的路径、内容、大小及数量" });
    if (mode === "model" && review.data && !review.data.allowModel)
      return res
        .status(403)
        .json({ error: "未确认向模型发送选中文件，请刷新后重新确认" });
    const repository = review.data
      ? indexSources(review.data.files)
      : undefined;
    busy = true;
    const began = performance.now();
    const metrics: NodeMetric[] = [];
    let collecting = true;
    const controller = new AbortController();
    const run: Run = {
      id: crypto.randomUUID(),
      created: Date.now(),
      flow: parsed.data,
      mode,
      events: [],
    };
    const timer = setTimeout(
      () => controller.abort(new DOMException("Run timeout", "TimeoutError")),
      180000,
    );
    res.on("close", () => controller.abort());
    res.set({
      "Content-Type": "text/event-stream; charset=utf-8",
      "X-Accel-Buffering": "no",
    });
    res.flushHeaders();
    function send(event: RunStreamEvent) {
      if (!res.destroyed) res.write("data: " + JSON.stringify(event) + "\n\n");
    }
    function emit(event: RunEvent) {
      run.events.push(event);
      send(event);
    }
    let executionError: string | undefined;
    try {
      await execute(
        run.flow,
        mode === "model" ? modelAgent(env, repository) : demoAgent(repository),
        emit,
        controller.signal,
        (metric) => {
          if (collecting) metrics.push(metric);
        },
      );
    } catch (error) {
      const failure = classifyFailure(error, controller.signal);
      // A graph-wide cancellation may arrive before the node promise rejects.
      const active = run.events.filter(
        (e) =>
          e.type === "start" &&
          !run.events.some((done) => done.type === "done" && done.id === e.id),
      );
      const nodeId =
        failure.nodeId ?? (active.length === 1 ? active[0].id : undefined);
      executionError = failure.message;
      controller.abort();
      console.error(
        JSON.stringify({
          level: failure.code === "cancelled" ? "info" : "error",
          event: "run.execution_failed",
          runId: run.id,
          nodeId: nodeId ?? null,
          activeNodeIds:
            !nodeId && active.length ? active.map((e) => e.id) : undefined,
          code: failure.code,
          mode,
        }),
      );
      emit({ type: "error", code: failure.code, nodeId, text: executionError });
    } finally {
      collecting = false;
      clearTimeout(timer);
    }
    run.metrics = summarizeMetrics(metrics, performance.now() - began);

    let terminal: RunTerminal;
    try {
      store.saveRun(run);
      terminal = executionError
        ? {
            type: "failed",
            runId: run.id,
            stage: "execution",
            text: executionError,
          }
        : { type: "saved", runId: run.id };
    } catch (error) {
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
    } finally {
      busy = false;
    }
    send(terminal);
    res.end();
  });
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
  return { app, mode, close: store.close };
}
