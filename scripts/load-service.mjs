import { createServer } from "node:http";
import { createApp } from "../dist/server/app.js";
import { listenForTest } from "./test-server.ts";

// The parent owns the stub and HTTP clients. Only the service contributes to maxRSS.
const [dir, stub] = process.argv.slice(2);
if (!process.send || !/^http:\/\/127\.0\.0\.1:\d+$/.test(stub))
  throw Error("Expected local load runner");
const { app } = createApp({
  DEVFLOW_DATA_DIR: dir,
  DEVFLOW_VERIFY: "0",
  OPENAI_API_KEY: "load-stub-only",
  OPENAI_BASE_URL: stub + "/v1",
  OPENAI_MODEL: "load-stub",
  OPENAI_TIMEOUT_MS: "5000",
});
const server = createServer(app);
console.log(await listenForTest(server));
process.on("message", () => process.send(process.resourceUsage().maxRSS));
process.on("disconnect", () => process.exit(0));
