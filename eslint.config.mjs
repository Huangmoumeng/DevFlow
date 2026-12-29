import babel from "@babel/eslint-parser";
import { builtinModules } from "node:module";

const restrictImports = (...patterns) => [
  "error",
  {
    patterns: [
      { group: patterns, message: "请遵守 docs/architecture.md 的模块边界" },
    ],
  },
];
const nodeImports = ["node:*", ...builtinModules];

export default [
  { ignores: ["dist/**", "coverage/**", ".data/**", "eval/fixtures/**"] },
  {
    files: ["**/*.{ts,tsx,mjs}"],
    rules: {
      "no-debugger": "error",
      "no-dupe-keys": "error",
      "no-duplicate-case": "error",
      "no-async-promise-executor": "error",
      "no-unsafe-finally": "error",
      "no-constant-binary-expression": "error",
      "no-unreachable": "error",
      "no-self-assign": "error",
      "no-fallthrough": "error",
      eqeqeq: ["error", "always", { null: "ignore" }],
    },
  },
  ...["ts", "tsx"].map((ext) => ({
    files: [`**/*.${ext}`],
    languageOptions: {
      parser: babel,
      parserOptions: {
        requireConfigFile: false,
        babelOptions: {
          babelrc: false,
          configFile: false,
          parserOpts: {
            plugins: ext === "tsx" ? ["typescript", "jsx"] : ["typescript"],
          },
        },
      },
    },
  })),
  {
    files: ["shared/**/*.ts"],
    rules: {
      "no-restricted-imports": restrictImports(
        ...nodeImports,
        "express",
        "**/web/**",
        "**/server/**",
        "**/benchmark/**",
      ),
      "no-restricted-globals": [
        "error",
        "window",
        "document",
        "process",
        "localStorage",
      ],
    },
  },
  {
    files: ["web/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": restrictImports(
        ...nodeImports,
        "**/server/**",
        "**/benchmark/**",
      ),
    },
  },
  {
    files: ["server/**/*.{ts,mjs}"],
    ignores: ["**/*.test.ts"],
    rules: { "no-restricted-imports": restrictImports("**/web/**") },
  },
];
