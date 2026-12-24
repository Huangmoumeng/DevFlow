import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { Request, RequestHandler, Response } from "express";
import type { DatabaseSync } from "node:sqlite";

export type AuthUser = { id: string; name: string };

declare global {
  namespace Express {
    interface Request {
      authUser?: AuthUser;
    }
  }
}

const cookieName = "devflow_session";
const sessionMs = 7 * 24 * 60 * 60 * 1000;
function digest(value: string) {
  return createHash("sha256").update(value).digest("hex");
}
function cookies(raw: string | undefined) {
  const result: Record<string, string> = {};
  for (const part of raw?.split(";") ?? []) {
    const [key, ...value] = part.trim().split("=");
    if (key && value.length) result[key] = decodeURIComponent(value.join("="));
  }
  return result;
}
function equalSecret(actual: unknown, expected: string | undefined) {
  if (typeof actual !== "string" || expected === undefined) return false;
  const left = Buffer.from(actual);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

export function createAuth(db: DatabaseSync, env: NodeJS.ProcessEnv) {
  const enabled = env.DEVFLOW_AUTH_REQUIRED === "1";
  const primary = env.DEVFLOW_AUTH_USER?.trim() || "";
  const password = env.DEVFLOW_AUTH_PASSWORD || "";
  if (enabled && (!primary || !password))
    throw Error(
      "启用鉴权时必须设置 DEVFLOW_AUTH_USER 和 DEVFLOW_AUTH_PASSWORD",
    );
  const accounts = new Map<string, string>();
  if (enabled) {
    accounts.set(primary, password);
    if (env.DEVFLOW_AUTH_USERS) {
      let extra: unknown;
      try {
        extra = JSON.parse(env.DEVFLOW_AUTH_USERS);
      } catch {
        throw Error("DEVFLOW_AUTH_USERS 必须是 JSON 对象");
      }
      if (!extra || typeof extra !== "object" || Array.isArray(extra))
        throw Error("DEVFLOW_AUTH_USERS 必须是 JSON 对象");
      for (const [id, secret] of Object.entries(extra)) {
        if (
          !id.trim() ||
          id === "local" ||
          typeof secret !== "string" ||
          !secret
        )
          throw Error("DEVFLOW_AUTH_USERS 包含无效账号");
        accounts.set(id, secret);
      }
    }
  }
  db.exec(`CREATE TABLE IF NOT EXISTS auth_sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    expires INTEGER NOT NULL
  )`);
  const find = db.prepare(
    "SELECT user_id, expires FROM auth_sessions WHERE token_hash=?",
  );
  const insert = db.prepare(
    "INSERT INTO auth_sessions(token_hash,user_id,expires) VALUES (?,?,?)",
  );
  const remove = db.prepare("DELETE FROM auth_sessions WHERE token_hash=?");
  const cleanup = db.prepare("DELETE FROM auth_sessions WHERE expires<=?");
  const user: AuthUser = {
    id: primary || "local",
    name: primary || "本地用户",
  };
  function current(req: Request) {
    if (!enabled) return { id: "local", name: "本地用户" } as AuthUser;
    const token = cookies(req.get("cookie"))[cookieName];
    if (!token) return;
    const row = find.get(digest(token)) as
      { user_id: string; expires: number } | undefined;
    if (!row || row.expires <= Date.now() || !accounts.has(row.user_id)) {
      if (row) remove.run(digest(token));
      return;
    }
    return { id: row.user_id, name: row.user_id } as AuthUser;
  }
  const requireUser: RequestHandler = (req, res, next) => {
    const found = current(req);
    if (!found) return res.status(401).json({ error: "请先登录" });
    req.authUser = found;
    next();
  };
  function login(req: Request, res: Response) {
    if (!enabled) return res.json({ authenticated: true, user });
    const body = req.body as { username?: unknown; password?: unknown };
    const username = typeof body?.username === "string" ? body.username : "";
    const expected = accounts.get(username);
    if (!equalSecret(body?.password, expected))
      return res.status(401).json({ error: "用户名或密码错误" });
    cleanup.run(Date.now());
    const token = randomBytes(32).toString("base64url");
    insert.run(digest(token), username, Date.now() + sessionMs);
    res.setHeader(
      "Set-Cookie",
      `${cookieName}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${Math.floor(sessionMs / 1000)}`,
    );
    return res.json({
      authenticated: true,
      user: { id: username, name: username },
    });
  }
  function logout(req: Request, res: Response) {
    const token = cookies(req.get("cookie"))[cookieName];
    if (token) remove.run(digest(token));
    res.setHeader(
      "Set-Cookie",
      `${cookieName}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`,
    );
    return res.json({ authenticated: false });
  }
  return { enabled, user, current, requireUser, login, logout };
}
