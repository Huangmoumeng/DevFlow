import { z } from "zod";

export const toolCallSchema = z.discriminatedUnion("name", [
  z.object({ name: z.literal("text_stats") }).strict(),
  z.object({ name: z.literal("check_json") }).strict(),
  z
    .object({
      name: z.literal("run_javascript"),
      code: z
        .string()
        .min(1)
        .max(8000)
        .refine((v) => !!v.trim()),
    })
    .strict(),
]);
export type ToolCall = z.infer<typeof toolCallSchema>;
export const toolNames: Record<ToolCall["name"], string> = {
  text_stats: "文本统计",
  check_json: "JSON 校验",
  run_javascript: "JavaScript 沙箱",
};
export const sampleScript =
  "const data = Object.values(input.upstream);\nreturn { taskLength: input.task.length, count: data.length };";
export const toolReceiptSchema = z.object({
  name: z.enum(["text_stats", "check_json", "run_javascript"]),
  durationMs: z.number().nonnegative(),
  bytes: z.number().int().nonnegative(),
  callHash: z.string().regex(/^[0-9a-f]{64}$/),
});
export type ToolInput = {
  task: string;
  context: string;
  upstream: Record<string, string>;
};
