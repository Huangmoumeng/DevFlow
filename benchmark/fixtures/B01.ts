import { check, date, find, integer, reject, serve, text } from "./support.ts";
type Entry = {
  id: number;
  direction: string;
  cents: number;
  category: string;
  date: string;
  note?: string;
};
serve(
  { entries: [] as Entry[], seq: 0 },
  (db, { method, parts: [kind, id], body: b, q }) => {
    const entries = db.entries;
    if (method === "GET") {
      const month = q.get("month");
      check(month && /^\d{4}-(0[1-9]|1[0-2])$/.test(month));
      const rows = entries.filter((e) => e.date.startsWith(month));
      if (kind === "entries")
        return rows
          .filter((e) => !q.has("category") || q.get("category") === e.category)
          .sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id);
      check(kind === "summary", 404);
      let income = 0,
        expense = 0;
      const categories = new Map<string, number>();
      for (const e of rows)
        if (e.direction === "income") income += e.cents;
        else {
          expense += e.cents;
          categories.set(
            e.category,
            (categories.get(e.category) ?? 0) + e.cents,
          );
        }
      return {
        income,
        expense,
        balance: income - expense,
        categories: [...categories]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([category, cents]) => ({ category, cents })),
      };
    }
    if (kind !== "entries") reject(404);
    if (method === "DELETE") {
      entries.splice(entries.indexOf(find(entries, id)), 1);
      return;
    }
    check(b.direction === "income" || b.direction === "expense");
    const fields = {
      direction: b.direction,
      cents: integer(b.cents),
      category: text(b.category),
      date: date(text(b.date)),
      note: typeof b.note === "string" ? b.note.trim() : undefined,
    };
    if (method === "PUT") return Object.assign(find(entries, id), fields);
    check(method === "POST", 404);
    const row = { ...fields, id: ++db.seq };
    entries.push(row);
    return row;
  },
);
