import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import {
  example,
  pageSize,
  runSchema,
  validFlowSchema,
  type Flow,
  type Run,
} from "../shared/flow.ts";

const envelope = z.object({ version: z.literal(1), data: z.unknown() });
function decode(body: unknown) {
  const value = JSON.parse(String(body));
  // Original records stored the payload directly. Never guess at a newer version.
  return value && typeof value === "object" && "version" in value
    ? envelope.parse(value).data
    : value;
}
function encode(data: Flow | Run) {
  return JSON.stringify({ version: 1, data });
}

export function openStore(folder: string) {
  mkdirSync(folder, { recursive: true });
  const db = new DatabaseSync(join(folder, "devflow.sqlite"));
  db.exec(
    "CREATE TABLE IF NOT EXISTS docs (id TEXT PRIMARY KEY, body TEXT NOT NULL)",
  );
  const readDraft = db.prepare("SELECT body FROM docs WHERE id='draft'");
  const save = db.prepare("INSERT OR REPLACE INTO docs VALUES (?,?)");
  const cursor = db.prepare("SELECT rowid FROM docs WHERE id=?");
  const first = db.prepare(
    "SELECT id, body FROM docs WHERE id!='draft' ORDER BY rowid DESC LIMIT ?",
  );
  const older = db.prepare(
    "SELECT id, body FROM docs WHERE id!='draft' AND rowid < ? ORDER BY rowid DESC LIMIT ?",
  );
  function draft() {
    const doc = readDraft.get();
    return doc ? validFlowSchema.parse(decode(doc.body)) : example;
  }
  return {
    draft,
    saveDraft(flow: Flow) {
      draft(); // Refuse to overwrite corrupt or unsupported data.
      save.run("draft", encode(flow));
    },
    saveRun(run: Run) {
      save.run(run.id, encode(runSchema.parse(run)));
    },
    history(before?: string) {
      const anchor = before ? cursor.get(before) : undefined;
      if (before && !anchor) return null;
      const rows = anchor
        ? older.all(anchor.rowid, pageSize + 1)
        : first.all(pageSize + 1);
      const runs = rows.slice(0, pageSize).map((row) => {
        const run = runSchema.parse(decode(row.body));
        if (run.id !== row.id) throw Error("Invalid stored run id");
        return run;
      });
      return {
        runs,
        next: rows.length > pageSize ? runs.at(-1)?.id : undefined,
      };
    },
    close: () => db.close(),
  };
}
