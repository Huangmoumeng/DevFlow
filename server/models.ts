import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  randomUUID,
} from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { Router, type Request } from "express";
import { z } from "zod";
import {
  createModelSchema,
  profileSchema,
  updateModelSchema,
  type Profile,
} from "../shared/models.ts";
import type { Flow } from "../shared/flow.ts";
import { configuredLimit } from "../shared/tokens.ts";
import { callTimeoutMs, validCallTimeout } from "../shared/execution.ts";

const context = (p: Profile) =>
  Buffer.from(JSON.stringify([p.id, p.baseUrl, p.model]));

export function modelStore(db: DatabaseSync, folder: string) {
  db.exec(
    "CREATE TABLE IF NOT EXISTS models (id TEXT PRIMARY KEY, profile TEXT NOT NULL, secret BLOB NOT NULL)",
  );
  const columns = db
    .prepare("PRAGMA table_info(models)")
    .all()
    .map((row) => String(row.name));
  if (!columns.includes("owner_id"))
    db.exec(
      "ALTER TABLE models ADD COLUMN owner_id TEXT NOT NULL DEFAULT 'legacy'",
    );
  const keyPath = join(folder, ".env.models.key");
  const list = db.prepare("SELECT profile FROM models ORDER BY rowid");
  const get = db.prepare("SELECT secret FROM models WHERE id=? AND owner_id=?");
  const save = db.prepare(
    "INSERT INTO models(id,profile,secret,owner_id) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET profile=excluded.profile, secret=excluded.secret, owner_id=excluded.owner_id",
  );
  const remove = db.prepare(
    "DELETE FROM models WHERE id=? AND (? IS NULL OR owner_id=?)",
  );
  const migrate = db.prepare(
    "UPDATE models SET owner_id=? WHERE owner_id='legacy'",
  );
  function secretKey() {
    if (!existsSync(keyPath) && !list.get())
      writeFileSync(keyPath, randomBytes(32), { flag: "wx", mode: 0o600 });
    return readFileSync(keyPath);
  }
  function put(profile: Profile, apiKey?: string, ownerId = "local") {
    let secret: Uint8Array;
    if (apiKey) {
      const nonce = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", secretKey(), nonce);
      cipher.setAAD(context(profile));
      const encrypted = Buffer.concat([
        cipher.update(apiKey, "utf8"),
        cipher.final(),
      ]);
      secret = Buffer.concat([nonce, cipher.getAuthTag(), encrypted]);
    } else {
      const row = get.get(profile.id, ownerId) as
        { secret: Uint8Array } | undefined;
      if (!row) throw Error("模型配置不存在");
      secret = row.secret;
    }
    save.run(profile.id, JSON.stringify(profile), secret, ownerId);
  }
  return {
    ...modelReader(db, folder),
    put,
    delete: (id: string, ownerId?: string) =>
      remove.run(id, ownerId ?? null, ownerId ?? null),
    migrateLegacy: (ownerId: string) => migrate.run(ownerId),
  };
}

// Live benchmarks open the database read-only, possibly before the server's
// first migration. Never create a key or change the schema on this path.
export function modelReader(db: DatabaseSync, folder: string) {
  const scoped = db
    .prepare("PRAGMA table_info(models)")
    .all()
    .some((column) => column.name === "owner_id");
  const where = `(? IS NULL OR ${scoped ? "owner_id" : "NULL"}=?)`;
  const list = db.prepare(
    `SELECT profile FROM models WHERE ${where} ORDER BY rowid`,
  );
  const get = db.prepare(
    `SELECT profile, secret FROM models WHERE id=? AND ${where}`,
  );
  const parse = (body: unknown) =>
    profileSchema.parse(JSON.parse(String(body)));
  function resolveModel(id: string, env: NodeJS.ProcessEnv, ownerId?: string) {
    const row = get.get(id, ownerId ?? null, ownerId ?? null) as
      { profile: string; secret: Uint8Array } | undefined;
    if (!row) return;
    const p = parse(row.profile);
    const cipher = createDecipheriv(
      "aes-256-gcm",
      readFileSync(join(folder, ".env.models.key")),
      row.secret.subarray(0, 12),
    );
    cipher.setAAD(context(p));
    cipher.setAuthTag(row.secret.subarray(12, 28));
    const apiKey = Buffer.concat([
      cipher.update(row.secret.subarray(28)),
      cipher.final(),
    ]).toString("utf8");
    return {
      OPENAI_API_KEY: apiKey,
      OPENAI_BASE_URL: p.baseUrl,
      OPENAI_MODEL: p.model,
      OPENAI_MAX_OUTPUT_TOKENS: p.maxOutputTokens?.toString(),
      OPENAI_INPUT_USD_PER_MTOK: p.inputRate?.toString(),
      OPENAI_OUTPUT_USD_PER_MTOK: p.outputRate?.toString(),
      OPENAI_TIMEOUT_MS: env.OPENAI_TIMEOUT_MS,
      OPENAI_TEMPERATURE: env.OPENAI_TEMPERATURE,
    };
  }
  return {
    all: (ownerId?: string) =>
      list
        .all(ownerId ?? null, ownerId ?? null)
        .map((row) => parse(row.profile)),
    resolveModel,
  };
}

