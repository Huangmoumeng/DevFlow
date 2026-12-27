import { useRef, useState } from "react";
import { FileCode2, FolderOpen, X } from "lucide-react";
import {
  allowedPath,
  byteSize,
  linesOf,
  locationLabel,
  maxFileBytes,
  maxFiles,
  maxTotalBytes,
  sourceSchema,
  type Citation,
  type Source,
} from "../shared/repository";

export type SelectedFile = Source & { digest: string };
type Candidate = { path: string; file: File };
export type Selection = {
  files: SelectedFile[];
  candidates: Candidate[];
  skipped: number;
};
export const emptySelection: Selection = {
  files: [],
  candidates: [],
  skipped: 0,
};

async function readSource({ path, file }: Candidate): Promise<SelectedFile> {
  // Keep a UTF-8 BOM in the snapshot so its byte digest and exported diff agree.
  const text = new TextDecoder("utf-8", {
    fatal: true,
    ignoreBOM: true,
  }).decode(await file.arrayBuffer());
  const source = sourceSchema.parse({ path, text });
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  const digest = Array.from(new Uint8Array(hash), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
  return { ...source, digest };
}

export function useRepositorySelection() {
  const [selection, onChange] = useState(emptySelection);
  const [reading, onReading] = useState(false);
  return { selection, reading, onChange, onReading };
}

export function RepositoryPicker({
  selection,
  onChange,
  locked,
  report,
  onReading,
}: {
  selection: Selection;
  onChange: (next: Selection) => void;
  locked: boolean;
  report: (message: string) => void;
  onReading: (value: boolean) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const { files, candidates, skipped } = selection;
  const total = files.reduce((n, f) => n + byteSize(f.text), 0);
  const matches = candidates.filter((c) =>
    c.path.toLowerCase().includes(query.trim().toLowerCase()),
  );
  function choose(list: FileList | null) {
    if (!list?.length) return;
    const candidates: Candidate[] = [];
    for (const file of Array.from(list)) {
      const relative = file.webkitRelativePath;
      if (!relative || !allowedPath(relative)) continue;
      const path = relative.split("/").slice(1).join("/");
      if (path && file.size > 0 && file.size <= maxFileBytes)
        candidates.push({ path, file });
    }
    candidates.sort((a, b) => a.path.localeCompare(b.path));
    setQuery("");
    report(candidates.length ? "" : "没有可导入的源文件，请检查格式和大小");
    onChange({
      candidates,
      files: [],
      skipped: list.length - candidates.length,
    });
  }
  async function toggle(candidate: Candidate) {
    const { path, file } = candidate;
    if (files.some((f) => f.path === path)) {
      onChange({ ...selection, files: files.filter((f) => f.path !== path) });
      return;
    }
    if (files.length >= maxFiles || total + file.size > maxTotalBytes)
      return report("最多选择 8 个文件，合计不超过 48 KiB");
    if (files.some((f) => f.path.toLowerCase() === path.toLowerCase()))
      return report("已选中同名文件");
    onReading(true);
    try {
      const source = await readSource(candidate);
      onChange({ ...selection, files: [...files, source] });
      report("");
    } catch {
      report("无法读取文件，请检查 UTF-8 编码、敏感内容及 800 行限制");
    } finally {
      onReading(false);
    }
  }
  return (
    <div className="repository">
      <input
        type="file"
        multiple
        hidden
        aria-label="选择仓库目录"
        disabled={locked}
        ref={(el) => {
          input.current = el;
          if (el) el.webkitdirectory = true;
        }}
        onChange={(e) => {
          choose(e.currentTarget.files);
          e.currentTarget.value = "";
        }}
      />
      <div className="line">
        <button disabled={locked} onClick={() => input.current?.click()}>
          <FolderOpen /> {candidates.length ? "更换仓库" : "只读导入仓库"}
        </button>
        {candidates.length > 0 && (
          <button disabled={locked} onClick={() => onChange(emptySelection)}>
            <X />
            清除
          </button>
        )}
      </div>
      {candidates.length > 0 && (
        <>
          <small>
            已选 {files.length} / {maxFiles} · {(total / 1024).toFixed(1)} / 48
            KiB · 已过滤 {skipped} 项
          </small>
          <input
            type="search"
            aria-label="筛选源文件"
            placeholder="按文件路径筛选"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <div className="file-list">
            {matches.slice(0, 100).map((c) => (
              <label key={c.path}>
                <input
                  type="checkbox"
                  disabled={locked}
                  checked={files.some((f) => f.path === c.path)}
                  onChange={() => void toggle(c)}
                />
                {c.path}
              </label>
            ))}
            {!matches.length && <small>没有匹配项</small>}
            {matches.length > 100 && (
              <small>仅列出前 100 项，请缩小筛选范围。</small>
            )}
          </div>
          {files.map((file) => (
            <details key={file.path}>
              <summary>预览 · {file.path}</summary>
              <pre>
                {linesOf(file.text)
                  .map((line, i) => i + 1 + "  " + line)
                  .join("\n")}
              </pre>
            </details>
          ))}
          <p>
            仅运行时提交勾选的文件。请先检查敏感内容，模型模式会在发送前确认。草稿不保存源码。
          </p>
        </>
      )}
    </div>
  );
}

export function CitationView({
  citation,
  files,
}: {
  citation: Citation;
  files: SelectedFile[];
}) {
  const source = files.find((f) => f.path === citation.path);
  const match = source?.digest === citation.digest;
  return (
    <details className="citation">
      <summary>
        <FileCode2 size={14} /> {locationLabel(citation)}
      </summary>
      {match && source ? (
        <pre>
          {linesOf(source.text)
            .slice(Math.max(0, citation.start - 3), citation.end + 2)
            .map((line, i) => {
              const n = Math.max(1, citation.start - 2) + i;
              return (
                <span
                  key={n}
                  className={
                    n >= citation.start && n <= citation.end ? "cited" : ""
                  }
                >
                  {n} {line}
                  {"\n"}
                </span>
              );
            })}
        </pre>
      ) : (
        <p>
          {source
            ? "文件已变更，无法核对原引用。"
            : "重新勾选同版本的文件可查看原文。"}{" "}
          SHA-256 · {citation.digest.slice(0, 12)}
        </p>
      )}
    </details>
  );
}
