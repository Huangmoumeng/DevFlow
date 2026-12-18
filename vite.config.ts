import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import { listenOptions } from "./server/config.ts";

export default defineConfig(({ mode }) => {
  const { hostname, port } = listenOptions(
    loadEnv(mode, import.meta.dirname, ["HOST", "PORT"]),
  );
  return {
    plugins: [react()],
    build: { outDir: "dist/web" },
    server: {
      host: "127.0.0.1",
      port: 5173,
      strictPort: true,
      proxy: { "/api": `http://${hostname}:${port}` },
      fs: {
        deny: [".env", ".env.*", "**/.git/**", "**/.data/**", "**/*.sqlite*"],
      },
    },
  };
});
