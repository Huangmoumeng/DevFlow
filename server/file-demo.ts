import type { Contract } from "../shared/contract.ts";
import type { Bundle } from "../shared/project-files.ts";

export const taskContract: Contract = {
  summary: "本地固定示例 · 待办事项增删改查",
  enums: [],
  objects: [
    {
      name: "Task",
      fields: [
        { name: "id", type: "integer" },
        { name: "title", type: "string" },
      ],
    },
  ],
  endpoints: (["GET", "POST", "PUT", "DELETE"] as const).map((method) => ({
    method,
    path:
      method === "PUT" || method === "DELETE" ? "/api/tasks/:id" : "/api/tasks",
    access: "本地单用户",
    input:
      method === "POST" || method === "PUT" ? "{ title: string }" : "无请求体",
    output: method === "GET" ? "Task[]" : method === "DELETE" ? "void" : "Task",
    errors: "400 或 404",
  })),
  rules: ["标题去除前后空白后不能为空"],
};

const backend = `import express from "express";
import { DatabaseSync } from "node:sqlite";
const app = express();
const db = new DatabaseSync("tasks.sqlite");
db.exec("CREATE TABLE IF NOT EXISTS tasks(id INTEGER PRIMARY KEY, title TEXT NOT NULL)");
app.use(express.json());
app.get("/api/tasks", (_, res) => {
  res.json(db.prepare("SELECT id, title FROM tasks ORDER BY id DESC").all());
});
app.post("/api/tasks", (req, res) => {
  const title = req.body?.title;
  if (typeof title !== "string" || !title.trim()) return res.sendStatus(400);
  res.status(201).json(db.prepare("INSERT INTO tasks(title) VALUES (?) RETURNING id,title").get(title.trim()));
});
app.put("/api/tasks/:id", (req, res) => {
  const title = req.body?.title;
  if (typeof title !== "string" || !title.trim()) return res.sendStatus(400);
  const row = db.prepare("UPDATE tasks SET title=? WHERE id=? RETURNING id,title").get(title.trim(), req.params.id);
  if (!row) return res.sendStatus(404);
  res.json(row);
});
app.delete("/api/tasks/:id", (req, res) => {
  const result = db.prepare("DELETE FROM tasks WHERE id=?").run(req.params.id);
  res.sendStatus(result.changes ? 204 : 404);
});
app.listen(3001, "127.0.0.1");
`;
const frontend = `import { useEffect, useState } from "react";
import type { ContractTypes } from "../../shared/contracts";
import "./style.css";

export default function App() {
  const [tasks, setTasks] = useState<ContractTypes["Task"][]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function sync(method?: string, id?: number, title?: string) {
    setBusy(true);
    setError("");
    let saved = false;
    try {
      if (method) {
        const response = await fetch("/api/tasks" + (id ? "/" + id : ""), {
          method, headers: { "Content-Type": "application/json" },
          body: title === undefined ? undefined : JSON.stringify({ title })
        });
        if (!response.ok) throw Error();
        saved = true;
      }
      const list = await fetch("/api/tasks");
      if (!list.ok) throw Error();
      setTasks(await list.json());
    } catch {
      setError(saved ? "已写入，请刷新列表" : "操作失败，请检查服务或输入");
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => { void sync(); }, []);
  return <main>
    <h1>待办事项</h1>
    <button disabled={busy} onClick={() => {
      const title = prompt("新任务")?.trim();
      if (title) void sync("POST", undefined, title);
    }}>添加任务</button>
    <button disabled={busy} onClick={() => void sync()}>刷新</button>
    {error && <p role="alert">{error}</p>}
    {!tasks.length && !busy && !error && <p>暂无任务</p>}
    {tasks.map(t => <article key={t.id}>
      <span>{t.title}</span>
      <button disabled={busy} onClick={() => {
        const title = prompt("编辑任务", t.title)?.trim();
        if (title) void sync("PUT", t.id, title);
      }}>编辑</button>
      <button disabled={busy} onClick={() => void sync("DELETE", t.id)}>删除</button>
    </article>)}
  </main>;
}
`;

export function demoFiles(web: boolean, round: number): Bundle {
  const files = web
    ? [{ path: "frontend/src/App.tsx", content: frontend }]
    : [{ path: "backend/src/index.ts", content: backend }];
  if (web && round === 1)
    files.push({
      path: "frontend/src/style.css",
      content:
        "main{max-width:42rem;margin:10vh auto;font:16px system-ui;color:#213352} article{display:flex;align-items:center;padding:16px 0;border-bottom:1px solid #ddd} span{flex:1} button{padding:8px 14px;margin:4px;cursor:pointer}",
    });
  return { summary: "本地示例 · " + (web ? "待办页面" : "待办接口"), files };
}
