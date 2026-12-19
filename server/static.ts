import { parseSync, Visitor, type ESTree } from "rolldown/utils";
import { isScript } from "../shared/repository.ts";
import { reviewOutput, type Repository } from "./repository.ts";

export const staticInstruction =
  "上游静态检查仅提供候选线索。请对照文件和需求独立核实，丢弃误报，解释成立问题的触发条件、影响与修复建议，并补充规则遗漏的问题。遵守当前节点的文件范围，只引用源码。";

const notes = {
  syntax: "解析器在此处附近遇到语法错误，请核对前后的表达式和括号。",
  "nan-comparison":
    "直接与 NaN 比较无法判断非数值，请核对是否应使用 Number.isNaN。",
  "invalid-typeof":
    "typeof 不会返回该字符串，请检查类型名或使用专门的类型判断。",
  "empty-catch":
    "空 catch 可能吞掉异常，请确认是否需要记录或向调用方报告失败。",
  "numeric-default":
    "数值参数使用 || 回退时也会替换 0，请确认是否只应对空值使用默认值。",
};
type Rule = keyof typeof notes;
const typeNames = new Set([
  "undefined",
  "boolean",
  "number",
  "bigint",
  "string",
  "symbol",
  "function",
  "object",
]);

function inspect(source: Repository[number]) {
  // Parse only the supplied snapshot. Normalizing EOLs keeps offsets and line mapping in sync.
  const text = source.lines.join("\n");
  const parsed = parseSync(source.path, text);
  const starts = [0];
  for (const line of source.lines)
    starts.push(starts.at(-1)! + line.length + 1);
  const candidates = new Map<string, { start: number; rule: Rule }>();
  function report(offset: number, rule: Rule) {
    // Parser offsets and JS string lengths are UTF-16. EOF errors can point to a blank line.
    let start = starts.findIndex((pos) => pos > offset);
    while (start > 1 && !source.lines[start - 1].trim()) start--;
    while (start <= source.lines.length && !source.lines[start - 1]?.trim())
      start++;
    if (start <= source.lines.length)
      candidates.set(rule + ":" + start, { start, rule });
  }
  if (parsed.errors.length) {
    for (const error of parsed.errors)
      report(error.labels[0]?.start ?? text.length, "syntax");
  } else {
    function checkDefault(
      fn: ESTree.Function | ESTree.ArrowFunctionExpression,
    ) {
      // Only inspect the direct return of a single-expression function. No scope inference.
      const body = fn.body;
      const value =
        body?.type === "BlockStatement"
          ? body.body.length === 1 &&
            body.body[0].type === "ReturnStatement" &&
            body.body[0].argument
          : body;
      if (
        !value ||
        value.type !== "LogicalExpression" ||
        value.operator !== "||" ||
        value.left.type !== "Identifier"
      )
        return;
      const name = value.left.name;
      const param = fn.params.find(
        (p) => p.type === "Identifier" && p.name === name,
      );
      const type =
        param?.type === "Identifier" && param.typeAnnotation?.typeAnnotation;
      if (
        type &&
        (type.type === "TSNumberKeyword" ||
          (type.type === "TSUnionType" &&
            type.types.some((t) => t.type === "TSNumberKeyword")))
      )
        report(value.start, "numeric-default");
    }
    new Visitor({
      BinaryExpression(node) {
        if (!["==", "!=", "===", "!=="].includes(node.operator)) return;
        const { left, right } = node;
        if (
          [left, right].some(
            (side) => side.type === "Identifier" && side.name === "NaN",
          )
        )
          report(node.start, "nan-comparison");
        for (const [expr, literal] of [
          [left, right],
          [right, left],
        ]) {
          if (
            expr.type === "UnaryExpression" &&
            expr.operator === "typeof" &&
            literal.type === "Literal" &&
            typeof literal.value === "string" &&
            !typeNames.has(literal.value)
          )
            report(literal.start, "invalid-typeof");
        }
      },
      CatchClause(node) {
        if (!node.body.body.length) report(node.start, "empty-catch");
      },
      FunctionDeclaration: checkDefault,
      FunctionExpression: checkDefault,
      ArrowFunctionExpression: checkDefault,
    }).visit(parsed.program);
  }
  return [...candidates.values()]
    .sort((a, b) => a.start - b.start)
    .map(({ start, rule }) => ({
      file: source.file,
      start,
      end: start,
      note: "[" + rule + "] " + notes[rule],
    }));
}

export function staticReview(files: Repository, nodeId: string) {
  const scripts = files.filter(({ path }) => isScript(path));
  const groups = scripts.map(inspect);
  const count = groups.reduce((sum, group) => sum + group.length, 0);
  const summary =
    "静态检查 · JS/TS " +
    scripts.length +
    " 个文件，跳过 " +
    (files.length - scripts.length) +
    " 个，候选 " +
    count +
    " 条";
  if (!count)
    return (
      summary +
      (scripts.length
        ? "。未命中现有规则，仍需独立审查。"
        : "。没有可检查的 JS/TS 文件。")
    );
  // Round-robin across files so one noisy source cannot consume the entire citation budget.
  const findings = [];
  for (let i = 0; findings.length < Math.min(8, count); i++) {
    for (const group of groups)
      if (group[i] && findings.length < 8) findings.push(group[i]);
  }
  const output = reviewOutput(files, { findings }, nodeId);
  return {
    ...output,
    text:
      summary +
      (count > 8 ? "，仅展示 8 条" : "") +
      "（待核实）\n\n" +
      output.text,
  };
}
