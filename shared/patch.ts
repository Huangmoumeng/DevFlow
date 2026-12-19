import { z } from "zod";
import { nodeIdSchema } from "./flow.ts";
import {
  byteSize,
  citationSchema,
  linesOf,
  sourceSchema,
} from "./repository.ts";

const replacement = z
  .string()
  .refine(
    (text) =>
      byteSize(text) <= 12 * 1024 &&
      linesOf(text).length <= 100 &&
      !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069\uFEFF]|\r(?!\n)|[\ud800-\udfff]/u.test(
        text,
      ),
  );
const target = {
  nodeId: nodeIdSchema,
  citationIndex: z.number().int().min(0).max(7),
  source: sourceSchema,
};
export const patchRequestSchema = z.discriminatedUnion("kind", [
  z
    .object({ ...target, kind: z.literal("suggest"), allowModel: z.boolean() })
    .strict(),
  z.object({ ...target, kind: z.literal("manual"), replacement }).strict(),
]);
export type PatchRequest = z.infer<typeof patchRequestSchema>;

export const editSchema = z
  .object({ ...citationSchema.shape, replacement })
  .strict();
export const verifiedPatchSchema = z
  .object({
    edit: editSchema,
    diff: z.string().min(1),
    resultDigest: citationSchema.shape.digest,
    syntax: z.enum(["passed", "skipped"]),
    origin: z.enum(["demo", "manual", "model"]),
  })
  .strict();
export type VerifiedPatch = z.infer<typeof verifiedPatchSchema>;

export function sameTarget(
  a: VerifiedPatch["edit"],
  b: z.infer<typeof citationSchema>,
) {
  return (
    a.path === b.path &&
    a.start === b.start &&
    a.end === b.end &&
    a.digest === b.digest
  );
}
