import type { Express } from "express";
import { flowSchema } from "../shared/flow.ts";
import { modelsRouter } from "./models.ts";
import { benchmarkDataDir, createBenchmarkCenter } from "./benchmark-center.ts";
import { benchmarkKindSchema } from "../shared/benchmark-center.ts";
import { checkGraph, checkProfiles, type RunContext } from "./run-commands.ts";
import type { RequestScope } from "./system-routes.ts";

export function registerWorkspaceRoutes(
  app: Express,
  ctx: RunContext,
  { ownerId }: RequestScope,
  folder: string,
  modelsLocked: () => boolean,
) {
  const { store, env, mode, verificationAvailable } = ctx;
  const dataDir = env.DEVFLOW_DATA_DIR?.trim() ? folder : benchmarkDataDir(env);
  app.get("/api/flow", (req, res) => {
    res.json({
      flow: store.draft(ownerId(req) ?? "local"),
      mode,
    });
  });
  app.get("/api/benchmarks", (req, res) => {
    res.json(createBenchmarkCenter(dataDir, ownerId(req)).list());
  });
  app.get("/api/benchmarks/:kind/:id", (req, res) => {
    const kind = benchmarkKindSchema.safeParse(req.params.kind);
    if (!kind.success)
      return res.status(400).json({ error: "评测记录类型无效" });
    const detail = createBenchmarkCenter(dataDir, ownerId(req)).detail(
      kind.data,
      req.params.id,
    );
    if (!detail) return res.status(404).json({ error: "评测记录不存在" });
    res.json(detail);
  });
  app.put("/api/flow", (req, res) => {
    const flow = flowSchema.safeParse(req.body);
    if (!flow.success)
      return res
        .status(400)
        .json({ error: "请检查需求、节点配置及连线，至少保留一个节点" });
    checkGraph(flow.data);
    checkProfiles(ctx, ownerId(req), flow.data);
    store.saveDraft(flow.data, ownerId(req) ?? "local");
    res.json({ saved: true });
  });
  app.use(
    "/api/models",
    modelsRouter(
      store.models,
      env,
      store.draft,
      modelsLocked,
      verificationAvailable,
      ownerId,
    ),
  );
}
