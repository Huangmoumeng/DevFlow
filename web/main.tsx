import { lazy, Suspense, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Workflow } from "lucide-react";
import { LazyBoundary } from "./lazy-boundary";
import "./style.css";

const Studio = lazy(() =>
  import("./studio/studio-shell").then(({ Studio }) => ({ default: Studio })),
);

function AuthGate() {
  const [ready, setReady] = useState(false);
  const [authenticated, setAuthenticated] = useState(false);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    fetch("/api/auth/me", { cache: "no-store" })
      .then((res) => {
        setAuthenticated(res.ok);
        setReady(true);
      })
      .catch(() => {
        setError("无法连接后端，请确认 API 已启动后刷新");
        setReady(true);
      });
  }, []);
  if (!ready)
    return (
      <main>
        <p className="auth-panel">正在检查登录状态…</p>
      </main>
    );
  if (!authenticated)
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
            setAuthenticated(true);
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
  return (
    <LazyBoundary fullPage>
      <Suspense
        fallback={
          <main>
            <p className="auth-panel">正在加载工作台…</p>
          </main>
        }
      >
        <Studio />
      </Suspense>
    </LazyBoundary>
  );
}

createRoot(document.getElementById("root")!).render(<AuthGate />);
