import type { Express, Request, RequestHandler } from "express";
import {
  flowSchema,
  cursorSchema,
  cancelSchema,
  forkSchema,
  resumeSchema,
  approvalSchema,
} from "../shared/flow.ts";
import { patchRequestSchema } from "../shared/patch.ts";
import { PatchError } from "./patch.ts";
import { ExecutionFailure } from "./failures.ts";
import { attemptQuery, sequence } from "./streams.ts";
import {
  prepareFork,
  prepareNew,
  prepareResume,
  RequestError,
  type RunContext,
  type PreparedRun,
} from "./run-commands.ts";
import type { RunService } from "./run-service.ts";
import type { RequestScope } from "./system-routes.ts";

export function registerRunRoutes(
  app: Express,
  ctx: RunContext,
  runs: RunService,
  { ownerId, metricsFor }: RequestScope,
) {
  const { store } = ctx;
  app.get("/api/runs", (req, res) => {
    const before = cursorSchema.optional().safeParse(req.query.before);
    if (!before.success)
      return res.status(400).json({ error: "历史游标格式错误" });
    const page = store.history(before.data, ownerId(req));
    if (!page)
      return res.status(400).json({ error: "历史游标已失效，请重新打开历史" });
    if (page.next) res.setHeader("X-Next-Cursor", page.next);
    res.json(page.runs);
  });
  app.get("/api/runs/active", (req, res) =>
    res.json({ run: runs.current(ownerId(req)) }),
  );
  app.get("/api/runs/:id", (req, res) => {
    const id = cursorSchema.safeParse(req.params.id);
    if (!id.success) return res.status(400).json({ error: "运行编号无效" });
    res.json({ run: runs.get(id.data, ownerId(req)) });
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
    const stream = runs.events(id.data, ownerId(req), attempt.data);
    return stream.subscribe(res, after.data);
  });
  app.post("/api/runs/:id/cancel", (req, res) => {
    const id = cursorSchema.safeParse(req.params.id);
    const input = cancelSchema.safeParse(req.body ?? {});
    if (!id.success || !input.success)
      return res.status(400).json({ error: "取消参数无效" });
    runs.cancel(id.data, ownerId(req), input.data.attempt);
    res.status(202).json({ cancelling: true });
  });
  app.post("/api/runs/:id/patch", async (req, res) => {
    const id = cursorSchema.safeParse(req.params.id);
    const input = patchRequestSchema.safeParse(req.body);
    if (!id.success || !input.success)
      return res
        .status(400)
        .json({ error: "请检查引用、文件和替换文本（最多 100 行、12 KiB）" });
    const run = runs.get(id.data, ownerId(req), "没有已保存的运行记录");
    const controller = new AbortController();
    res.once("close", () => controller.abort());
    try {
      const result = await runs.patch(run, input.data, controller.signal);
      if (!res.destroyed) res.json(result);
    } catch (error) {
      if (res.destroyed) return;
      if (error instanceof RequestError) throw error;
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
    }
  });

  function submit(
    prepare: (req: Request, userId: string | undefined) => PreparedRun,
  ): RequestHandler {
    return (req, res) =>
      runs.submit(
        metricsFor(req),
        () => prepare(req, ownerId(req)),
        (stream) => stream.subscribe(res),
      );
  }

  app.post(
    "/api/runs",
    submit((req, userId) => {
      const parsed = flowSchema.safeParse(req.body);
      if (!parsed.success)
        throw new RequestError(400, "请填写需求和节点信息，至少保留一个节点");
      return prepareNew(ctx, userId, parsed.data, req.body.review);
    }),
  );
  app.post(
    "/api/runs/:id/fork",
    submit((req, userId) => {
      const id = cursorSchema.safeParse(req.params.id);
      const input = forkSchema.safeParse(req.body);
      if (!id.success || !input.success)
        throw new RequestError(400, "请指定检查点版本和事件序号");
      return prepareFork(ctx, userId, runs.get(id.data, userId), input.data);
    }),
  );
  app.post(
    ["/api/runs/:id/resume", "/api/runs/:id/approval"],
    submit((req, userId) => {
      const id = cursorSchema.safeParse(req.params.id);
      const deciding = /\/approval\/?$/i.test(req.path);
      const approval = deciding
        ? approvalSchema.safeParse(req.body)
        : undefined;
      const input = approval ?? resumeSchema.safeParse(req.body ?? {});
      if (!id.success || !input.success)
        throw new RequestError(
          400,
          deciding
            ? "审批参数无效，拒绝时请填写原因"
            : "续跑参数无效，请使用原运行记录",
        );
      return prepareResume(ctx, userId, runs.get(id.data, userId), input.data);
    }),
  );
}
