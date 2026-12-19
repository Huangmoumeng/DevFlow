import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, Download, FileDiff, Loader, X } from "lucide-react";
import type { Step } from "../shared/flow";
import { sameTarget, type VerifiedPatch } from "../shared/patch";
import { linesOf, locationLabel, type Citation } from "../shared/repository";
import { requestPatch } from "./api";
import type { SelectedFile } from "./repository";

type Target = {
  runId: string;
  model: boolean;
  node: Step;
  index: number;
  citation: Citation;
};

export function PatchButton(props: Target & { source?: SelectedFile }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        className="patch-action"
        disabled={!props.source}
        title={
          props.source ? "预览、验证并导出差异" : "请先在配置中勾选原版本文件"
        }
        onClick={() => setOpen(true)}
      >
        <FileDiff />
        补丁提案
      </button>
      {open &&
        props.source &&
        createPortal(
          <PatchDialog
            {...props}
            source={props.source}
            close={() => setOpen(false)}
          />,
          document.body,
        )}
    </>
  );
}

function PatchDialog({
  runId,
  model,
  node,
  index,
  citation,
  source,
  close,
}: Target & { source: SelectedFile; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const pending = useRef<AbortController | null>(null);
  const original = linesOf(source.text.replace(/^\uFEFF/, ""))
    .slice(citation.start - 1, citation.end)
    .join("\n");
  const [text, setText] = useState(original);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [proposal, setProposal] = useState<VerifiedPatch>();
  const [approved, setApproved] = useState(false);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => {
      pending.current?.abort();
      element.close();
    };
  }, []);
  function reset() {
    setError("");
    setProposal(undefined);
    setApproved(false);
  }
  async function verify(suggest: boolean) {
    if (pending.current) return;
    if (
      suggest &&
      model &&
      !confirm(
        "将向当前配置的模型发送此文件全文、引用和该节点的审查意见，可能额外计费。请确认有权分享。\n\n" +
          source.path,
      )
    )
      return;
    reset();
    setLoading(true);
    const controller = new AbortController();
    pending.current = controller;
    try {
      const target = {
        nodeId: node.id,
        citationIndex: index,
        source: { path: source.path, text: source.text },
      };
      const patch = await requestPatch(
        runId,
        suggest
          ? { ...target, kind: "suggest", allowModel: model }
          : { ...target, kind: "manual", replacement: text },
        controller.signal,
      );
      if (
        !sameTarget(patch.edit, citation) ||
        (!suggest && patch.edit.replacement !== text)
      )
        throw Error("补丁与当前引用不匹配，请重新验证");
      setText(patch.edit.replacement);
      setProposal(patch);
    } catch (e) {
      if (!controller.signal.aborted)
        setError(
          e instanceof TypeError
            ? "连接失败，请检查服务后重试"
            : (e as Error).message,
        );
    } finally {
      pending.current = null;
      setLoading(false);
    }
  }
  function download() {
    if (!approved || !proposal || source.digest !== proposal.edit.digest)
      return;
    const url = URL.createObjectURL(
      new Blob([proposal.diff], { type: "text/x-patch;charset=utf-8" }),
    );
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = source.path.split("/").pop() + ".patch";
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return (
    <dialog
      ref={dialog}
      className="patch-dialog"
      aria-labelledby="patch-title"
      onCancel={close}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="line">
        <h3 id="patch-title">补丁提案</h3>
        <button onClick={close} aria-label="关闭补丁">
          <X />
        </button>
      </div>
      <strong>{locationLabel(citation)}</strong>
      <small>
        {node.label} · 第 {index + 1} 条引用 · 仅修改内存副本
      </small>
      <div className="patch-edit">
        <div>
          <label>
            原文 · 第{" "}
            {citation.start === citation.end
              ? citation.start
              : citation.start + "–" + citation.end}{" "}
            行
          </label>
          <pre>{original}</pre>
        </div>
        <label>
          替换文本
          <textarea
            aria-label="替换文本"
            placeholder="留空将删除选中的原始行"
            spellCheck={false}
            rows={5}
            value={text}
            disabled={loading}
            onChange={(e) => {
              reset();
              setText(e.target.value);
            }}
          />
        </label>
      </div>
      <div className="patch-tools">
        <button disabled={loading} onClick={() => verify(true)}>
          {loading ? <Loader className="spin" /> : <FileDiff />}
          {model ? "生成模型建议" : "生成演示建议"}
        </button>
        <button
          disabled={loading || text === original}
          onClick={() => verify(false)}
        >
          验证修改
        </button>
      </div>
      <p>只替换引用范围，留空表示删除这些行。手动验证仅在本地服务处理。</p>
      {error && (
        <p role="alert" className="patch-error">
          {error}
        </p>
      )}
      {proposal && (
        <>
          <div className="patch-checks">
            <Check size={16} />
            基线匹配 · 差异回放一致 ·{" "}
            {proposal.syntax === "passed"
              ? "JS/TS 语法通过"
              : "未检查此语言语法"}
          </div>
          <details className="patch-hash">
            <summary>
              SHA-256 · {citation.digest.slice(0, 12)} →{" "}
              {proposal.resultDigest.slice(0, 12)}
            </summary>
            <small>原始文件 {citation.digest}</small>
            <small>修改结果 {proposal.resultDigest}</small>
          </details>
          <pre className="patch-diff" aria-label="统一差异">
            {proposal.diff
              .replace(/\n$/, "")
              .split("\n")
              .map((line, i) => (
                <span
                  key={i}
                  className={
                    i < 2 || line.startsWith("@@")
                      ? "meta"
                      : line.startsWith("+")
                        ? "add"
                        : line.startsWith("-")
                          ? "remove"
                          : ""
                  }
                >
                  {line}
                  {"\n"}
                </span>
              ))}
          </pre>
          <label className="patch-approval">
            <input
              type="checkbox"
              checked={approved}
              onChange={(e) => setApproved(e.target.checked)}
            />
            我已核对差异，确认导出。尚未执行代码或测试。
          </label>
          <button className="primary" disabled={!approved} onClick={download}>
            <Download />
            导出 .patch
          </button>
        </>
      )}
    </dialog>
  );
}
