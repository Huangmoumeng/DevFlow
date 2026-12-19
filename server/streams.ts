import type { Response } from "express";
import { z } from "zod";
import {
  attemptStart,
  type Run,
  type RunEvent,
  type RunTerminal,
} from "../shared/flow.ts";

export const sequence = z
  .string()
  .regex(/^(0|[1-9]\d*)$/)
  .transform(Number)
  .pipe(z.number().int().nonnegative());
export const attemptQuery = sequence.pipe(z.number().positive());

export function acknowledgement(
  run: Run,
  index = run.events.length - 1,
): RunTerminal {
  const last = run.events[index];
  if (last?.type === "pause") return { type: "paused", runId: run.id };
  if (last?.type === "finish") return { type: "saved", runId: run.id };
  if (last?.type === "error")
    return {
      type: "failed",
      runId: run.id,
      stage: "execution",
      text: last.text!,
    };
  throw Error("Missing terminal run event");
}

// One acknowledgement per completed attempt. Its sequence number occupies a
// slot on the wire, while the durable log stores execution events only.
export class RunStream {
  readonly run: Run;
  readonly attempt: number;
  readonly start: number;
  private readonly listeners = new Set<Response>();
  private terminal?: RunTerminal;
  private end?: number;

  constructor(run: Run, attempt = run.checkpoint?.attempt ?? 1) {
    this.run = run;
    this.attempt = attempt;
    this.start = attemptStart(run.events, attempt);
    const end = run.events.findIndex(
      (e, i) =>
        i >= this.start &&
        (e.type === "error" || e.type === "finish" || e.type === "pause"),
    );
    if (end >= 0) {
      this.end = end + 1;
      this.terminal = acknowledgement(run, end);
    }
  }

  private frame(event: RunEvent | RunTerminal, seq: number) {
    const payload = {
      ...event,
      runId: this.run.id,
      attempt: this.attempt,
      seq,
    };
    return "id: " + seq + "\ndata: " + JSON.stringify(payload) + "\n\n";
  }

  subscribe(res: Response, afterSeq = 0) {
    if (res.destroyed) return;
    const base = this.start + this.attempt - 1;
    const cursor = afterSeq || base;
    const end = this.end ?? this.run.events.length;
    const last = end + this.attempt - 1;
    if (cursor < base || cursor > last + Number(!!this.terminal))
      return res.status(400).json({ error: "事件序号超出本次执行范围" });
    if (this.terminal && cursor === last + 1) return res.status(204).end();
    res.set({
      "Content-Type": "text/event-stream; charset=utf-8",
      "X-Accel-Buffering": "no",
      "X-Run-Id": this.run.id,
      "X-Run-Attempt": String(this.attempt),
      "X-After-Seq": String(cursor),
    });
    res.flushHeaders();
    // Synchronous replay and subscription leave no window for a missed event.
    for (let i = cursor - this.attempt + 1; i < end; i++)
      res.write(this.frame(this.run.events[i], i + this.attempt));
    if (this.terminal) return res.end(this.frame(this.terminal, last + 1));
    this.listeners.add(res);
    const heartbeat = setInterval(() => {
      if (!res.destroyed && !res.writableNeedDrain)
        res.write(": keep-alive\n\n");
    }, 12000);
    res.once("close", () => {
      clearInterval(heartbeat);
      this.listeners.delete(res);
    });
  }

  publish(event: RunEvent) {
    const data = this.frame(event, this.run.events.length + this.attempt - 1);
    for (const res of this.listeners) if (!res.destroyed) res.write(data);
  }

  finish(terminal: RunTerminal) {
    this.terminal = terminal;
    const data = this.frame(terminal, this.run.events.length + this.attempt);
    for (const res of this.listeners) if (!res.destroyed) res.end(data);
    this.listeners.clear();
  }
}
