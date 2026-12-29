import { useEffect, useState, type ComponentType } from "react";
import { createRoot } from "react-dom/client";
import { Workflow } from "lucide-react";
import { LazyBoundary } from "./lazy-boundary";
import "./style.css";

function AuthGate() {
  const [view, setView] = useState<
    "checking" | "login" | "loading" | "failed" | ComponentType
  >("checking");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  // Keep a single loading view during the authenticated import. Mounting
  // another Suspense fallback here can delay the first workspace commit.
  async function loadStudio() {
    setView("loading");
    try {
      const { Studio } = await import("./studio/studio-shell");
      setView(() => Studio);
    } catch {
      setView("failed");
    }
  }
  useEffect(() => {
    fetch("/api/auth/me", { cache: "no-store" })
      .then((res) => {
        if (res.ok) return loadStudio();
        setView("login");
      })
      .catch(() => {
        setError("无法连接后端，请确认 API 已启动后刷新");
        setView("login");
      });
  }, []);
  if (view === "failed") throw new Error("Workspace unavailable");
  if (view === "checking" || view === "loading")
    return (
      <main>
        <p className="auth-panel">
          {view === "checking" ? "正在检查登录状态…" : "正在加载工作台…"}
        </p>
      </main>
    );
  if (view === "login")
    return (
      <main>
        <form
          className="auth-panel"
          onSubmit={async (event) => {
            event.preventDefault();
            setError("");
            const response = await fetch("/api/auth/login", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ username, password }),
            });
            if (!response.ok) {
              const body = (await response.json().catch(() => null)) as {
                error?: string;
              } | null;
              setError(body?.error ?? "登录失败");
              return;
            }
            setPassword("");
            await loadStudio();
          }}
        >
          <div className="brand">
            <Workflow size={21} />
          </div>
          <h1>DevFlow 登录</h1>
          <label>
            用户名
            <input
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoComplete="username"
            />
          </label>
          <label>
            密码
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
            />
          </label>
          {error && <p className="failure">{error}</p>}
          <button type="submit">登录</button>
        </form>
      </main>
    );
  const Studio = view;
  return <Studio />;
}

createRoot(document.getElementById("root")!).render(
  <LazyBoundary>
    <AuthGate />
  </LazyBoundary>,
);
