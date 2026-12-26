// Nearest rank, keeping the raw samples intact for aggregation across levels.
export function p95(samples: number[]) {
  if (!samples.length) return null;
  const value = samples.toSorted((a, b) => a - b)[
    Math.ceil(samples.length * 0.95) - 1
  ];
  return Number(value.toFixed(2));
}

export function classifyRun(
  status: number,
  headers: Headers,
  body: string,
  nodes: string[],
) {
  if (status === 409 && JSON.parse(body)?.error === "已有工作流在运行")
    return { kind: "busy" } as const;
  const id = headers.get("x-run-id");
  if (
    status !== 200 ||
    !id ||
    !headers.get("content-type")?.startsWith("text/event-stream")
  )
    throw Error("unexpected HTTP " + status);
  const events = body
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => JSON.parse(line.slice(5)));
  const steps = new Set(nodes);
  const started = new Set<string>();
  const done = new Set<string>();
  for (const [i, event] of events.entries()) {
    if (event.runId !== id || event.seq !== i + 1 || event.attempt !== 1)
      throw Error("invalid SSE identity or sequence");
    if (event.type === "start" && steps.has(event.id) && !started.has(event.id))
      started.add(event.id);
    else if (
      event.type === "done" &&
      started.has(event.id) &&
      !done.has(event.id)
    )
      done.add(event.id);
    else if (
      !(event.type === "finish" && i === events.length - 2) &&
      !(event.type === "saved" && i === events.length - 1)
    )
      throw Error("unexpected SSE event");
  }
  if (
    done.size !== steps.size ||
    events.at(-2)?.type !== "finish" ||
    events.at(-1)?.type !== "saved"
  )
    throw Error("incomplete SSE stream");
  return { kind: "saved", id } as const;
}
