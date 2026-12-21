import { parseSync } from "rolldown/utils";
import type { Evidence } from "./evidence.ts";
import type { ReviewCoverage } from "../shared/flow.ts";
import type { Contract } from "../shared/contract.ts";

type Check = NonNullable<ReviewCoverage["syntax"]>;
type Location = Omit<Check["issues"][number], "kind">;

// The comparisons are review hints, not type checking. Only resolve object
// declarations in the same code block. Never assume what an imported name means.
function* signatures(program: ReturnType<typeof parseSync>["program"]) {
  const declarations = program.body.map((s) =>
    s.type === "ExportNamedDeclaration" ? s.declaration : s,
  );
  const objects = new Set<string>();
  for (const d of declarations) {
    if (
      d?.type === "TSInterfaceDeclaration" ||
      (d?.type === "TSTypeAliasDeclaration" &&
        d.typeAnnotation.type === "TSTypeLiteral")
    )
      objects.add(d.id.name);
  }
  for (const d of declarations) {
    if (
      d?.type !== "TSTypeAliasDeclaration" &&
      d?.type !== "TSInterfaceDeclaration"
    )
      continue;
    const name = d.id.name;
    if (
      d.type === "TSTypeAliasDeclaration" &&
      d.typeAnnotation.type === "TSUnionType"
    ) {
      const literals = d.typeAnnotation.types.map((t) =>
        t.type === "TSLiteralType" &&
        t.literal.type === "Literal" &&
        typeof t.literal.value === "string"
          ? t.literal.value
          : undefined,
      );
      if (!literals.includes(undefined))
        yield {
          name,
          kind: "union" as const,
          values: JSON.stringify([...new Set(literals)].sort()),
          start: d.start,
        };
      continue;
    }
    const members =
      d.type === "TSInterfaceDeclaration"
        ? d.body.body
        : d.typeAnnotation.type === "TSTypeLiteral"
          ? d.typeAnnotation.members
          : [];
    for (const field of members) {
      if (
        field.type !== "TSPropertySignature" ||
        field.computed ||
        field.key.type !== "Identifier"
      )
        continue;
      const t = field.typeAnnotation?.typeAnnotation;
      let values: string;
      if (t?.type === "TSArrayType") values = "array";
      else if (t?.type === "TSTypeLiteral") values = "object";
      else if (
        t?.type === "TSTypeReference" &&
        t.typeName.type === "Identifier"
      ) {
        if (["Array", "ReadonlyArray"].includes(t.typeName.name))
          values = "array";
        else if (objects.has(t.typeName.name)) values = "object";
        else continue;
      } else continue;
      yield {
        name: name + "." + field.key.name,
        kind: "container" as const,
        values,
        start: field.start,
      };
    }
  }
}

// Only inspect intact fenced blocks. Do not execute, resolve imports or infer
// type correctness. An excerpt can cut through an otherwise valid construct.
export function inspectSnippets(evidence: Evidence[], contract?: Contract) {
  const summary: Check = {
    checked: 0,
    issues: [],
  };
  const aliases = new Map<string, { values: string; location: Location }>();
  const flagged = new Set<string>();
  const expected = new Map<string, string>();
  if (contract) {
    for (const e of contract.enums)
      expected.set(e.name, JSON.stringify([...e.values].sort()));
    const objects = new Set(contract.objects.map((o) => o.name));
    for (const o of contract.objects)
      for (const f of o.fields) {
        const type = f.type.replace(/\?$/, "");
        if (type.endsWith("[]")) expected.set(o.name + "." + f.name, "array");
        else if (objects.has(type) || type === "object")
          expected.set(o.name + "." + f.name, "object");
      }
  }
  for (const { nodeId, round, part, complete, passages } of evidence) {
    if (!complete) continue;
    const fences =
      /^ {0,3}```(ts|js|tsx|jsx|typescript|javascript)[ \t]*\r?\n([\s\S]*?)^ {0,3}```[ \t]*\r?$/gim;
    for (const match of passages[0].matchAll(fences)) {
      const lang = match[1]
        .toLowerCase()
        .replace("typescript", "ts")
        .replace("javascript", "js");
      const source = match[2];
      const line = passages[0].slice(0, match.index).split("\n").length + 1;
      summary.checked++;
      try {
        const parsed = parseSync("draft." + lang, source);
        const errors = parsed.errors;
        if (!errors.length) {
          if (lang === "ts" || lang === "tsx")
            for (const { name, kind, values, start } of signatures(
              parsed.program,
            )) {
              const location = {
                nodeId,
                round,
                part,
                line: line + source.slice(0, start).split("\n").length - 1,
              };
              const first = aliases.get(name);
              if (expected.has(name) && expected.get(name) !== values)
                (summary.contractDrift ??= []).push({
                  name,
                  kind,
                  ...location,
                });
              if (!first) aliases.set(name, { values, location });
              else if (
                first.location.nodeId !== nodeId &&
                first.values !== values &&
                !flagged.has(name)
              ) {
                (summary.contractDifferences ??= []).push({
                  name,
                  kind,
                  left: first.location,
                  right: location,
                });
                flagged.add(name);
              }
            }
          continue;
        }
        const offset = errors[0].labels[0]?.start ?? 0;
        const jsx =
          (lang === "ts" || lang === "js") &&
          !parseSync("draft." + lang + "x", source).errors.length;
        summary.issues.push({
          nodeId,
          round,
          part,
          line: line + source.slice(0, offset).split("\n").length - 1,
          kind: jsx ? "jsx_tag" : "syntax",
        });
      } catch {
        summary.issues.push({ nodeId, round, part, line, kind: "unparsed" });
      }
    }
  }
  return summary.checked ? summary : undefined;
}
