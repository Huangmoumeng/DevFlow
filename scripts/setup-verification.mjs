import { execFileSync } from "node:child_process";
import {
  existsSync,
  readFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { resolve, join } from "node:path";
import { tmpdir } from "node:os";
import { root } from "../server/config.ts";
import { scaffold } from "../shared/project-files.ts";
import { verifyProject } from "../server/verification.ts";
import { demoFiles, taskContract } from "../server/file-demo.ts";
import { contractTypes } from "../shared/contract.ts";
import { wslDistro } from "../server/wsl.ts";
import { parseEnv } from "node:util";

const windows = process.platform === "win32";
if (!windows && process.platform !== "linux")
  throw Error("需要 Linux x64 或 WSL2 x64");
const dotEnv = join(root, ".env");
if (windows && !process.env.DEVFLOW_WSL_DISTRO && existsSync(dotEnv)) {
  const value = parseEnv(readFileSync(dotEnv, "utf8")).DEVFLOW_WSL_DISTRO;
  if (value) process.env.DEVFLOW_WSL_DISTRO = value;
}
const distro = windows ? await wslDistro() : undefined;
if (windows) console.log("WSL 发行版", distro);
const cache =
  'cd "$HOME/.local/share/devflow/verify-v1" && test -x bin/bwrap && test -x bin/node && test -x bin/chrome && test -d node_modules/playwright-core';
function linux(script, cwd, quiet = false) {
  execFileSync(
    windows ? "wsl.exe" : "/bin/bash",
    [
      ...(windows ? ["-d", distro, "--exec", "/bin/bash"] : []),
      "--noprofile",
      "--norc",
      "-c",
      script,
    ],
    { cwd, stdio: quiet ? "ignore" : "inherit" },
  );
}
let installed = true;
try {
  linux(cache, root, true);
} catch {
  installed = false;
}
if (!installed && windows) {
  try {
    linux(
      'test "$(uname -m)" = x86_64 && command -v bash && command -v tar',
      root,
      true,
    );
  } catch {
    throw Error(
      "无法启动所选的 WSL Linux x64 环境。请运行 wsl -l -q 并设置 DEVFLOW_WSL_DISTRO，或运行 wsl --install -d Ubuntu。",
    );
  }
}
const files = scaffold();
if (!installed) {
  const temp = mkdtempSync(join(tmpdir(), "devflow-deps-"));
  try {
    for (const sub of ["frontend", "backend"])
      writeFileSync(join(temp, sub + ".json"), files[sub + "/package.json"]);
    for (const pkg of ["node-linux-x64@24.17.0", "npm@11.13.0"])
      execFileSync(
        process.execPath,
        [
          process.env.npm_execpath,
          "pack",
          "--loglevel=error",
          "--ignore-scripts",
          "--registry=https://registry.npmjs.org",
          pkg,
        ],
        { cwd: temp, stdio: "inherit" },
      );
    linux(
      `set -eu
umask 077
test "$(uname -m)" = x86_64
base="$HOME/.local/share/devflow"
mkdir -p "$base"
test ! -e "$base/verify-v1" || { echo "Runtime directory exists, inspect it first.";exit 1; }
dest=$(mktemp -d "$base/setup.XXXXXX")
src=$PWD
cd "$dest"
mkdir bin npm frontend backend
tar -xzf "$src/node-linux-x64-24.17.0.tgz" --strip-components=1 package/bin/node
tar -xzf "$src/npm-11.13.0.tgz" --strip-components=1 -C npm
export PATH="$dest/bin:/usr/bin:/bin"
if command -v bwrap >/dev/null; then cp "$(command -v bwrap)" bin/bwrap; else
 apt download bubblewrap
 dpkg-deb -x bubblewrap*.deb tools
 cp tools/usr/bin/bwrap bin/
fi
install_modules(){ node "$dest/npm/bin/npm-cli.js" install --registry=https://registry.npmjs.org --no-audit --no-fund --ignore-scripts "$@"; }
for s in frontend backend; do cp "$src/$s.json" "$s/package.json"; install_modules --prefix "$dest/$s";done
install_modules --prefix "$dest" playwright-core@1.66.1 @sparticuz/chromium@158.0.1
node -e 'const fs=require("node:fs");fs.writeFileSync("bin/chrome",require("node:zlib").brotliDecompressSync(fs.readFileSync("node_modules/@sparticuz/chromium/bin/chromium.br")),{mode:448})'
mkdir runtime
mv bin frontend backend node_modules runtime/
mv -T runtime "$base/verify-v1"
`,
      temp,
    );
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
for (const side of [true, false])
  for (const { path, content } of demoFiles(side, 1).files)
    files[path] = content;
files["shared/contracts.ts"] = contractTypes(taskContract);
files["shared/contract.json"] = JSON.stringify(taskContract);
const result = await verifyProject(files, new AbortController().signal);
if (result.checks.some((c) => c.error))
  throw Error(
    "隔离验证自检未通过 · " + result.checks.find((c) => c.error).stage,
  );
if (existsSync(join(root, ".env"))) process.loadEnvFile(join(root, ".env"));
const dir = resolve(root, process.env.DEVFLOW_DATA_DIR || ".data");
mkdirSync(dir, { recursive: true });
const marker = join(dir, "verify-v1.enabled");
if (!existsSync(marker)) writeFileSync(marker, "1\n", { flag: "wx" });
console.log("隔离验证自检通过，请重启 DevFlow。");
