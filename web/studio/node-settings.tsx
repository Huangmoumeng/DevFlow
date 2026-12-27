import { Trash2 } from "lucide-react";
import { modelRole } from "../../shared/flow";
import { sampleScript } from "../../shared/tools";
import { OutputSettings } from "../feedback";
import { ModelPicker, type ModelPickerProps } from "../models";
import { NodeLimit } from "../output-limit";
import type { useWorkflowEditor } from "./use-workflow-editor";

type Props = {
  editor: Pick<
    ReturnType<typeof useWorkflowEditor>,
    "current" | "flow" | "edit" | "removeCurrent" | "assignModel"
  >;
  picker: ModelPickerProps;
  openModels: () => void;
  say: (message: string) => void;
};

export function NodeSettings({ editor, picker, openModels, say }: Props) {
  const { current, flow, edit } = editor;
  const { locked, catalog } = picker;
  if (!current) return <p>在画布中选择一个节点进行配置。</p>;
  return (
    <>
      <div className="line">
        <h3>节点设置</h3>
        <button
          disabled={locked || flow.steps.length === 1}
          title="删除节点"
          aria-label="删除节点"
          onClick={editor.removeCurrent}
        >
          <Trash2 />
        </button>
      </div>
      <label>
        节点名称
        <input
          disabled={locked}
          value={current.label}
          onChange={(e) => edit({ label: e.target.value })}
        />
      </label>
      {current.role === "toolPlan" && (
        <>
          <label className="tool-mode">
            请求来源
            <select
              disabled={locked}
              value={current.script !== undefined ? "manual" : "agent"}
              onChange={(e) =>
                edit({
                  script:
                    e.target.value === "manual" ? sampleScript : undefined,
                  modelId: undefined,
                  maxOutputTokens: undefined,
                })
              }
            >
              <option value="agent">模型选择工具 / 本地演示</option>
              <option value="manual">手写 JavaScript</option>
            </select>
          </label>
          <p>
            连接「工具请求 → 人工审批 →
            执行工具」。模型需支持函数调用，可选择文本统计、JSON
            校验或同步脚本。未配置时使用示例脚本。
          </p>
        </>
      )}
      {current.role === "tool" ? (
        <p>
          仅接受已审批的工具请求。脚本在独立的 QuickJS
          环境运行，不能访问文件、终端或网络，结果会传给下游。
        </p>
      ) : current.role === "toolPlan" && current.script !== undefined ? (
        <label>
          沙箱脚本
          <textarea
            className="script-editor"
            disabled={locked}
            spellCheck={false}
            maxLength={8000}
            rows={9}
            value={current.script}
            onChange={(e) => edit({ script: e.target.value })}
          />
          <p>
            使用 input.task、input.context 和 input.upstream。用 return 返回
            JSON 可表示的值。执行上限 250 ms，输出限 8 KiB。
          </p>
        </label>
      ) : current.role === "approval" ? (
        <>
          <label>
            审批说明
            <textarea
              rows={4}
              disabled={locked}
              value={current.prompt}
              onChange={(e) => edit({ prompt: e.target.value })}
            />
          </label>
          <p>
            执行到这里会保存并暂停。通过后沿原记录继续，拒绝则结束本次运行。此节点不调用模型。
          </p>
        </>
      ) : current.role === "static" ? (
        <p>
          只读解析所选 JS/TS 文件，最多列出 8
          条带行号的候选。将下方圆点连接到审查节点，让模型核实、解释并补充。演示模式只展示本地规则结果。
        </p>
      ) : (
        <>
          <div className="model-field">
            <div className="line">
              <span>节点模型</span>
              <button disabled={locked} onClick={openModels}>
                管理模型
              </button>
            </div>
            <ModelPicker step={current} options={picker} />
            {flow.steps.some(
              (s) => modelRole(s) && s.modelId !== current.modelId,
            ) && (
              <button
                className="apply-model"
                disabled={locked}
                onClick={() => {
                  editor.assignModel(current.modelId);
                  say("已应用到全部角色节点。点击保存可保留选择。");
                }}
              >
                应用到全部角色节点
              </button>
            )}
          </div>
          <NodeLimit
            step={current}
            catalog={catalog}
            locked={locked}
            change={(maxOutputTokens) => edit({ maxOutputTokens })}
          />
          <label>
            角色提示词
            <textarea
              rows={5}
              disabled={locked}
              value={current.prompt}
              onChange={(e) => edit({ prompt: e.target.value })}
            />
          </label>
          {current.role !== "toolPlan" && (
            <OutputSettings
              step={current}
              flow={flow}
              locked={locked}
              update={edit}
            />
          )}
        </>
      )}
    </>
  );
}
