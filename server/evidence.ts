import {
  defaultReviewChars,
  type ReviewCoverage,
  type RunEvent,
  type Step,
} from "../shared/flow.ts";

export type Evidence = {
  nodeId: string;
  round: number;
  part: number;
  complete: boolean;
  passages: string[];
};
export type Source = {
  nodeId: string;
  round: number;
  part: number;
  output: string;
  allowed: boolean;
};

// Share the available space fairly. Short outputs release their surplus to longer ones.
function allocate(sources: Source[], budget: number) {
  const shares = new Map<Source, number>();
  const eligible = sources
    .filter((s) => s.allowed)
    .sort((a, b) => a.output.length - b.output.length);
  for (const [i, source] of eligible.entries()) {
    const share = Math.min(
      source.output.length,
      Math.floor(budget / (eligible.length - i)),
    );
    shares.set(source, share);
    budget -= share;
  }
  return shares;
}

function keywords(text: string) {
  const result = new Set<string>(
    text.toLowerCase().match(/[a-z0-9_/-]{3,}/g) ?? [],
  );
  for (const match of text.matchAll(/(?=(\p{Script=Han}{2}))/gu))
    result.add(match[1]);
  return result;
}

// For long outputs keep the beginning and end plus a relevant middle passage.
// Always mark samples as partial. Never splice unrelated passages into one quote.
function sample(text: string, limit: number, query: Set<string>) {
  if (limit >= text.length) return [text];
  if (!limit) return [];
  const edge = Math.floor(limit / 4);
  const width = limit - edge * 2;
  const last = text.length - edge - width;
  let best = Math.floor((edge + last) / 2),
    score = 0;
  // Half-overlapping windows keep most matches intact at a window boundary.
  const stride = Math.max(1, Math.floor(width / 2));
  for (
    let start = edge;
    start <= last && width >= 2 && query.size;
    start += stride
  ) {
    let hits = 0;
    for (const word of keywords(text.slice(start, start + width)))
      if (query.has(word)) hits++;
    if (hits > score) {
      score = hits;
      best = start;
    }
  }
  return [
    text.slice(0, edge),
    text.slice(best, best + width),
    text.slice(text.length - edge),
  ]
    .map((section) => section.replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g, ""))
    .filter(Boolean);
}

// Per execution only. Rebuild the index from checkpointed split events on resume.
// A completed parent's own round is authoritative, even for targeted revisions.
export function evidenceIndex(history: readonly RunEvent[]) {
  const plans = new Map<
    string,
    Extract<NonNullable<RunEvent["split"]>, { phase: "plan" }>["plan"]
  >();
  const outputs = new Map<string, Map<number, string>>();
  function record(e: RunEvent) {
    if (e.type === "split" && e.split?.phase === "plan")
      plans.set(e.id + ":" + (e.round ?? 1), e.split.plan);
    if (e.type !== "split" || e.split?.phase !== "part") return;
    const key = e.id + ":" + (e.round ?? 1);
    let parts = outputs.get(key);
    if (!parts) {
      parts = new Map();
      outputs.set(key, parts);
    }
    parts.set(e.split.index, e.split.output);
  }
  history.forEach(record);
  function select(
    gate: Step,
    parents: Step[],
    results: Record<string, RunEvent>,
    queryText: string,
  ) {
    const sources: Source[] = [];
    for (const parent of parents) {
      if (results[parent.id]?.type !== "done") continue;
      const round = results[parent.id].round ?? 1;

      if (parent.modelId === gate.modelId)
        sources.push(...partsFor(parent.id, round));
      else
        for (const part of partsFor(parent.id, round))
          sources.push({ ...part, allowed: false });
    }
    if (sources.length)
      return selectEvidence(
        sources,
        gate.reviewChars ?? defaultReviewChars,
        queryText,
      );
  }
  function partsFor(nodeId: string, round: number): Source[] {
    const parts = outputs.get(nodeId + ":" + round);
    return parts
      ? Array.from(parts, ([index, output]) => ({
          nodeId,
          round,
          part: index + 1,
          output,
          allowed: true,
        }))
      : [];
  }
  return {
    record,
    select,
    partsFor,
    planFor: (id: string, round: number) => plans.get(id + ":" + round),
  };
}

export function selectEvidence(
  sources: Source[],
  budget: number,
  queryText: string,
) {
  const shares = allocate(sources, budget);
  const coverage: ReviewCoverage = {
    parts: sources.length,
    full: 0,
    excerpts: 0,
    chars: 0,
    withheld: 0,
  };
  const evidence: Evidence[] = [];
  let query: Set<string> | undefined;
  for (const s of sources) {
    if (!s.allowed) coverage.withheld++;
    const limit = shares.get(s) ?? 0;
    if (!limit) continue;
    const complete = limit === s.output.length;
    const passages = complete
      ? [s.output]
      : sample(s.output, limit, (query ??= keywords(queryText)));
    if (!passages.length) continue;
    coverage[complete ? "full" : "excerpts"]++;
    coverage.chars += passages.reduce((n, p) => n + p.length, 0);
    evidence.push({
      nodeId: s.nodeId,
      round: s.round,
      part: s.part,
      complete,
      passages,
    });
  }
  return { coverage, evidence };
}
