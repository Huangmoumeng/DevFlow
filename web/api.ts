import type { Review } from "../shared/repository";
import { verifiedPatchSchema, type PatchRequest } from "../shared/patch";
import { z } from "zod";
import {
  catalogSchema,
  type ModelUpdate,
  type NewModel,
} from "../shared/models";
import {
  cursorSchema,
  draftSchema,
  errorSchema,
  historySchema,
  savedSchema,
  subscriptionSchema,
  parseFrame,
  snapshotSchema,
  cancellingSchema,
  type Subscription,
  type Flow,
  type RunEvent,
  type Approval,
  type OutputOverride,
} from "../shared/flow";
import {
  benchmarkCenterSchema,
  benchmarkDetailSchema,
  type BenchmarkCenter,
  type BenchmarkDetail,
  type BenchmarkKind,
} from "../shared/benchmark-center";

async function json<T>(res: Response, schema: z.ZodType<T>) {
  const parsed = schema.safeParse(await res.json().catch(() => null));
  if (!parsed.success) throw Error("服务响应格式错误，请检查前后端版本");
  return parsed.data;
}

async function request(
  path: string,
  method = "GET",
  body?:
    | ((
        | Flow
        | { revision: number; seq: number }
        | {
            attempt: number;
            revision?: number;
            outputOverride?: OutputOverride;
          }
        | (Approval & { nodeId: string; attempt: number; revision: number })
      ) & { review?: Review })
    | PatchRequest
    | ModelUpdate
    | NewModel
    | Record<string, never>,
  signal?: AbortSignal,
) {
  const res = await fetch("/api/" + path, {
    method,
    redirect: "error",
    signal,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw Error((await json(res, errorSchema)).error);
  return res;
}
export async function requestPatch(
  runId: string,
  input: PatchRequest,
  signal: AbortSignal,
) {
  return json(
    await request("runs/" + runId + "/patch", "POST", input, signal),
    verifiedPatchSchema,
  );
}
export function logout() {
  return request("auth/logout", "POST", {});
}
export async function getDraft() {
  return json(await request("flow"), draftSchema);
}
export async function getModels() {
  return json(await request("models"), catalogSchema);
}
export async function getBenchmarkCenter(): Promise<BenchmarkCenter> {
  return json(await request("benchmarks"), benchmarkCenterSchema);
}
export async function getBenchmarkDetail(
  kind: BenchmarkKind,
  id: string,
): Promise<BenchmarkDetail> {
  return json(
    await request("benchmarks/" + kind + "/" + encodeURIComponent(id)),
    benchmarkDetailSchema,
  );
}
export async function createModel(input: NewModel) {
  return json(await request("models", "POST", input), catalogSchema);
}
export async function updateModel(id: string, input: ModelUpdate) {
  return json(await request("models/" + id, "PUT", input), catalogSchema);
}
export async function deleteModel(id: string) {
  return json(await request("models/" + id, "DELETE", {}), catalogSchema);
}
export async function saveDraft(flow: Flow) {
  return json(await request("flow", "PUT", flow), savedSchema);
}
export async function getHistory(before?: string) {
  const res = await request(
    before ? "runs?before=" + encodeURIComponent(before) : "runs",
  );
  const runs = await json(res, historySchema);
  const next = cursorSchema
    .nullable()
    .safeParse(res.headers.get("X-Next-Cursor"));
  if (!next.success || (next.data && next.data !== runs.at(-1)?.id))
    throw Error("历史分页信息无效");
  return { runs, next: next.data };
}

export async function runFlow(
  flow: Flow,
  emit: (event: RunEvent) => void,
  review?: Review,
  hooks?: StreamHooks,
) {
  const res = await request("runs", "POST", { ...flow, review });
  return follow(emit, hooks, undefined, res);
}

export async function forkFlow(
  runId: string,
  revision: number,
  seq: number,
  emit: (e: RunEvent) => void,
  review?: Review,
  hooks?: StreamHooks,
) {
  const response = await request("runs/" + runId + "/fork", "POST", {
    revision,
    seq,
    review,
  });
  return follow(emit, hooks, undefined, response);
}
export async function resumeFlow(
  runId: string,
  attempt: number,
  emit: (event: RunEvent) => void,
  review?: Review,
  hooks?: StreamHooks,
  revision?: number,
  decision?: Approval & { nodeId: string },
  outputOverride?: OutputOverride,
) {
  const res = await request(
    "runs/" + runId + (decision ? "/approval" : "/resume"),
    "POST",
    {
      ...decision,
      outputOverride,
      revision,
      attempt,
      review,
    },
  );
  return follow(emit, hooks, { runId, attempt: attempt + 1 }, res);
}

export async function getRun(id?: string) {
  const data = await json(
    await request("runs/" + (id ? cursorSchema.parse(id) : "active")),
    snapshotSchema,
  );
  if (id && data.run?.id !== id) throw Error("运行记录不匹配");
  return data.run;
}

export async function cancelRun({ runId, attempt }: Subscription) {
  return json(
    await request("runs/" + runId + "/cancel", "POST", { attempt }),
    cancellingSchema,
  );
}

export type StreamHooks = {
  onConnection?: (sub: Subscription, retrying: boolean) => void;
  onTerminal?: (failureStage?: "execution" | "persistence") => void;
};
const unconfirmed = "连接中断，无法确认保存状态，请查看运行历史";
const cursor = z.coerce.number().int().nonnegative();
const waits = [300, 700, 1500, 3000, 5000];

export function watchRun(
  sub: Subscription,
  emit: (event: RunEvent) => void,
  hooks?: StreamHooks,
) {
  return follow(emit, hooks, sub);
}

async function reconnect(sub: Subscription, afterSeq = 0) {
  const url =
    "/api/runs/" +
    sub.runId +
    "/events?attempt=" +
    sub.attempt +
    "&afterSeq=" +
    afterSeq;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    return await fetch(url, { signal: controller.signal, cache: "no-store" });
  } catch {
    return undefined;
  } finally {
    clearTimeout(timeout);
  }
}

async function* frames(body: NonNullable<Response["body"]>) {
  const reader = body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  try {
    while (true) {
      // Detect half-open connections even if TCP never reports an EOF.
      const idle = setTimeout(
        () => void reader.cancel().catch(() => {}),
        30000,
      );
      const chunk = await reader.read().catch(() => undefined);
      clearTimeout(idle);
      if (!chunk || chunk.done) return;
      buffer += chunk.value;
      const blocks = buffer.split("\n\n");
      buffer = blocks.pop()!;
      for (const block of blocks) {
        if (block.startsWith(":")) continue;
        let frame;
        try {
          frame = parseFrame(block);
        } catch {
          throw Error(unconfirmed);
        }
        yield frame;
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

function readHeaders(response: Response, sub?: Subscription, seq?: number) {
  const meta = subscriptionSchema.safeParse({
    runId: response.headers.get("X-Run-Id"),
    attempt: Number(response.headers.get("X-Run-Attempt")),
  });
  const base = cursor.safeParse(response.headers.get("X-After-Seq") ?? NaN);
  if (
    !meta.success ||
    !base.success ||
    (sub &&
      (sub.runId !== meta.data.runId || sub.attempt !== meta.data.attempt)) ||
    (seq !== undefined && base.data !== seq)
  ) {
    void response.body?.cancel().catch(() => {});
    throw Error(unconfirmed);
  }
  return { subscription: meta.data, cursor: base.data };
}

// A POST is never retried. Only reconnect with a GET after accepting the run id.
async function follow(
  emit: (event: RunEvent) => void,
  hooks: StreamHooks = {},
  sub?: Subscription,
  initial?: Response,
) {
  let seq: number | undefined;
  let outcome: "finish" | "error" | "pause" | undefined;
  let failures = 0;
  let response = initial ?? (sub && (await reconnect(sub)));
  while (true) {
    if (response && !response.ok && response.status < 500)
      throw Error((await json(response, errorSchema)).error);
    if (response?.status === 200 && response.body) {
      const identity = readHeaders(response, sub, seq);
      sub = identity.subscription;
      seq = identity.cursor;
      hooks.onConnection?.(sub, false);
      for await (const frame of frames(response.body)) {
        if (frame.runId !== sub.runId || frame.attempt !== sub.attempt)
          throw Error(unconfirmed);
        if (frame.seq <= seq) continue;
        if (frame.seq !== seq + 1) break;
        seq = frame.seq;
        failures = 0;
        const e = frame.event;
        if (e.type === "failed" || e.type === "saved" || e.type === "paused") {
          if (
            !outcome ||
            (e.type === "saved" && outcome !== "finish") ||
            (e.type === "paused" && outcome !== "pause") ||
            (e.type === "failed" &&
              e.stage === "execution" &&
              outcome !== "error")
          )
            throw Error(unconfirmed);
          hooks.onTerminal?.(e.type === "failed" ? e.stage : undefined);
          if (e.type === "failed") throw Error(e.text);
          return;
        }
        if (outcome) throw Error(unconfirmed);
        emit(e);
        if (e.type === "finish" || e.type === "error" || e.type === "pause")
          outcome = e.type;
      }
    } else await response?.body?.cancel().catch(() => {});
    if (!sub || failures >= waits.length) throw Error(unconfirmed);
    hooks.onConnection?.(sub, true);
    await new Promise((resolve) => setTimeout(resolve, waits[failures++]));
    response = await reconnect(sub, seq);
  }
}
