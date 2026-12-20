import { createHash } from "node:crypto";
import {
  committed,
  resumedOutput,
  type CheckpointIndex,
  type Run,
} from "../shared/flow.ts";

function digest(value: unknown) {
  const json = JSON.stringify(value, (_k, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, v[k]]),
        )
      : v,
  );
  return createHash("sha256").update(json).digest("hex");
}
export function manifestHash(
  files: { path: string; digest: string }[] | undefined,
) {
  return files ? digest(files) : undefined;
}

// Derive a compact index from the immutable event log. Versions reference
// the original SSE frames, so no source text or duplicate drafts are stored.
export function checkpointIndex(run: Run): CheckpointIndex {
  const cp = run.checkpoint!;
  const sourceHash = cp.files
    ? manifestHash(cp.files)
    : run.events.at(-1)?.type === "finish"
      ? cp.index?.sourceHash
      : undefined;
  const snapshotHash = digest([
    run.flow,
    run.mode,
    run.defaultMode,
    sourceHash,
  ]);
  const entries: CheckpointIndex["entries"] = [];
  const latest = new Map<string, string>();
  let attempt = 1;
  for (const [i, event] of run.events.entries()) {
    if (event.type === "error" || event.type === "pause") attempt++;
    if (!committed(event)) continue;
    const nodeId = event.id!;
    const round = event.round ?? 1;
    const incoming = run.flow.links.filter((e) => e.target === nodeId);
    const feedback =
      round > 1
        ? run.flow.links.find(
            (e) =>
              e.source === nodeId &&
              run.flow.steps.some((s) => s.id === e.target && s.maxRevisions),
          )
        : undefined;
    const override = resumedOutput(run, nodeId, attempt);
    const inputHash = digest([
      snapshotHash,
      nodeId,
      round,
      incoming.map((e) => [e.source, latest.get(e.source)]),
      latest.get(nodeId),
      feedback && latest.get(feedback.target),
      ...(override === undefined ? [] : [override.maxOutputTokens]),
      ...(override?.disableThinking ? ["thinking-off"] : []),
      ...(override?.conciseFrontend ? ["concise-frontend"] : []),
    ]);
    const outputHash = digest(event);
    entries.push({
      nodeId,
      round,
      attempt,
      seq: i + attempt,
      inputHash,
      outputHash,
    });
    latest.set(nodeId, digest([inputHash, outputHash]));
  }
  return {
    version: 2,
    revision: run.events.length + cp.attempt - 1,
    snapshotHash,
    sourceHash,
    // Omit the new field for existing v2 histories and keep previous versions stable.
    logHash: digest([
      cp.attempt,
      run.events,
      ...(cp.outputOverrides ? [cp.outputOverrides] : []),
    ]),
    entries,
  };
}
export function compatible(run: Run) {
  const index = run.checkpoint?.index;
  // Existing records predate the index. Upgrade them on the next write.
  return (
    !index || JSON.stringify(index) === JSON.stringify(checkpointIndex(run))
  );
}
