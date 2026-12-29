import { lazy, Suspense, useState } from "react";
import { FileDiff } from "lucide-react";
import { createPortal } from "react-dom";
import { LazyBoundary } from "./lazy-boundary";
import type { Target } from "./patch-dialog";
import type { SelectedFile } from "./repository";
const PatchDialog = lazy(() => import("./patch-dialog"));
export function PatchButton(props: Target & { source?: SelectedFile }) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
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
      {open && props.source && (
        <LazyBoundary onDismiss={close}>
          <Suspense fallback={<p>正在加载补丁预览…</p>}>
            {createPortal(
              <PatchDialog {...props} source={props.source} close={close} />,
              document.body,
            )}
          </Suspense>
        </LazyBoundary>
      )}
    </>
  );
}
