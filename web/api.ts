import type { Review } from "../shared/repository";
import type { z } from "zod";
import {
  cursorSchema,
  draftSchema,
  errorSchema,
  historySchema,
  savedSchema,
  streamSchema,
  type Flow,
  type RunEvent,
} from "../shared/flow";

async function json<T>(res: Response, schema: z.ZodType<T>) {
  const parsed = schema.safeParse(await res.json().catch(() => null));
  if (!parsed.success) throw Error("服务响应格式错误，请检查前后端版本");
  return parsed.data;
}

async function request(
  path: string,
  method = "GET",
  body?: (Flow | { attempt: number }) & { review?: Review },
) {
  const res = await fetch("/api/" + path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw Error((await json(res, errorSchema)).error);
  return res;
}
export async function getDraft() {
  return json(await request("flow"), draftSchema);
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
) {
  const res = await request("runs", "POST", { ...flow, review });
  return readStream(res, emit);
}

export async function resumeFlow(
  runId: string,
  attempt: number,
  emit: (event: RunEvent) => void,
  review?: Review,
) {
  const res = await request("runs/" + runId + "/resume", "POST", {
    attempt,
    review,
  });
  return readStream(res, emit);
}

async function readStream(res: Response, emit: (event: RunEvent) => void) {
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  let outcome: "finish" | "error" | undefined;
  const unconfirmed = "连接中断，无法确认保存状态，请查看运行历史";
  try {
    while (true) {
      const chunk = await reader.read().catch(() => {
        throw Error(unconfirmed);
      });
      if (chunk.done) throw Error(unconfirmed);
      buffer += chunk.value;
      const blocks = buffer.split("\n\n");
      buffer = blocks.pop()!;
      for (const block of blocks) {
        if (!block.startsWith("data: ")) throw Error(unconfirmed);
        let raw: unknown;
        try {
          raw = JSON.parse(block.slice(6));
        } catch {
          throw Error(unconfirmed);
        }
        const parsed = streamSchema.safeParse(raw);
        if (!parsed.success) throw Error(unconfirmed);
        const e = parsed.data;
        if (e.type === "failed") throw Error(e.text);
        if (e.type === "saved") {
          if (outcome !== "finish" || !e.runId) throw Error(unconfirmed);
          return;
        }
        if (outcome) throw Error(unconfirmed);
        emit(e);
        if (e.type === "finish" || e.type === "error") outcome = e.type;
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}