export function modelsRouter(
  models: ReturnType<typeof modelStore>,
  env: NodeJS.ProcessEnv,
  draft: (ownerId?: string) => Flow,
  busy: () => boolean,
  verificationAvailable = false,
  ownerId: (req: Request) => string | undefined = () => undefined,
) {
  const router = Router();
  const callMs = callTimeoutMs(env.OPENAI_TIMEOUT_MS);
  const catalog = (req: Request) => ({
    verificationAvailable: verificationAvailable || undefined,
    models: models.all(ownerId(req)),
    defaultCallMs: validCallTimeout(callMs) ? callMs : undefined,
    defaultMaxOutputTokens: env.OPENAI_API_KEY?.trim()
      ? configuredLimit(env.OPENAI_MAX_OUTPUT_TOKENS).data
      : undefined,
    defaultModel: env.OPENAI_API_KEY?.trim()
      ? env.OPENAI_MODEL || "gpt-4.1-mini"
      : undefined,
  });
  router.get("/", (req, res) => res.json(catalog(req)));
  router.use((_, res, next) => {
    if (busy())
      return res.status(409).json({ error: "请等待当前运行或补丁生成结束" });
    next();
  });
  router.post("/", (req, res) => {
    const input = createModelSchema.safeParse(req.body);
    if (!input.success)
      return res.status(400).json({
        error: "请检查模型名称、模型 ID、接口地址、密钥、最大输出 Token 和单价",
      });
    const { apiKey, ...values } = input.data;
    if (models.all(ownerId(req)).some((p) => p.name === values.name))
      return res.status(409).json({ error: "该显示名称已使用" });
    models.put(
      {
        ...values,
        id: randomUUID(),
        baseUrl: values.baseUrl.replace(/\/+$/, ""),
      },
      apiKey,
      ownerId(req) ?? "local",
    );
    res.status(201).json(catalog(req));
  });
  router.put("/:id", (req, res) => {
    const input = updateModelSchema.safeParse(req.body);
    if (!input.success)
      return res
        .status(400)
        .json({ error: "请检查显示名称、密钥、最大输出 Token 和单价" });
    const profiles = models.all(ownerId(req));
    const current = profiles.find((p) => p.id === req.params.id);
    if (!current)
      return res.status(404).json({ error: "模型配置不存在，请刷新" });
    if (profiles.some((p) => p.id !== current.id && p.name === input.data.name))
      return res.status(409).json({ error: "该显示名称已使用" });
    const { apiKey, name, inputRate, outputRate, maxOutputTokens } = input.data;
    models.put(
      { ...current, name, inputRate, outputRate, maxOutputTokens },
      apiKey,
      ownerId(req) ?? "local",
    );
    res.json(catalog(req));
  });
  router.delete("/:id", (req, res) => {
    const id = z.uuid().safeParse(req.params.id);
    if (!id.success || !models.all(ownerId(req)).some((p) => p.id === id.data))
      return res.status(404).json({ error: "模型配置不存在，请刷新" });
    if (draft(ownerId(req)).steps.some((s) => s.modelId === id.data))
      return res.status(409).json({
        error: "已保存的工作流仍在使用此模型，请先更换节点模型并保存工作流",
      });
    models.delete(id.data, ownerId(req));
    res.json(catalog(req));
  });
  return router;
}
