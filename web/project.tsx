import { lazy, Suspense, useState } from "react";
import { ArrowRight, Sparkles } from "lucide-react";
import type { ProjectMode } from "../shared/project";
import type { Flow } from "../shared/flow";
import { LazyBoundary } from "./lazy-boundary";
import type { Catalog } from "../shared/models";
import "./project.css";

const ProjectDialog = lazy(() => import("./project-dialog"));
export type ProjectOptions = {
  flow: Flow;
  catalog: Catalog;
  defaultMode: string;
  locked: boolean;
  hasFiles: boolean;
  apply: (flow: Flow, start: boolean) => void;
};
export function ProjectStart(props: ProjectOptions) {
  const { locked, hasFiles } = props;
  const [mode, choose] = useState<ProjectMode>("standard");
  const [verify, setVerify] = useState(true);
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return (
    <>
      <button
        className="project-start"
        disabled={locked || hasFiles}
        title={hasFiles ? "请先取消选择审查文件" : undefined}
        onClick={() => setOpen(true)}
      >
        <Sparkles />
        按需求创建全栈项目
        <ArrowRight />
      </button>
      {open && (
        <LazyBoundary onDismiss={close}>
          <Suspense fallback={<p>正在加载项目设置…</p>}>
            <ProjectDialog
              {...props}
              mode={mode}
              choose={choose}
              verify={verify}
              setVerify={setVerify}
              close={close}
            />
          </Suspense>
        </LazyBoundary>
      )}
    </>
  );
}
