/** Deterministic sandbox fixture. No host app imports or production accounts. */
import { createServer, type ServerResponse } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { randomUUID, scryptSync } from "node:crypto";

export function reject(status = 400): never {
  throw status;
}
export function check(ok: unknown, status = 400): asserts ok {
  if (!ok) reject(status);
}
export function text(v: unknown) {
  check(typeof v === "string" && v.trim());
  return v.trim();
}
export function integer(v: unknown, min = 1) {
  check(typeof v === "number" && Number.isSafeInteger(v) && v >= min);
  return v;
}
export function find<T extends { id: number }>(list: T[], id: string | number) {
  return list.find((x) => x.id === Number(id)) ?? reject(404);
}
export function date(v: string) {
  check(
    /^\d{4}-\d\d-\d\d$/.test(v) &&
      Number.isFinite(Date.parse(v)) &&
      new Date(v).toISOString().startsWith(v),
  );
  return v;
}

type User = { id: number; username: string; tenant: string; role: string };
type Account = User & { salt: string; digest: string };
type RequestData = {
  method: string;
  path: string;
  parts: string[];
  q: URLSearchParams;
  body: Record<string, unknown>;
  me: () => User;
  users: User[];
  create: (role: string, tenant?: string) => User;
};
function publicUser({ id, username, tenant, role }: Account): User {
  return { id, username, tenant, role };
}
function send(res: ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(status === 204 ? undefined : JSON.stringify(data));
}
export function serve<T>(
  initial: T,
  route: (db: T, req: RequestData) => unknown,
) {
  const db = new DatabaseSync("fixture.sqlite");
  db.exec(
    "CREATE TABLE IF NOT EXISTS fixture(id INTEGER PRIMARY KEY, data TEXT NOT NULL)",
  );
  const load = db.prepare("SELECT data FROM fixture WHERE id=1");
  const save = db.prepare("INSERT OR REPLACE INTO fixture VALUES(1,?)");
  const sessions = new Map<string, number>();
  createServer(async (req, res) => {
    try {
      let raw = "";
      for await (const part of req) raw += part;
      const body = JSON.parse(raw || "{}");
      const url = new URL(req.url!, "http://localhost");
      const path = url.pathname.slice(5),
        method = req.method!;
      const token = req.headers.cookie?.split("sid=")[1] || "";
      // Synchronous read/modify/write after the request body is complete.
      const saved = load.get();
      const { data, accounts }: { data: T; accounts: Account[] } = saved
        ? JSON.parse(String(saved.data))
        : { data: structuredClone(initial), accounts: [] };
      const me = () =>
        publicUser(
          accounts.find((a) => a.id === sessions.get(token)) ?? reject(401),
        );
      const create = (role: string, tenant = "") => {
        const username = text(body.username),
          password = text(body.password);
        check(password.length >= 8);
        check(
          !accounts.some((a) => a.username === username && a.tenant === tenant),
          409,
        );
        const salt = randomUUID(),
          digest = scryptSync(password, salt, 32).toString("hex");
        const a = {
          id: accounts.length + 1,
          username,
          role,
          tenant,
          salt,
          digest,
        };
        accounts.push(a);
        return publicUser(a);
      };
      let result: unknown,
        status = method === "POST" ? 201 : 200;
      if (path === "login" && method === "POST") {
        const user = accounts.find(
          (a) =>
            a.username === body.username && a.tenant === (body.tenant ?? ""),
        );
        check(
          user &&
            scryptSync(String(body.password), user.salt, 32).toString("hex") ===
              user.digest,
          401,
        );
        const key = randomUUID();
        sessions.set(key, user.id);
        res.setHeader(
          "Set-Cookie",
          "sid=" + key + "; HttpOnly; Path=/; SameSite=Strict",
        );
        result = publicUser(user);
        status = 200;
      } else if (path === "logout" && method === "POST") {
        me();
        sessions.delete(token);
        status = 204;
      } else if (path === "me" && method === "GET") result = me();
      else {
        result = route(data, {
          method,
          path,
          parts: path.split("/"),
          q: url.searchParams,
          body,
          me,
          users: accounts.map(publicUser),
          create,
        });
        if (method === "DELETE") status = 204;
        if (method === "POST" && /\/(cancel|claim|resolve|reopen)$/.test(path))
          status = 200;
      }
      if (method !== "GET") save.run(JSON.stringify({ data, accounts }));
      send(res, status, result);
    } catch (e) {
      send(res, typeof e === "number" ? e : 400, {
        code: "invalid",
        message: "fixture request rejected",
      });
    }
  }).listen(3001, "127.0.0.1");
}
