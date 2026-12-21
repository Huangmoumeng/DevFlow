import { once } from "node:events";
import { createInterface } from "node:readline";
import type { ChildProcess } from "node:child_process";
import type { Server } from "node:http";

const host = "127.0.0.1";
const maxAttempts = 10;
// Fetch's bad-port list above the privileged range, including Chrome's
// restriction on 10080. Binding can succeed even when clients reject the URL.
const blockedPorts = new Set([
  1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666,
  6667, 6668, 6669, 6679, 6697, 10080,
]);
function usablePort(port: number) {
  return port >= 1024 && !blockedPorts.has(port);
}

export function stopHttpServer(server: Server) {
  const closed = once(server, "close");
  server.close();
  server.closeAllConnections();
  return closed;
}

export async function listenForTest(server: Server) {
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    server.listen(0, host);
    await once(server, "listening");
    const address = server.address();
    if (address && typeof address !== "string" && usablePort(address.port))
      return `http://${host}:${address.port}`;
    await stopHttpServer(server);
  }
  throw Error("Could not allocate a fetch-compatible local test port");
}

export async function stopTestProcess(
  child: ChildProcess,
  signal?: NodeJS.Signals,
) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null)
    return;
  const exited = once(child, "exit");
  child.kill(signal);
  await exited;
}

export async function startTestProcess(spawnServer: () => ChildProcess) {
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const child = spawnServer();
    const controller = new AbortController();
    const lines = child.stdout && createInterface({ input: child.stdout });
    try {
      if (!lines) throw Error("Local test server stdout must be piped");
      const [line] = await Promise.race([
        once(lines, "line", {
          signal: AbortSignal.any([
            controller.signal,
            AbortSignal.timeout(20000),
          ]),
        }),
        once(child, "exit", { signal: controller.signal }).then(([code]) => {
          throw Error(
            `Local test server exited before listening (code ${code})`,
          );
        }),
      ]);
      const match = String(line).match(/http:\/\/127\.0\.0\.1:(\d+)/);
      if (!match) throw Error("Local test server did not announce its address");
      if (usablePort(Number(match[1]))) return { child, url: match[0] };
    } catch (error) {
      await stopTestProcess(child);
      throw error;
    } finally {
      controller.abort();
      lines?.close();
    }
    await stopTestProcess(child);
  }
  throw Error(
    "Could not start a test process on a fetch-compatible local port",
  );
}
