import type { Flow, RunEvent, RunStreamEvent } from "../shared/flow";

export async function request(path: string, method = "GET", body?: Flow) {
  const res = await fetch("/api/" + path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw Error((await res.json()).error || "请求失败");
  return res;
}
export async function runFlow(flow: Flow, emit: (event: RunEvent) => void) {
  const res = await request("runs", "POST", flow);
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
        const e: RunStreamEvent = JSON.parse(block.slice(6));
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
