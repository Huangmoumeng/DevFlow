import { z } from "zod";

export const checkLabels = {
  backend: "后端类型检查",
  frontend: "前端类型检查",
  build: "前端生产构建",
  api: "后端启动",
  page: "前端启动",
  smoke: "浏览器冒烟",
};
export const checkNames = [
  "backend",
  "frontend",
  "build",
  "api",
  "page",
  "smoke",
] as const;
export const checksSchema = z
  .array(
    z.object({
      stage: z.enum(checkNames),
      ms: z.number().int().nonnegative(),
      error: z.string().min(1).max(1200).optional(),
    }),
  )
  .min(1)
  .max(checkNames.length)
  .refine(
    (rows) =>
      rows.every(
        (r, i) =>
          r.stage === checkNames[i] &&
          (!r.error || i < 2 || i === rows.length - 1),
      ) &&
      (rows.slice(0, 2).some((r) => r.error)
        ? rows.length === 2
        : !!rows.at(-1)?.error || rows.length === checkNames.length),
  );
export type Checks = z.infer<typeof checksSchema>;
export const verificationSchema = z.object({
  checks: checksSchema,
  ms: z.number().int().nonnegative(),
});
export type Verification = z.infer<typeof verificationSchema>;
export function checkRole(stage: Checks[number]["stage"]) {
  return stage === "backend" || stage === "api" ? "api" : "web";
}
export function checkSummary(result: Verification) {
  const errors = result.checks.filter((r) => r.error);
  return errors.length
    ? errors.map((r) => checkLabels[r.stage] + "失败 · " + r.error).join("\n")
    : "隔离环境已通过前后端类型检查、生产构建、服务启动和浏览器冒烟。业务功能仍需单独测试。";
}
