import { z } from "zod";

export const defaultCallSeconds = 120;
export const maxCallSeconds = 1800;
export const maxRunMinutes = 1440;
export const defaultSplitLimit = 4;
export const defaultHandoffChars = 12000;
export const maxRepairs = 2;
export const planSchema = z
  .object({
    tasks: z
      .array(
        z
          .object({
            title: z.string().trim().min(1),
            scope: z.string().trim().min(1),
            // Older saved plans have no dependency field. Do not rewrite their hashes.
            dependsOn: z.array(z.number().int().positive()).optional(),
          })
          .strict(),
      )
      .min(1),
  })
  .strict()
  .superRefine(({ tasks }, ctx) => {
    for (const [index, task] of tasks.entries()) {
      const deps = task.dependsOn;
      if (
        deps &&
        (deps.some((n) => n > index) || new Set(deps).size !== deps.length)
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["tasks", index, "dependsOn"],
          message: "依赖只能是前面已列出的任务编号，从 1 开始且不可重复",
        });
      }
    }
  })
  .refine(
    ({ tasks }) =>
      new Set(tasks.map((t) => t.title.toLowerCase())).size === tasks.length,
  );
export type Plan = z.infer<typeof planSchema>;
export const splitEventSchema = z.discriminatedUnion("phase", [
  z.object({
    phase: z.literal("plan"),
    plan: planSchema,
    revision: z
      .object({
        fromRound: z.number().int().positive(),
        requested: z.array(z.number().int().positive()).min(1),
        rebuild: z.array(z.number().int().positive()).min(1),
      })
      .optional(),
  }),
  z.object({
    phase: z.literal("part"),
    index: z.number().int().nonnegative(),
    output: z.string().min(1),
    reusedFrom: z.number().int().positive().optional(),
  }),
]);

export const executionSettingsSchema = z
  .object({
    instructions: z.string().optional(),
    // Bound paid work by the user's explicit budget, independent of prose length.
    splitLimit: z.number().int().min(2).optional(),
    handoffChars: z.number().int().nonnegative().optional(),
    repairLimit: z.number().int().min(0).max(maxRepairs).optional(),
    allowTextFallback: z.boolean().optional(),
    promptOnly: z.boolean().optional(),
    callSeconds: z.number().int().min(1).max(maxCallSeconds).optional(),
    runMinutes: z.number().int().min(1).max(maxRunMinutes).optional(),
  })
  .strict();
export type ExecutionSettings = z.infer<typeof executionSettingsSchema>;

export function callTimeoutMs(raw?: string, settings?: ExecutionSettings) {
  if (settings?.callSeconds !== undefined) return settings.callSeconds * 1000;
  return raw?.trim() ? Number(raw) : defaultCallSeconds * 1000;
}

export function validCallTimeout(ms: number) {
  return Number.isInteger(ms) && ms >= 1 && ms <= maxCallSeconds * 1000;
}

export function idleTimeoutMs(ms: number) {
  return Math.max(
    180_000,
    (validCallTimeout(ms) ? ms : defaultCallSeconds * 1000) + 30_000,
  );
}
