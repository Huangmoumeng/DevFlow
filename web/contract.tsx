import { contractTypes, type Contract } from "../shared/contract";
function download(contract: Contract, format: "json" | "d.ts") {
  const content =
    format === "json"
      ? JSON.stringify(contract, null, 2)
      : contractTypes(contract);
  const href = URL.createObjectURL(
    new Blob([content], { type: "text/plain;charset=utf-8" }),
  );
  const link = document.createElement("a");
  link.download = "contract." + format;
  link.href = href;
  link.click();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}
export function ContractView({ contract }: { contract: Contract }) {
  return (
    <div className="contract-view">
      <p>{contract.summary}</p>
      <div className="contract-exports">
        <button type="button" onClick={() => download(contract, "json")}>
          导出 JSON
        </button>
        <button type="button" onClick={() => download(contract, "d.ts")}>
          导出 TypeScript 类型
        </button>
      </div>

      {contract.endpoints.map((api) => (
        <details key={api.method + api.path}>
          <summary>
            {api.method} {api.path}
          </summary>
          <p>访问范围 · {api.access}</p>
          <p>输入 · {api.input}</p>
          <p>返回 · {api.output}</p>
          <p>错误 · {api.errors}</p>
        </details>
      ))}
      <details>
        <summary>枚举、对象和业务规则</summary>
        {contract.enums.map((v) => (
          <p key={v.name}>
            {v.name} · {v.values.join(" / ")}
          </p>
        ))}
        {contract.objects.map((o) => (
          <p key={o.name}>
            {o.name} · {o.fields.map((f) => f.name + " " + f.type).join("，")}
          </p>
        ))}
        {contract.rules.map((rule, j) => (
          <p key={j}>{rule}</p>
        ))}
      </details>
    </div>
  );
}
