import { z } from "zod";

export const defaultCallSeconds = 120;
export const maxCallSeconds = 1800;
export const maxRunMinutes = 1440;

export const executionSettingsSchema = z
  .object({
    instructions: z.string().max(2000).optional(),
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
