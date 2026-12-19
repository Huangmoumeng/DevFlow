import { existsSync } from "node:fs";
import { join } from "node:path";
import { createApp } from "./app.ts";
import { listenOptions, root } from "./config.ts";

const envFile = join(root, ".env");
if (existsSync(envFile)) process.loadEnvFile(envFile);
const { host, port, hostname } = listenOptions(process.env);
const { app, mode, close } = createApp();
export const server = app.listen(port, host, () => {
  const address = server.address();
  if (address && typeof address !== "string")
    console.log(`DevFlow API · http://${hostname}:${address.port} · ${mode}`);
});
server.once("close", close);
