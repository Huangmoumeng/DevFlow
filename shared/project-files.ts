import { z } from "zod";
import type { Flow, RunEvent, Step } from "./flow.ts";
import { contractTypes } from "./contract.ts";

const fileSchema = z.strictObject({
  path: z.string().max(200),
  content: z
    .string()
    .refine((s) => s.trim().length > 0 && !/[\0\uD800-\uDFFF]/u.test(s)),
});
const changeSchema = z.strictObject({
  summary: z.string().trim().min(1),
  files: z.array(fileSchema),
  deleted: z.array(fileSchema.shape.path).optional(),
});
// Persisted events contain a complete snapshot plus this round's deletions.
export const bundleSchema = changeSchema.extend({
  files: z.array(fileSchema).min(1),
});
export type Bundle = z.infer<typeof bundleSchema>;
export const entries = {
  web: "frontend/src/App.tsx",
  api: "backend/src/index.ts",
};
const reserved = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i;

export function mergeFiles(
  role: Step["role"],
  raw: unknown,
  previous?: Bundle,
): Bundle {
  if (role !== "web" && role !== "api") throw Error("项目文件仅支持前后端节点");
  const parsed = changeSchema.safeParse(raw);
  if (
    !parsed.success ||
    (!parsed.data.files.length && !parsed.data.deleted?.length)
  )
    throw Error(
      "需要非空 summary、files 数组与可选 deleted 路径数组。至少提交一个完整文件或删除一个旧文件。",
    );
  const deleted = parsed.data.deleted ?? [];
  const removed = new Set(deleted);
  if (removed.size !== deleted.length) throw Error("deleted 包含重复路径");
  if (removed.has(entries[role])) throw Error("不能删除项目入口");
  const prefix = role === "web" ? "frontend/src/" : "backend/src/";
  const files = new Map<string, Bundle["files"][number]>();
  function apply(batch: Bundle["files"]) {
    const changed = new Set<string>();
    for (const [index, file] of batch.entries()) {
      const parts = file.path.split("/");
      if (
        !file.path.startsWith(prefix) ||
        !parts.every(
          (p) =>
            /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(p) &&
            !p.endsWith(".") &&
            !reserved.test(p),
        ) ||
        !(role === "web" ? /\.(tsx?|css)$/ : /\.ts$/).test(file.path)
      )
        throw Error(
          "files[" +
            index +
            "].path 仅允许 " +
            prefix +
            (role === "web" ? " 下 .ts/.tsx/.css" : " 下 .ts") +
            " 源码，移除其他目录、配置文件和文档。使用英文、数字、下划线、连字符和正斜线",
        );
      const key = file.path.toLowerCase();
      if (/^frontend\/src\/(main\.tsx?|app\.ts)(\/|$)/.test(key))
        throw Error("main.tsx 由系统生成，请提供 App.tsx");
      if (
        changed.has(key) ||
        (files.has(key) && files.get(key)!.path !== file.path)
      )
        throw Error("文件路径重复或大小写冲突");
      changed.add(key);
      files.set(key, file);
    }
  }
  apply(previous?.files ?? []);
  for (const path of deleted) {
    const key = path.toLowerCase();
    if (files.get(key)?.path !== path)
      throw Error(
        "deleted 只允许当前节点上一轮存在的文件，路径大小写须完全一致",
      );
    files.delete(key);
  }
  const removedKeys = new Set(deleted.map((p) => p.toLowerCase()));
  if (parsed.data.files.some((f) => removedKeys.has(f.path.toLowerCase())))
    throw Error("同一路径不能同时写入和删除");
  apply(parsed.data.files);
  const directories = new Map<string, string>();
  for (const file of files.values()) {
    const parts = file.path.split("/");
    while (parts.length > 1) {
      parts.pop();
      const dir = parts.join("/");
      const key = dir.toLowerCase();
      if (
        files.has(key) ||
        (directories.has(key) && directories.get(key) !== dir)
      )
        throw Error("文件和目录路径冲突");
      directories.set(key, dir);
    }
  }
  if (files.get(entries[role].toLowerCase())?.path !== entries[role])
    throw Error("缺少入口 " + entries[role]);
  return {
    summary: parsed.data.summary,
    files: [...files.values()],
    ...(deleted.length ? { deleted } : {}),
  };
}

