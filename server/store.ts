import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { modelStore } from "./models.ts";
import { checkpointIndex, compatible } from "./checkpoints.ts";
import {
  example,
  pageSize,
  progressSchema,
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
  // A second process must not mistake live checkpoints for a crashed run.
  // SQLite releases this separate file lock even after a hard process exit.
  const owner = new DatabaseSync(join(folder, "devflow.lock.sqlite"));
  let db: DatabaseSync | undefined;
  function close() {
    db?.close();
    owner.close();
  }
  try {
    owner.exec("BEGIN EXCLUSIVE");
    db = new DatabaseSync(join(folder, "devflow.sqlite"));
    return { ...prepareStore(db), models: modelStore(db, folder), close };
  } catch (error) {
    close();
    throw error;
  }
}

function prepareStore(db: DatabaseSync) {
  db.exec(
    "CREATE TABLE IF NOT EXISTS docs (id TEXT PRIMARY KEY, body TEXT NOT NULL)",
  );
  const readDraft = db.prepare("SELECT body FROM docs WHERE id='draft'");
  const save = db.prepare("INSERT OR REPLACE INTO docs VALUES (?,?)");
  const getRun = db.prepare("SELECT body FROM docs WHERE id=?");
  // Update in place on resume so history cursors keep their original rowid.
  const finish = db.prepare(`INSERT INTO docs(id, body) VALUES (?, ?)
    ON CONFLICT(id) DO UPDATE SET body=excluded.body`);
  db.exec(`CREATE TABLE IF NOT EXISTS checkpoints (
    run_id TEXT PRIMARY KEY, seq INTEGER NOT NULL, body TEXT NOT NULL
  )`);
  const checkpoint = db.prepare(`INSERT INTO checkpoints VALUES (?, ?, ?)
    ON CONFLICT(run_id) DO UPDATE SET seq=excluded.seq, body=excluded.body`);
  const remove = db.prepare("DELETE FROM checkpoints WHERE run_id=?");
  const pending = db.prepare(
    "SELECT seq, body FROM checkpoints WHERE run_id=?",
  );
  function saveRun(run: Run) {
    if (run.checkpoint) run.checkpoint.index = checkpointIndex(run);
    const body = encode(runSchema.parse(run));
    db.exec("BEGIN IMMEDIATE");
    try {
      finish.run(run.id, body);
      remove.run(run.id);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  function recover(id: string) {
    const row = pending.get(id);
    if (!row) return;
    const run = progressSchema.parse(decode(row.body));
    if (
      !run.checkpoint ||
      run.id !== id ||
      run.events.length !== row.seq ||
      !compatible(run)
    )
      throw Error("Invalid checkpoint");
    run.events.push({
      type: "error",
      code: "interrupted",
      text: "上次运行未正常结束，可从最近一次检查点继续",
    });
    saveRun(run);
  }
  // One server owns this data directory. Never invoke agents during startup.
  for (const row of db
    .prepare("SELECT run_id FROM checkpoints ORDER BY rowid")
    .all())
    recover(String(row.run_id));
  const cursor = db.prepare("SELECT rowid FROM docs WHERE id=?");
  const first = db.prepare(
    "SELECT id, body FROM docs WHERE id!='draft' ORDER BY rowid DESC LIMIT ?",
  );
  const older = db.prepare(
    "SELECT id, body FROM docs WHERE id!='draft' AND rowid < ? ORDER BY rowid DESC LIMIT ?",
  );
  function readRun(id: string) {
    const row = getRun.get(id);
    if (!row) return;
    const run = runSchema.parse(decode(row.body));
    if (run.id !== id) throw Error("Invalid stored run id");
    return run;
  }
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
    checkpoint(run: Run) {
      if (run.checkpoint) run.checkpoint.index = checkpointIndex(run);
      checkpoint.run(
        run.id,
        run.events.length,
        encode(progressSchema.parse(run)),
      );
    },
    saveRun,
    readRun,
    loadRun(id: string) {
      // A previous final history write may have failed after committing nodes.
      recover(id);
      return readRun(id);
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
  };
}
