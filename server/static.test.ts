import { test } from "node:test";
import assert from "node:assert/strict";
import { staticReview } from "./static.ts";
import { indexSources } from "./repository.ts";
import {
  staticStep,
  validateGraph,
  example,
  runEventSchema,
} from "../shared/flow.ts";

test("local checks use syntax and AST, preserve UTF-16 line locations and never echo source", () => {
  const files = indexSources([
    {
      path: "nested/view.tsx",
      text: [
        "\uFEFF// 中文 🧩 try {} catch {}",
        "const title = 'secretMarker === NaN';",
        "const ok = <p>{title}</p>;",
        "const failed = NaN !== output;",
        "try { work() } catch (e) { }",
        "const bad = 'array' === typeof list;",
        "const size = (n: number | null) => n || 2;",
      ].join("\r\n"),
    },
    { path: "broken.js", text: "// secretMarker 中文 🧩\r\nlet a = ;\r\n" },
    { path: "other.py", text: "try: pass" },
    { path: "eof.mts", text: "function example() {\n\n" },
  ]);
  const result = staticReview(files, "n1");
  assert.deepEqual(result, staticReview(files, "n1"));
  assert.ok(typeof result !== "string");
  const { text, citations } = result;
  assert.deepEqual(
    citations.map((c) => [c.path, c.start]),
    [
      ["nested/view.tsx", 4],
      ["broken.js", 2],
      ["eof.mts", 1],
      ["nested/view.tsx", 5],
      ["nested/view.tsx", 6],
      ["nested/view.tsx", 7],
    ],
  );
  for (const c of citations)
    assert.equal(c.digest, files.find((f) => f.path === c.path)!.digest);
  for (const rule of [
    "syntax",
    "empty-catch",
    "nan-comparison",
    "invalid-typeof",
    "numeric-default",
  ])
    assert.ok(text.includes("[" + rule + "]"));
  assert.doesNotMatch(text, /secretMarker|Unexpected token/);
  runEventSchema.parse({ type: "done", id: "n1", ...result });
});

test("no synthetic references for clean or unsupported input; cap references fairly", () => {
  function scan(text: string, path = "input.js") {
    return staticReview(indexSources([{ path, text }]), "n1");
  }
  assert.match(
    String(
      scan(
        "const s = 'x === NaN'; // catch {}\nif (typeof s === 'string') use(s); try {} catch (e) { log(e); }",
      ),
    ),
    /候选 0 条/,
  );
  assert.match(String(scan("throw", "a.md")), /没有可检查/);
  assert.match(
    String(scan("function name(s: string) { return s || 'ok'; }", "a.ts")),
    /候选 0 条/,
  );
  const result = staticReview(
    indexSources([
      { path: "many.cjs", text: "x === NaN; x === NaN;\n".repeat(10) },
      { path: "one.jsx", text: "try {} catch {}" },
    ]),
    "n1",
  );
  assert.ok(typeof result !== "string");
  assert.equal(result.citations.length, 8);
  assert.equal(result.citations[1].path, "one.jsx");
  assert.match(result.text, /候选 11 条，仅展示 8 条/);
});

test("static checks are a single input node", () => {
  const steps = [staticStep, example.steps[0]];
  assert.throws(
    () =>
      validateGraph({
        ...example,
        steps,
        links: [{ source: "n1", target: staticStep.id }],
      }),
    /上游/,
  );
  assert.throws(
    () =>
      validateGraph({
        ...example,
        steps: [...steps, { ...staticStep, id: "n2" }],
        links: [],
      }),
    /最多/,
  );
});
