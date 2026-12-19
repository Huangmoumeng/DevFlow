import { execFile, execSync } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

process.chdir(resolve(import.meta.dirname, ".."));

function modified(path) {
  const entry = statSync(path);
  if (!entry.isDirectory()) return entry.mtimeMs;
  return Math.max(
    entry.mtimeMs,
    ...readdirSync(path).map((name) => modified(join(path, name))),
  );
}

const outputs = ["dist/server/index.js", "dist/web/index.html"];
const inputs = [
  "server",
  "shared",
  "web",
  "index.html",
  "package.json",
  "package-lock.json",
  "tsconfig.json",
  "tsconfig.server.json",
  "vite.config.ts",
];
if (
  outputs.some((file) => !existsSync(file)) ||
  Math.max(...inputs.map(modified)) > Math.min(...outputs.map(modified))
) {
  console.log("正在构建 DevFlow…");
  execSync("npm run build", { stdio: "inherit", windowsHide: true });
}

const checkDir =
  process.env.DEVFLOW_LAUNCH_CHECK === "1"
    ? mkdtempSync(join(tmpdir(), "devflow-launch-"))
    : undefined;
if (checkDir)
  Object.assign(process.env, {
    HOST: "127.0.0.1",
    PORT: "0",
    OPENAI_API_KEY: "",
    DEVFLOW_DATA_DIR: checkDir,
  });
const { server } = await import("../dist/server/index.js");
if (!server.listening) await once(server, "listening");
const { address, port } = server.address();
const url =
  "http://" +
  (address.includes(":") ? "[" + address + "]" : address) +
  ":" +
  port +
  "/";
if (checkDir) {
  try {
    const page = await fetch(url);
    const asset = (await page.text()).match(/src="(\/assets\/[^"]+\.js)"/)?.[1];
    const flow = await fetch(url + "api/flow");
    if (
      !page.ok ||
      !asset ||
      !(await fetch(new URL(asset, url))).ok ||
      !flow.ok ||
      !(await flow.json()).flow.steps.length
    )
      throw Error("工作台自检失败");
    console.log("自检通过，页面、脚本和工作流接口均可访问。");
  } finally {
    const closed = once(server, "close");
    server.close();
    await closed;
    rmSync(checkDir, { recursive: true, force: true });
  }
} else {
  console.log("工作台已启动，请保留此窗口。按 Ctrl+C 停止服务。");
  if (process.platform === "win32" && process.env.DEVFLOW_NO_OPEN !== "1") {
    execFile(
      "rundll32.exe",
      ["url.dll,FileProtocolHandler", url],
      { windowsHide: true },
      (error) => {
        if (error) console.log("请在浏览器打开 " + url);
      },
    );
  }
}
