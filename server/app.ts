import express, { type ErrorRequestHandler } from "express";
import { existsSync as hasFile } from "node:fs";
import { join, resolve } from "node:path";
import { root } from "./config.ts";
import { openStore } from "./store.ts";
import { createAuth } from "./auth.ts";
import { RequestError, type RunContext } from "./run-commands.ts";
import { createRunService } from "./run-service.ts";
import { registerRunRoutes } from "./run-routes.ts";
import { registerSystemRoutes } from "./system-routes.ts";
import { registerWorkspaceRoutes } from "./workspace-routes.ts";

export function createApp(env: NodeJS.ProcessEnv = process.env) {
  const folder = resolve(root, env.DEVFLOW_DATA_DIR || ".data");
  const verificationAvailable =
    env.DEVFLOW_VERIFY === "1" ||
    (!env.DEVFLOW_VERIFY && hasFile(resolve(folder, "verify-v1.enabled")));
  const store = openStore(folder);
  const auth = createAuth(store.database, env);
  if (auth.enabled) {
    store.models.migrateLegacy(auth.user.id);
    store.migrateDraft(auth.user.id);
    store.migrateRuns(auth.user.id);
  }
  const mode = env.OPENAI_API_KEY?.trim() ? "model" : "demo";
  const ctx: RunContext = {
    store,
    env,
    mode,
    verificationAvailable,
    primaryOwnerId: auth.enabled ? auth.user.id : undefined,
  };
  const runs = createRunService(ctx);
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

  const scope = registerSystemRoutes(app, ctx, auth);
  registerWorkspaceRoutes(app, ctx, scope, folder, runs.modelsLocked);
  registerRunRoutes(app, ctx, runs, scope);

  app.use("/api", (_, res) => res.status(404).json({ error: "接口不存在" }));
  const handleError: ErrorRequestHandler = (error, _req, res, next) => {
    if (res.headersSent) return next(error);
    if (error instanceof RequestError)
      return res.status(error.status).json({ error: error.message });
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
  return { app, mode, close: runs.close };
}
