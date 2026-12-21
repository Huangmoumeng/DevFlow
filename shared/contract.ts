import { z } from "zod";

const text = z.string().trim().min(1);
const name = text.regex(/^[A-Za-z_][A-Za-z_0-9]*$/);
const field = z.strictObject({ name, type: text });
export const contractShape = z.strictObject({
  summary: text,
  enums: z.array(z.strictObject({ name, values: z.array(text).min(1) })),
  objects: z
    .array(z.strictObject({ name, fields: z.array(field).min(1) }))
    .min(1),
  endpoints: z
    .array(
      z.strictObject({
        method: z.enum([
          "GET",
          "POST",
          "PUT",
          "PATCH",
          "DELETE",
          "HEAD",
          "OPTIONS",
        ]),
        path: text.regex(/^\/[^\s?#]*$/),
        access: text,
        input: text,
        output: text,
        errors: text,
      }),
    )
    .min(1),
  rules: z.array(text).min(1),
});
export type Contract = z.infer<typeof contractShape>;
const primitives = [
  "string",
  "number",
  "integer",
  "boolean",
  "datetime",
  "uuid",
  "object",
];
export const contractSchema = contractShape.superRefine((c, ctx) => {
  const unique = (values: string[], path: (string | number)[]) => {
    if (new Set(values).size !== values.length)
      ctx.addIssue({ code: "custom", path, message: "名称、枚举值或接口重复" });
  };
  const types = [
    ...primitives,
    ...c.objects.map((o) => o.name),
    ...c.enums.map((e) => e.name),
  ];
  unique(types, ["objects"]);
  const valid = (type: string) =>
    types.includes(type.replace(/(?:\[\])?\??$/, ""));
  for (const [i, e] of c.enums.entries())
    unique(e.values, ["enums", i, "values"]);
  for (const [i, o] of c.objects.entries()) {
    unique(
      o.fields.map((f) => f.name),
      ["objects", i, "fields"],
    );
    for (const [j, f] of o.fields.entries())
      if (!valid(f.type))
        ctx.addIssue({
          code: "custom",
          path: ["objects", i, "fields", j, "type"],
          message: "请使用基础类型或已声明的对象/枚举，可后缀 [] 和 ?",
        });
  }
  unique(
    c.endpoints.map(
      (e) =>
        e.method +
        " " +
        e.path.replace(/\{[^/{}]+\}|:[\w]+/g, ":param").replace(/\/$/, ""),
    ),
    ["endpoints"],
  );
  for (const [i, e] of c.endpoints.entries())
    if (e.output !== "void" && !valid(e.output))
      ctx.addIssue({
        code: "custom",
        path: ["endpoints", i, "output"],
        message: "必须引用已声明的类型或 void",
      });
});
export function contractIssue(issue: z.core.$ZodIssue) {
  const where = issue.path.join(".") || "契约";
  return (
    where +
    " · " +
    (issue.code === "custom"
      ? issue.message
      : "请检查必填字段、类型、名称、方法及路径格式")
  );
}
export const demoContract: Contract = {
  summary: "本地演示 · 仅展示契约格式，未分析实际需求",
  enums: [{ name: "State", values: ["open", "closed"] }],
  objects: [
    {
      name: "Item",
      fields: [
        { name: "id", type: "string" },
        { name: "state", type: "State" },
      ],
    },
  ],
  endpoints: [
    {
      method: "GET",
      path: "/api/items",
      access: "本人",
      input: "无",
      output: "Item[]",
      errors: "401 未登录",
    },
  ],
  rules: ["由服务端校验访问权限"],
};

// Generate declarations only. Quoted keys avoid collisions with TS keywords,
// and no model-authored field is interpolated as executable source.
export function contractTypes(contract: Contract) {
  function typeOf(value: string) {
    const nullable = value.endsWith("?");
    const core = value.replace(/\?$/, "");
    const name = core.replace(/\[\]$/, "");
    const type =
      name === "integer"
        ? "number"
        : name === "uuid" || name === "datetime"
          ? "string"
          : primitives.includes(name)
            ? name
            : `ContractTypes[${JSON.stringify(name)}]`;
    return (
      type + (core.endsWith("[]") ? "[]" : "") + (nullable ? " | null" : "")
    );
  }
  const lines = ["export interface ContractTypes {"];
  for (const e of contract.enums)
    lines.push(
      `  ${JSON.stringify(e.name)}: ${e.values.map((v) => JSON.stringify(v)).join(" | ")};`,
    );
  for (const o of contract.objects) {
    lines.push(`  ${JSON.stringify(o.name)}: {`);
    for (const f of o.fields)
      lines.push(`    ${JSON.stringify(f.name)}: ${typeOf(f.type)};`);
    lines.push("  };");
  }
  lines.push("}", "", "export interface ContractResponses {");
  for (const api of contract.endpoints)
    lines.push(
      `  ${JSON.stringify(api.method + " " + api.path)}: ${api.output === "void" ? "void" : typeOf(api.output)};`,
    );
  return [...lines, "}", ""].join("\n");
}
