import {
  defaultCallSeconds,
  idleTimeoutMs,
  maxCallSeconds,
  maxRunMinutes,
  defaultSplitLimit,
  defaultHandoffChars,
  maxRepairs,
  type ExecutionSettings,
} from "../shared/execution";

const focused =
  "先完成一条可验证的核心用户路径。每个角色只交付自己的部分，复用上游结论。实现只展示关键代码和接口，省略脚手架及重复样板。列出后续任务；验收聚焦本轮范围。";

export function ExecutionPanel({
  eligible,
  value = {},
  defaultMs = defaultCallSeconds * 1000,
  locked,
  update,
}: {
  eligible: number;
  value?: ExecutionSettings;
  defaultMs?: number;
  locked: boolean;
  update: (next?: ExecutionSettings) => void;
}) {
  const { instructions, callSeconds, runMinutes, splitLimit } = value;
  const splitting = splitLimit !== undefined;
  const validSplit =
    splitLimit !== undefined &&
    Number.isSafeInteger(splitLimit) &&
    splitLimit >= 2;
  const call = callSeconds ?? defaultMs / 1000;
  function change(patch: ExecutionSettings) {
    const next = { ...value, ...patch };
    update(Object.values(next).some((v) => v !== undefined) ? next : undefined);
  }
  const idle = Math.ceil(idleTimeoutMs(call * 1000) / 1000);
  return (
    <details className="execution-panel">
      <summary>
        统一要求与超时设置
        {splitting ? " · 已开启拆分" : " · 自动拆分"}
        <small>
          单次 {call} 秒 ·{" "}
          {runMinutes ? "总时限 " + runMinutes + " 分钟" : "不限总时长"}
        </small>
      </summary>
      <label>
        工作流统一要求
        <textarea
          rows={4}
          disabled={locked}
          value={instructions ?? ""}
          placeholder="例如，本轮只做登录和订单查询。前端使用 Vue 3，后端使用 Spring Boot。"
          onChange={(e) =>
            change({ instructions: e.target.value || undefined })
          }
        />
      </label>
      <button
        type="button"
        disabled={locked || !!instructions?.includes(focused)}
        onClick={() =>
          change({
            instructions: [instructions, focused].filter(Boolean).join("\n"),
          })
        }
      >
        追加「精简交付」要求
      </button>
      <p>
        自动发给所有模型节点。适合写本轮范围、技术栈和交付要求，不会改写节点提示词。请勿输入密钥。
      </p>
      <div className="split-settings">
        <label className="split-toggle">
          <input
            type="checkbox"
            disabled={locked}
            checked={splitting}
            onChange={(e) =>
              change({
                splitLimit: e.target.checked ? defaultSplitLimit : undefined,
              })
            }
          />
          自动拆分任务
        </label>
        {splitting && (
          <>
            <label>
              每个节点最多拆成
              <input
                type="number"
                min={2}
                step={1}
                aria-invalid={!validSplit}
                value={Number.isNaN(splitLimit) ? "" : splitLimit}
                disabled={locked}
                onChange={(e) => change({ splitLimit: e.target.valueAsNumber })}
              />
            </label>
            <p>
              {!validSplit
                ? "请输入至少为 2 的整数。"
                : eligible
                  ? "当前有 " +
                    eligible +
                    " 个适用节点。每个节点每轮先规划一次，再逐项调用，最多 " +
                    (1 + splitLimit) +
                    " 次（不含格式修复和重试），可能增加费用。已保存的子任务可以续用。"
                  : "当前没有适用节点。请给文本节点选模型并开启参与拆分。结构化输出和文件审查不拆分。"}
            </p>
            <label>
              子任务正文预算（字符）
              <input
                type="number"
                step={1}
                min={0}
                disabled={locked}
                placeholder={String(defaultHandoffChars)}
                value={value.handoffChars ?? ""}
                onChange={(e) =>
                  change({
                    handoffChars:
                      e.target.value === ""
                        ? undefined
                        : e.target.valueAsNumber,
                  })
                }
              />
            </label>
            <p>
              每次只补充本节点声明依赖的正文。返工规划时核对上一版。留空默认{" "}
              {defaultHandoffChars} 字符，超出时节选，填 0
              只用摘要。正文会增加输入费用。
            </p>
          </>
        )}
      </div>
      <div className="split-settings">
        <strong>结构化输出</strong>
        <label>
          格式错误自动修复
          <select
            disabled={locked}
            value={value.repairLimit ?? maxRepairs}
            onChange={(e) => change({ repairLimit: Number(e.target.value) })}
          >
            <option value={0}>不修复</option>
            <option value={1}>最多 1 次</option>
            <option value={2}>最多 2 次（默认）</option>
          </select>
        </label>
        <p>
          校验未通过时，将错误和上次输出片段发回同一模型，额外调用可能产生费用。
        </p>
        <label className="split-toggle">
          <input
            type="checkbox"
            disabled={locked}
            checked={!!value.promptOnly}
            onChange={(e) =>
              change({ promptOnly: e.target.checked || undefined })
            }
          />
          仅用提示词约束 JSON
        </label>
        <p>
          默认优先请求 JSON Schema。模型接口不兼容时可勾选，服务端仍会校验。
        </p>
        <label className="split-toggle">
          <input
            type="checkbox"
            disabled={locked}
            checked={!!value.allowTextFallback}
            onChange={(e) =>
              change({ allowTextFallback: e.target.checked || undefined })
            }
          />
          允许普通方案降级为文本
        </label>
        <p>
          开启后，摘要和要点校验失败时会保存最后一次正文并传给下游。条件、拆分计划、工具和仓库审查始终严格校验。
        </p>
      </div>
      <div className="time-fields">
        <label>
          单次模型调用（秒）
          <input
            type="number"
            min={1}
            max={maxCallSeconds}
            step={1}
            placeholder={String(defaultMs / 1000)}
            value={callSeconds ?? ""}
            disabled={locked}
            onChange={(e) =>
              change({
                callSeconds:
                  e.target.value === "" ? undefined : e.target.valueAsNumber,
              })
            }
          />
        </label>
        <label>
          总时限（分钟）
          <input
            type="number"
            min={1}
            max={maxRunMinutes}
            step={1}
            placeholder="不限"
            value={runMinutes ?? ""}
            disabled={locked}
            onChange={(e) =>
              change({
                runMinutes:
                  e.target.value === "" ? undefined : e.target.valueAsNumber,
              })
            }
          />
        </label>
      </div>
      <p>
        总时限留空时，持续有进展就会继续。连续 {idle}{" "}
        秒没有节点或子任务进度会停止。截断重试刷新空闲计时，总时限不变。每次续跑重新计时，等待人工审批不计时。
      </p>
    </details>
  );
}
