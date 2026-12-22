import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { checksSchema, type Verification } from "../shared/verification.ts";
import { ExecutionFailure } from "./failures.ts";
import { wslDistro } from "./wsl.ts";

export type Verifier = (
  files: Record<string, string>,
  signal: AbortSignal,
) => Promise<Verification>;

// No project data is interpolated in this launcher. Only the trusted controller
// is an argument. Sources travel via stdin after the namespaces are created.
const launch = `set -eu
cd "$HOME/.local/share/devflow/verify-v1"
ulimit -t 90 -n 1024 -f 65536
bwrap=bin/bwrap
if test -x /usr/bin/bwrap; then bwrap=/usr/bin/bwrap; fi
exec /usr/bin/timeout -k 2 110 "$bwrap" --unshare-all --die-with-parent --new-session --clearenv --cap-drop ALL \\
 --setenv PATH /runtime/bin:/usr/bin --setenv HOME /tmp --setenv LANG C.UTF-8 \\
 --ro-bind /usr /usr --symlink usr/lib /lib --symlink usr/lib64 /lib64 --symlink usr/bin /bin \\
 --proc /proc --dev /dev --size 268435456 --tmpfs /tmp --size 67108864 --tmpfs /dev/shm \\
 --ro-bind "$PWD/bin" /runtime/bin --ro-bind "$PWD/node_modules" /runtime/node_modules \\
 --ro-bind "$PWD/frontend/node_modules" /runtime/frontend/node_modules --ro-bind "$PWD/backend/node_modules" /runtime/backend/node_modules \\
 --chdir /tmp /runtime/bin/node --input-type=module -e "$1"`;

export async function verifyProject(
  files: Record<string, string>,
  signal: AbortSignal,
  benchmarkCase?: string,
): Promise<Verification & { business?: unknown }> {
  signal.throwIfAborted();
  const start = performance.now();
  let guest = readFileSync(
    new URL("./verify-guest.mjs", import.meta.url),
    "utf8",
  );
  const contract = JSON.parse(files["shared/contract.json"]);
  const probe = contract.endpoints.find(
    (e: { method: string; path: string; access: string; input: string }) =>
      e.method === "GET" &&
      /^\/api\/[a-zA-Z0-9_/-]+$/.test(e.path) &&
      !e.path.includes("//") &&
      !/登录后|需要登录|鉴权|token|认证|必填/i.test(e.access + " " + e.input),
  )?.path;
  // Only the CLI can request the fixed, trusted probe suite. No submitted
  // project file, test program or request parameter becomes launcher code.
  if (benchmarkCase)
    guest +=
      "\n" +
      readFileSync(new URL("../benchmark/probes.mjs", import.meta.url), "utf8");
  // Some contracts require a month or an authenticated session. Check
  // readiness independently of those preconditions, then test them in full.
  const input = JSON.stringify({
    files,
    probe: benchmarkCase ? undefined : probe,
    benchmarkCase,
  });
  if (Buffer.byteLength(input) > 8 * 1024 * 1024)
    throw new ExecutionFailure("verification_size");
  const win = process.platform === "win32";
  const distro = win ? await wslDistro() : undefined;
  signal.throwIfAborted();
  const args = [
    "/bin/bash",
    "--noprofile",
    "--norc",
    "-c",
    launch,
    "devflow",
    guest,
  ];
  const child = spawn(
    win ? "wsl.exe" : args.shift()!,
    win ? ["-d", distro!, "--cd", "~", "--exec", ...args] : args,
    {
      env: win
        ? {
            SystemRoot: process.env.SystemRoot,
            USERPROFILE: process.env.USERPROFILE,
            LOCALAPPDATA: process.env.LOCALAPPDATA,
            PATH: process.env.PATH,
          }
        : { HOME: process.env.HOME, PATH: "/usr/bin:/bin" },
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  const timeout = AbortSignal.timeout(125000);
  const stop = AbortSignal.any([signal, timeout]);
  const terminate = () => child.kill("SIGKILL");
  stop.addEventListener("abort", terminate, { once: true });
  try {
    let out = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      if (out.length < 16384) out += chunk;
      else terminate();
    });
    child.stderr.resume();
    child.stdin.on("error", () => {});
    const closed = new Promise<number | null>((ok) => {
      child.once("error", () => ok(null));
      child.once("close", ok);
    });
    child.stdin.end(input);
    const code = await closed;
    signal.throwIfAborted();
    if (timeout.aborted || code === 124)
      throw new ExecutionFailure("verification_timeout");
    if (code !== 0) throw new ExecutionFailure("verification_unavailable");
    const payload = JSON.parse(out);
    const checks = checksSchema.parse(payload.checks);
    for (const row of checks)
      if (row.error)
        row.error = row.error
          .replace(/[\x00-\x08\x0b-\x1f]/g, " ")
          .replace(
            /(?:sk-[\w-]{10,}|Bearer\s+\S+|(?:api[_-]?key|password|token)\s*[:=]\s*\S+)/gi,
            "[已脱敏]",
          );
    return {
      checks,
      ms: Math.round(performance.now() - start),
      ...(benchmarkCase ? { business: payload.business } : {}),
    };
  } catch (e) {
    if (signal.aborted) throw new ExecutionFailure("cancelled");
    if (e instanceof ExecutionFailure) throw e;
    throw new ExecutionFailure("verification_unavailable");
  } finally {
    stop.removeEventListener("abort", terminate);
  }
}
