import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  Check,
  ChevronDown,
  Cpu,
  Loader,
  Plus,
  Settings2,
  Trash2,
  X,
} from "lucide-react";
import { createModel, updateModel, deleteModel } from "./api";
import {
  createModelSchema,
  updateModelSchema,
  type Catalog,
} from "../shared/models";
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

export function ModelSettings({
  catalog,
  steps,
  target,
  onChange,
  close,
}: {
  catalog: Catalog;
  steps: Step[];
  target?: Step;
  onChange: (next: Catalog, createdId?: string) => void;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [selected, setSelected] = useState(
    target ? undefined : catalog.models[0]?.id,
  );
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const current = catalog.models.find((p) => p.id === selected);
  const usage = steps.filter((s) => current && s.modelId === current.id).length;
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  function switchTo(id?: string) {
    setSelected(id);
    setError("");
    setSaved("");
  }
  async function perform(action: () => Promise<void>) {
    if (pending) return;
    setPending(true);
    setError("");
    setSaved("");
    try {
      await action();
    } catch (e) {
      setError(
        e instanceof TypeError
          ? "连接失败，请检查本地服务"
          : (e as Error).message,
      );
    } finally {
      setPending(false);
    }
  }
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    const field = (key: string) => String(data.get(key) ?? "").trim();
    const numberField = (key: string) =>
      field(key) ? Number(field(key)) : undefined;
    const values = {
      name: field("name"),
      inputRate: numberField("inputRate"),
      outputRate: numberField("outputRate"),
      maxOutputTokens: numberField("maxOutputTokens"),
      apiKey: field("apiKey") || undefined,
    };
    void perform(async () => {
      if (current) {
        const input = updateModelSchema.safeParse(values);
        if (!input.success)
          throw Error("请检查名称、密钥、最大输出 Token 和单价");
        const next = await updateModel(current.id, input.data);
        form.querySelector<HTMLInputElement>("[name=apiKey]")!.value = "";
        onChange(next);
        setSaved("已更新模型配置");
      } else {
        const input = createModelSchema.safeParse({
          ...values,
          model: field("model"),
          baseUrl: field("baseUrl"),
        });
        if (!input.success)
          throw Error(
            input.error.issues[0].path[0] === "baseUrl"
              ? "请使用 HTTPS 或本机 HTTP 地址，不含账号、密码、查询参数或片段"
              : "请检查名称、模型 ID、密钥、最大输出 Token 和单价，模型 ID 和密钥不能包含空格",
          );
        const next = await createModel(input.data);
        const added = next.models.find((p) => p.name === input.data.name)!;
        onChange(next, added.id);
        setSelected(added.id);
        setSaved("已添加，可在节点下方选择");
      }
    });
  }
  function remove() {
    if (
      !current ||
      !confirm(
        "删除「" +
          current.name +
          "」及其密钥？使用此模型的历史记录仍会保留，但未完成的节点将无法再调用它。",
      )
    )
      return;
    void perform(async () => {
      const next = await deleteModel(current.id);
      onChange(next);
      switchTo(next.models[0]?.id);
      setSaved("已删除模型");
    });
  }
  return (
    <dialog
      className="model-dialog"
      aria-labelledby="model-heading"
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault();
        if (!pending) close();
      }}
    >
      <div className="model-heading">
        <Settings2 size={20} />
        <h3 id="model-heading">模型设置</h3>
        <button
          type="button"
          aria-label="关闭模型设置"
          disabled={pending}
          onClick={close}
        >
          <X />
        </button>
      </div>
      <div className="model-layout">
        <nav aria-label="模型列表">
          <button
            className={!current ? "active" : ""}
            disabled={pending}
            onClick={() => switchTo()}
          >
            <Plus />
            添加模型
          </button>
          {catalog.models.map((p) => (
            <button
              key={p.id}
              disabled={pending}
              className={selected === p.id ? "active" : ""}
              onClick={() => switchTo(p.id)}
            >
              <Cpu />
              <span>
                {p.name}
                <small>{p.model}</small>
              </span>
            </button>
          ))}
          <p>
            默认配置 · {catalog.defaultModel ?? "本地演示"}
            <br />
            {catalog.defaultMaxOutputTokens && (
              <>
                最大输出 {catalog.defaultMaxOutputTokens} Token
                <br />
              </>
            )}
            可在项目 .env 中修改。
          </p>
        </nav>
        <form key={selected ?? "new"} onSubmit={submit} autoComplete="off">
          <h3>{current ? "编辑模型" : "添加模型"}</h3>
          <p>
            {current
              ? "接口和模型 ID 已固定。如需更换，请添加新配置。"
              : "支持 OpenAI 兼容的 Chat Completions 接口。保存时不会调用模型。"}
          </p>
          <fieldset disabled={pending}>
            <div className="model-pair">
              <label>
                显示名称
                <input
                  required
                  name="name"
                  maxLength={48}
                  placeholder="例如 代码审查"
                  defaultValue={current?.name}
                />
              </label>
              <label>
                模型 ID
                <input
                  required
                  name="model"
                  disabled={!!current}
                  maxLength={160}
                  placeholder="例如 gpt-4.1-mini"
                  defaultValue={current?.model}
                />
              </label>
            </div>
            <label>
              接口地址（Base URL）
              <input
                required
                type="url"
                name="baseUrl"
                maxLength={512}
                disabled={!!current}
                defaultValue={current?.baseUrl ?? "https://api.openai.com/v1"}
              />
            </label>
            <label>
              API Key
              <input
                type="password"
                autoComplete="new-password"
                required={!current}
                name="apiKey"
                maxLength={4096}
                placeholder={
                  current ? "已配置，留空保留原密钥" : "输入该接口的密钥"
                }
              />
            </label>
            <p>
              密钥由本地服务端加密保存，不写入工作流。请使用可信的接口地址。
            </p>
            <label>
              模型最大输出 Token
              <input
                name="maxOutputTokens"
                type="number"
                min={1}
                step={1}
                placeholder="留空按角色分配"
                defaultValue={current?.maxOutputTokens}
              />
            </label>
            <p>
              每次调用的输出上限，可在节点中单独覆盖。请按服务商支持的范围设置。
            </p>
            <details
              className="rates"
              open={
                current?.inputRate !== undefined ||
                current?.outputRate !== undefined
              }
            >
              <summary>费用估算 · 可选</summary>
              <p>每百万 token 的美元单价，填齐两项后按服务商返回的用量估算。</p>
              <div className="model-pair">
                <label>
                  输入单价
                  <input
                    name="inputRate"
                    type="number"
                    min="0"
                    step="any"
                    max="1000000"
                    defaultValue={current?.inputRate}
                  />
                </label>
                <label>
                  输出单价
                  <input
                    name="outputRate"
                    type="number"
                    min="0"
                    step="any"
                    max="1000000"
                    defaultValue={current?.outputRate}
                  />
                </label>
              </div>
            </details>
            {usage > 0 && (
              <p>
                当前画布有 {usage} 个节点使用此模型，更换并保存工作流后可删除。
              </p>
            )}
            {error && <p role="alert">{error}</p>}
            {saved && <p role="status">{saved}</p>}
            <div className="model-footer">
              {current && (
                <button type="button" disabled={!!usage} onClick={remove}>
                  <Trash2 />
                  删除模型
                </button>
              )}
              <button className="primary" type="submit">
                {pending ? <Loader className="spin" /> : <Check />}
                {!current && target
                  ? "保存并用于「" + target.label + "」"
                  : "保存模型"}
              </button>
            </div>
          </fieldset>
        </form>
      </div>
    </dialog>
  );
}
