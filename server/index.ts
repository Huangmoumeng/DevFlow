import { existsSync } from "node:fs";
import { createApp } from "./app.ts";

if (existsSync(".env")) process.loadEnvFile();
const { app, mode, close } = createApp();
const server = app.listen(4721, "127.0.0.1", () =>
  console.log("DevFlow API · http://127.0.0.1:4721 · " + mode),
);
server.once("close", close);
