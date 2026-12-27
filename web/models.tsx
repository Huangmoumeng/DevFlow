import { ChevronDown, Cpu } from "lucide-react";
import type { Catalog } from "../shared/models";
import type { Step } from "../shared/flow";

export type ModelPickerProps = {
  catalog: Catalog;
  defaultMode: string;
  locked: boolean;
  choose: (stepId: string, modelId?: string) => void;
  add: (stepId: string) => void;
};

export function ModelPicker({
  step,
  options,
  compact = false,
}: {
  step: Step;
  options: ModelPickerProps;
  compact?: boolean;
}) {
  const { catalog, defaultMode, locked, choose, add } = options;
  const profile = catalog.models.find((p) => p.id === step.modelId);
  const fallback =
    defaultMode === "model" ? (catalog.defaultModel ?? "环境模型") : "本地演示";
  return (
    <div
      className={
        "model-select nodrag nopan nowheel" + (compact ? " compact" : "")
      }
      title={
        profile
          ? profile.name + " · " + profile.model + " · " + profile.baseUrl
          : step.modelId
            ? "模型已删除"
            : fallback
      }
    >
      <Cpu size={14} />
      <select
        aria-label={compact ? step.label + "的模型" : "节点模型"}
        disabled={locked}
        value={step.modelId ?? ""}
        onChange={(event) => {
          const value = event.target.value;
          if (value === "add") add(step.id);
          else choose(step.id, value || undefined);
        }}
      >
        <option value="">默认 · {fallback}</option>
        {step.modelId && !profile && (
          <option value={step.modelId} disabled>
            配置已删除
          </option>
        )}
        {catalog.models.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
            {!compact && p.model !== p.name ? " · " + p.model : ""}
          </option>
        ))}
        <option value="add">＋ 添加模型…</option>
      </select>
      <ChevronDown size={14} />
    </div>
  );
}
