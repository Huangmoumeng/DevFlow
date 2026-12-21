import { useMemo, useState } from "react";
import type { Flow, RunEvent } from "../shared/flow";
import { assembleProject, bundleSchema } from "../shared/project-files";
import "./project-export.css";

function Tree({ contents }: { contents: Record<string, string> }) {
  const paths = Object.keys(contents).sort();
  const [selected, set] = useState("");
  const path = paths.includes(selected) ? selected : paths[0];
  return (
    <div className="file-tree">
      <div aria-label="项目文件列表">
        {paths.map((p) => (
          <button
            key={p}
            type="button"
            aria-pressed={path === p}
            onClick={() => set(p)}
          >
            {p}
          </button>
        ))}
      </div>
      <strong>{path}</strong>
      <pre tabIndex={0}>{contents[path]}</pre>
    </div>
  );
}

export function FileRound({ text }: { text: string }) {
  const [open, set] = useState(false);
  try {
    const data = bundleSchema.parse(JSON.parse(text));
    return (
      <details onToggle={(e) => set(e.currentTarget.open)}>
        <summary>
          {data.summary} · {data.files.length} 个文件
          {!!data.deleted?.length && " · 已删除 " + data.deleted.length + " 个"}
        </summary>
        {!!data.deleted?.length && <p>本轮已删除 {data.deleted.join("、")}</p>}
        {open && (
          <Tree
            contents={Object.fromEntries(
              data.files.map((f) => [f.path, f.content]),
            )}
          />
        )}
      </details>
    );
  } catch {
    return <p>无法读取本轮源码</p>;
  }
}

type Props = { flow: Flow; events: RunEvent[]; runId: string };
function Preview({ flow, events, runId }: Props) {
  const [error, set] = useState(false);
  const output = useMemo(() => {
    try {
      return assembleProject(flow, events, runId);
    } catch {
      return null;
    }
  }, [flow, events, runId]);
  if (!output) return <p>源码不完整或路径冲突，无法导出。</p>;
  const { contents, accepted } = output;
  async function download() {
    try {
      const { zipSync, strToU8 } = await import("fflate");
      const zip = zipSync(
        Object.fromEntries(
          Object.entries(contents).map(([p, v]) => [p, strToU8(v)]),
        ),
      );
      const a = document.createElement("a");
      a.href = URL.createObjectURL(
        new Blob([new Uint8Array(zip)], { type: "application/zip" }),
      );
      a.download = "devflow-" + runId + ".zip";
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 30000);
      set(false);
    } catch {
      set(true);
    }
  }
  return (
    <>
      <p>
        {Object.keys(contents).length} 个文件 ·{" "}
        {accepted ? "" : "验收未通过 · "}
        {output.execution === "passed"
          ? "隔离验证通过 · 已检查类型、构建、启动和首页。业务功能需单独验证。"
          : output.execution === "failed"
            ? "隔离验证失败，请在联调验收中查看诊断。"
            : "未经运行验证，请先审查并在隔离环境中使用。"}
      </p>
      <button type="button" onClick={download}>
        下载项目 ZIP
      </button>
      {error && <p role="alert">压缩失败，请重试。</p>}
      <Tree contents={contents} />
    </>
  );
}
export function ProjectExport(props: Props) {
  const [open, set] = useState(false);
  if (
    !props.flow.steps.some((s) => s.format === "files") ||
    props.events.at(-1)?.type !== "finish" ||
    props.events.some((e) => e.approval?.choice === "reject")
  )
    return null;
  return (
    <details
      className="project-export"
      onToggle={(e) => set(e.currentTarget.open)}
    >
      <summary>项目源码预览与导出</summary>
      {open && <Preview {...props} />}
    </details>
  );
}
