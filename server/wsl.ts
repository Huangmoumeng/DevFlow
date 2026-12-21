import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { ExecutionFailure } from "./failures.ts";

const run = promisify(execFile);

export function selectDistro(output: Buffer, requested?: string) {
  // wsl.exe often writes UTF-16LE when stdout is redirected.
  const names = output
    .toString(output.includes(0) ? "utf16le" : "utf8")
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(
      (s) =>
        s &&
        !/^(-|docker-desktop(?:-data)?$|podman-machine-|rancher-desktop)/i.test(
          s,
        ),
    );
  const preferred = requested?.trim().toLowerCase();
  const selected = preferred
    ? names.find((s) => s.toLowerCase() === preferred)
    : names[0];
  if (!selected) throw new ExecutionFailure("wsl_unavailable");
  return selected;
}

export async function wslDistro(requested = process.env.DEVFLOW_WSL_DISTRO) {
  try {
    const { stdout } = await run("wsl.exe", ["-l", "-q"], {
      encoding: "buffer",
      windowsHide: true,
      timeout: 10000,
    });
    return selectDistro(stdout, requested);
  } catch {
    throw new ExecutionFailure("wsl_unavailable");
  }
}
