import express from "express";
import { DatabaseSync } from "node:sqlite";
import { join, resolve } from "node:path";
import { root } from "./config.ts";
import { classifyFailure } from "./failures.ts";
import { mkdirSync } from "node:fs";
import {
  flowSchema,
  example,
  validateGraph,
  type Run,
  type RunEvent,
  type RunStreamEvent,
  type RunTerminal,
} from "../shared/flow.ts";
import { demo, execute, modelAgent } from "./engine.ts";

export function createApp(env: NodeJS.ProcessEnv = process.env) {
  const folder = resolve(root, env.DEVFLOW_DATA_DIR || ".data");
  mkdirSync(folder, { recursive: true });
  const db = new DatabaseSync(join(folder, "devflow.sqlite"));
  db.exec(
    "CREATE TABLE IF NOT EXISTS docs (id TEXT PRIMARY KEY, body TEXT NOT NULL)",
  );
  const save = db.prepare("INSERT OR REPLACE INTO docs VALUES (?,?)");
  const read = db.prepare("SELECT body FROM docs WHERE id=?");
  const mode = env.OPENAI_API_KEY?.trim() ? "model" : "demo";
  const app = express();
  app.use(express.json({ limit: "256kb" }));
  app.use("/api", (req, res, next) => {
    const host = req.hostname;
    if (!["127.0.0.1", "localhost", "[::1]"].includes(host))
      return res.sendStatus(403);
    if (
      req.method !== "GET" &&
      (!req.is("application/json") ||
        req.get("sec-fetch-site") === "cross-site")
    )
      return res.sendStatus(403);
    res.setHeader("Cache-Control", "no-store");
    next();
  });
  app.get("/api/flow", (_, res) => {
    const doc = read.get("draft");
    res.json({ flow: doc ? JSON.parse(String(doc.body)) : example, mode });
  });
  app.get("/api/runs", (_, res) => {
    const rows = db
      .prepare(
        "SELECT body FROM docs WHERE id!='draft' ORDER BY rowid DESC LIMIT 10",
      )
      .all();
    res.json(rows.map((row) => JSON.parse(String(row.body))));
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
    save.run("draft", JSON.stringify(flow.data));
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
    busy = true;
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
        mode === "model" ? modelAgent(env) : demo,
        emit,
        controller.signal,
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
      clearTimeout(timer);
    }

    let terminal: RunTerminal;
    try {
      save.run(run.id, JSON.stringify(run));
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
  app.use(express.static(join(root, "dist", "web")));
  return { app, mode, close: () => db.close() };
}
