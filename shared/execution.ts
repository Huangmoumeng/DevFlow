import { z } from "zod";

export const defaultCallSeconds = 120;
export const maxCallSeconds = 1800;
export const maxRunMinutes = 1440;
export const maxParts = 6;
export const maxRepairs = 2;
export const planSchema = z
  .object({
    tasks: z
      .array(
        z
          .object({
            title: z.string().trim().min(1).max(80),
            scope: z.string().trim().min(1).max(600),
          })
          .strict(),
      )
      .min(1)
      .max(maxParts),
  })
  .strict()
  .refine(
    ({ tasks }) =>
      new Set(tasks.map((t) => t.title.toLowerCase())).size === tasks.length,
  );
export type Plan = z.infer<typeof planSchema>;
export const splitEventSchema = z.discriminatedUnion("phase", [
  z.object({ phase: z.literal("plan"), plan: planSchema }),
  z.object({
    phase: z.literal("part"),
    index: z
      .number()
      .int()
      .min(0)
      .max(maxParts - 1),
    output: z.string().min(1),
  }),
]);

export const executionSettingsSchema = z
  .object({
    instructions: z.string().max(2000).optional(),
    splitLimit: z.number().int().min(2).max(maxParts).optional(),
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
