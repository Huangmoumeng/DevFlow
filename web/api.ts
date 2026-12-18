import type { Flow, RunEvent } from "../shared/flow";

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
  let buffer = "",
    finished = false;
  while (true) {
    const chunk = await reader.read();
    if (chunk.done) break;
    buffer += chunk.value;
    const blocks = buffer.split("\n\n");
    buffer = blocks.pop()!;
    for (const block of blocks) {
      const e: RunEvent = JSON.parse(block.slice(6));
      emit(e);
      if (e.type === "error") throw Error(e.text);
      if (e.type === "finish") finished = true;
    }
  }
  if (!finished) throw Error("连接中断，请查看运行记录");
}