const json = (v: unknown) => JSON.stringify(v, null, 2) + "\n";
const config = {
  compilerOptions: {
    target: "ES2022",
    module: "ESNext",
    moduleResolution: "Bundler",
    strict: true,
    skipLibCheck: true,
    noEmit: true,
    jsx: "react-jsx",
    allowImportingTsExtensions: true,
  },
  include: ["src", "../shared"],
};
const base = { private: true, type: "module" };
const dev = { typescript: "~5.9.3", "@types/node": "^24.0.0" };
export function scaffold() {
  return {
    "frontend/package.json": json({
      ...base,
      scripts: {
        dev: "vite",
        check: "tsc --noEmit",
        build: "tsc --noEmit && vite build",
      },
      dependencies: { react: "^19.0.0", "react-dom": "^19.0.0" },
      devDependencies: {
        ...dev,
        "@types/react": "^19.0.0",
        "@types/react-dom": "^19.0.0",
        vite: "^7.0.0",
      },
    }),
    "frontend/index.html":
      '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>DevFlow App</title></head><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>\n',
    "frontend/vite.config.ts":
      'export default { server: { host:"127.0.0.1", proxy: { "/api": "http://127.0.0.1:3001" } } };\n',
    "frontend/src/main.tsx":
      'import { createRoot } from "react-dom/client";\nimport App from "./App";\ncreateRoot(document.getElementById("root")!).render(<App />);\n',
    "frontend/tsconfig.json": json(config),
    "backend/package.json": json({
      ...base,
      scripts: { dev: "tsx src/index.ts", check: "tsc --noEmit" },
      dependencies: { express: "^5.1.0" },
      devDependencies: { ...dev, "@types/express": "^5.0.0", tsx: "^4.20.0" },
    }),
    "backend/tsconfig.json": json(config),
    "README.md":
      "# DevFlow 项目源码\n\n代码尚未经过运行验证。先审查源码，在隔离环境中使用 Node.js 24。分别在 backend 与 frontend 目录执行 npm install 和 npm run check。先在 backend 执行 npm run dev，再在另一终端的 frontend 执行 npm run dev，访问 Vite 提示的本地地址。/api 代理到 127.0.0.1:3001。\n\n共享类型见 shared/contracts.ts，接口约定见 shared/contract.json，文件来源与轮次见 manifest.json。\n",
  };
}

export function assembleProject(flow: Flow, events: RunEvent[], runId: string) {
  if (
    events.at(-1)?.type !== "finish" ||
    events.some((e) => e.approval?.choice === "reject")
  )
    throw Error("项目尚未完成");
  const contract = events.findLast(
    (e) => e.type === "done" && e.contract,
  )?.contract;
  if (!contract) throw Error("缺少共享契约");
  const contents = projectContents(flow, events, contract);
  const verification = events.findLast(
    (e) => e.type === "done" && e.verification,
  )?.verification;
  const accepted = !events.some((e) => e.branch === "fail");
  const execution = verification
    ? verification.checks.some((r) => r.error)
      ? "failed"
      : "passed"
    : "unverified";
  if (verification)
    contents["README.md"] = contents["README.md"].replace(
      "代码尚未经过运行验证。",
      execution === "passed"
        ? "已通过隔离类型检查、构建、启动和首页冒烟。业务行为仍需验证。"
        : "隔离验证失败，详情见 manifest.json。",
    );
  contents["manifest.json"] = json({
    ...JSON.parse(contents["manifest.json"]),
    runId,
    review: accepted ? "no-rejection" : "failed",
    execution,
    verification,
  });
  return { contents, accepted, execution, verification };
}
export function projectContents(
  flow: Flow,
  events: RunEvent[],
  contract: NonNullable<RunEvent["contract"]>,
) {
  const contents: Record<string, string> = {
    ...scaffold(),
    "shared/contracts.ts": contractTypes(contract),
    "shared/contract.json": json(contract),
  };
  const versions = new Map<string, { nodeId: string; round: number }>();
  const deletions: { path: string; nodeId: string; round: number }[] = [];
  const roles = new Set<string>();
  for (const step of flow.steps.filter((s) => s.format === "files")) {
    const done = events.filter((e) => e.type === "done" && e.id === step.id);
    if (!done.length) continue;
    roles.add(step.role);
    for (const e of done) {
      // Runtime verification has only the latest event, export has all rounds.
      // Never replay a delta against an already merged snapshot.
      const snapshot = bundleSchema.parse(JSON.parse(e.text!));
      const bundle = mergeFiles(step.role, {
        summary: snapshot.summary,
        files: snapshot.files,
      });
      const live = new Set(bundle.files.map((f) => f.path));
      for (const [path, owner] of versions) {
        if (owner.nodeId === step.id && !live.has(path)) {
          versions.delete(path);
          delete contents[path];
          deletions.push({ path, nodeId: step.id, round: e.round ?? 1 });
        }
      }
      for (const { path, content } of bundle.files) {
        const owner = versions.get(path);
        if (
          path.toLowerCase() === "frontend/src/main.tsx" ||
          (owner && owner.nodeId !== step.id)
        )
          throw Error("项目文件归属冲突");
        if (contents[path] !== content)
          versions.set(path, { nodeId: step.id, round: e.round ?? 1 });
        contents[path] = content;
      }
    }
  }
  if (!roles.has("web") || !roles.has("api"))
    throw Error("需要前端和后端的完整文件输出");
  contents["manifest.json"] = json({
    version: 1,
    ...(deletions.length ? { deletions } : {}),
    files: Object.keys(contents)
      .sort()
      .map((path) => ({
        path,
        ...(versions.get(path) ?? { source: "scaffold" }),
      })),
  });
  return contents;
}
