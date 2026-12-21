import { z } from "zod";
import { tokenLimitSchema } from "./tokens.ts";

const name = z
  .string()
  .trim()
  .min(1)
  .max(48)
  .regex(/^[^\x00-\x1f\x7f]+$/);
const rate = z.number().nonnegative().max(1e6).optional();
const key = z
  .string()
  .trim()
  .min(1)
  .max(4096)
  .regex(/^[\x21-\x7e]+$/);
const baseUrl = z
  .string()
  .trim()
  .max(512)
  .refine((raw) => {
    if (!/^https?:\/\/[^\s?#\\@]+$/i.test(raw)) return false;
    try {
      const url = new URL(raw);
      return (
        !url.username &&
        !url.password &&
        (url.protocol === "https:" ||
          ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
      );
    } catch {
      return false;
    }
  }, "请使用 HTTPS 接口地址或本机 HTTP 地址，不包含凭据、参数或片段");

export const modelSettingsSchema = z
  .object({
    name,
    maxOutputTokens: tokenLimitSchema.optional(),
    inputRate: rate,
    outputRate: rate,
  })
  .strict();
export const profileSchema = modelSettingsSchema
  .extend({
    id: z.uuid(),
    model: z
      .string()
      .trim()
      .min(1)
      .max(160)
      .regex(/^[\x21-\x7e]+$/),
    baseUrl,
  })
  .strict();
export const createModelSchema = profileSchema
  .omit({ id: true })
  .extend({ apiKey: key })
  .strict();
export const updateModelSchema = modelSettingsSchema
  .extend({ apiKey: key.optional() })
  .strict();
export const catalogSchema = z
  .object({
    models: z.array(profileSchema),
    verificationAvailable: z.boolean().optional(),
    defaultModel: z.string().optional(),
    defaultMaxOutputTokens: tokenLimitSchema.optional(),
    defaultCallMs: z.number().int().positive().optional(),
  })
  .strict();
export type Profile = z.infer<typeof profileSchema>;
export type NewModel = z.infer<typeof createModelSchema>;
export type ModelUpdate = z.infer<typeof updateModelSchema>;
export type Catalog = z.infer<typeof catalogSchema>;
