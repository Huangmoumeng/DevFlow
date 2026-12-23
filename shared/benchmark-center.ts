import { z } from "zod";

export const benchmarkKindSchema = z.enum([
  "benchmark",
  "matrix",
  "comparison",
]);
export type BenchmarkKind = z.infer<typeof benchmarkKindSchema>;

const metric = z.number().finite().nullable();
const centerItem = z.object({
  id: z.string().min(1),
  kind: benchmarkKindSchema,
  created: z.string().min(1),
  mode: z.enum(["stub", "live"]),
  model: z.string().min(1),
  status: z.string().min(1),
  planned: z.number().int().nonnegative(),
  completed: z.number().int().nonnegative(),
  accepted: z.number().int().nonnegative().nullable(),
  passRate: metric,
  runnableRate: metric,
  estimatedCny: z.number().finite().nonnegative(),
  p95Ms: metric,
  updated: z.string().min(1).optional(),
});
export const benchmarkCenterSchema = z.object({
  version: z.literal(1),
  generatedAt: z.string().min(1),
  experiments: z.array(centerItem),
  matrices: z.array(centerItem),
  comparisons: z.array(centerItem),
});
export type BenchmarkCenter = z.infer<typeof benchmarkCenterSchema>;
export type BenchmarkCenterItem = z.infer<typeof centerItem>;

const jsonRecord = z.record(z.string(), z.unknown());
export const benchmarkDetailSchema = z.object({
  version: z.literal(1),
  kind: benchmarkKindSchema,
  id: z.string().min(1),
  summary: jsonRecord,
  config: jsonRecord.optional(),
  records: z.array(jsonRecord).optional(),
  reportMarkdown: z.string(),
  reportCsv: z.string(),
});
export type BenchmarkDetail = z.infer<typeof benchmarkDetailSchema>;
