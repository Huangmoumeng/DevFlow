import { z } from "zod";
import type { Step } from "./flow.ts";
import type { Catalog } from "./models.ts";

export const tokenLimitSchema = z.number().int().positive();
// Only expose the provider-specific switch for known Chat Completions IDs.
export function supportsThinkingSwitch(model?: string) {
  return (
    model === "deepseek-flash" ||
    model === "deepseek-v4.1-flash-1017" ||
    model === "deepseek-v4-pro" ||
    model === "deepseek-v4-flash"
  );
}
export function configuredLimit(raw?: string) {
  return tokenLimitSchema
    .optional()
    .safeParse(raw?.trim() ? Number(raw) : undefined);
}
export function roleLimit(role: Step["role"]) {
  if (role === "web" || role === "api") return 8192;
  if (role === "condition") return 2048;
  return 4096;
}

export function outputLimit(step: Step, modelLimit?: number) {
  return step.maxOutputTokens ?? modelLimit ?? roleLimit(step.role);
}

export function catalogLimit(step: Step, catalog: Catalog) {
  return step.modelId
    ? catalog.models.find((p) => p.id === step.modelId)?.maxOutputTokens
    : catalog.defaultMaxOutputTokens;
}
