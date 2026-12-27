import type { Express, Request } from "express";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { root } from "./config.ts";
import type { createAuth } from "./auth.ts";
import { ownerMetrics } from "./observability.ts";
import type { RunContext } from "./run-commands.ts";

export type RequestScope = ReturnType<typeof registerSystemRoutes>;

export function registerSystemRoutes(
  app: Express,
  { store, mode, verificationAvailable, env }: RunContext,
  auth: ReturnType<typeof createAuth>,
) {
  const ownerId = (req: Request) =>
    auth.enabled ? (req.authUser?.id ?? auth.user.id) : undefined;
  let version = "unknown";
  try {
    version = JSON.parse(
      readFileSync(join(root, "package.json"), "utf8"),
    ).version;
  } catch {
    // A dist-only copy can run without package metadata.
  }
  const byOwner = new Map<string, ReturnType<typeof ownerMetrics>>();
  function metricsFor(req: Request) {
    const id = ownerId(req) ?? "local";
    let metrics = byOwner.get(id);
    if (!metrics) {
      metrics = ownerMetrics(env.DEVFLOW_LOG_RUNS === "1");
      byOwner.set(id, metrics);
    }
    return metrics;
  }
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
  return { ownerId, metricsFor };
}
