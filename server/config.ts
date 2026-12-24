import { resolve } from "node:path";

// Source modules live in server/, compiled modules in dist/server/.
export const root = resolve(
  import.meta.dirname,
  import.meta.filename.endsWith(".ts") ? ".." : "../..",
);

export function listenOptions(env: NodeJS.ProcessEnv) {
  const host = env.HOST?.trim() || "127.0.0.1";
  if (!["127.0.0.1", "localhost", "::1", "0.0.0.0", "::"].includes(host))
    throw Error("HOST 仅支持本地回环地址或容器监听地址 0.0.0.0、::");
  const value = env.PORT?.trim() || "4721";
  if (!/^\d+$/.test(value) || Number(value) > 65535)
    throw Error("PORT 必须为 0–65535 的整数");
  return {
    host,
    port: Number(value),
    hostname: host === "::1" || host === "::" ? `[${host}]` : host,
  };
}
