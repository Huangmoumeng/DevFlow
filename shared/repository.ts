import { z } from "zod";

export const maxFiles = 8;
export const isScript = (path: string) => /\.[cm]?[jt]sx?$/i.test(path);
export const maxFileBytes = 24 * 1024;
export const maxTotalBytes = 48 * 1024;
const excluded =
  /^(?:node_modules|vendor|coverage|dist|build|out|target|__pycache__|venv|secrets?|credentials?)$/i;
const extension =
  /\.(?:[cm]?[jt]sx?|py|java|rs|go|c|h|cpp|hpp|cs|kt|swift|php|rb|vue|svelte|html|css|scss|sql|md)$/i;

export function allowedPath(path: string) {
  return (
    path.length <= 240 &&
    extension.test(path) &&
    !/[\x00-\x1f\x7f\\:\u202a-\u202e\u2066-\u2069]/.test(path) &&
    !/(?:^|\/)(?:credentials?|secrets?|private[-_]?key)(?:[._-]|$)|\.min\./i.test(
      path,
    ) &&
    path
      .split("/")
      .every(
        (part) =>
          part &&
          part.trim() === part &&
          !part.startsWith(".") &&
          !excluded.test(part),
      )
  );
}

const pathSchema = z.string().refine(allowedPath);
const sensitive =
  /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----|(?:sk-|ghp_|github_pat_)[\w-]{16,}|(?:api[_-]?key|password|secret|token)\s*[:=]\s*["'][^"'\s]{6,}["']/i;
export const byteSize = (text: string) => new TextEncoder().encode(text).length;
export const linesOf = (text: string) => text.split(/\r\n?|\n/);

export const sourceSchema = z
  .object({
    path: pathSchema,
    text: z
      .string()
      .refine(
        (text) =>
          !!text.trim() &&
          !/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text) &&
          !sensitive.test(text) &&
          byteSize(text) <= maxFileBytes &&
          linesOf(text).length <= 800,
      ),
  })
  .strict();
export type Source = z.infer<typeof sourceSchema>;
export const reviewSchema = z
  .object({
    files: z
      .array(sourceSchema)
      .min(1)
      .max(maxFiles)
      .refine(
        (files) =>
          new Set(files.map((file) => file.path.toLowerCase())).size ===
            files.length &&
          files.reduce((sum, file) => sum + byteSize(file.text), 0) <=
            maxTotalBytes,
      ),
    allowModel: z.boolean(),
  })
  .strict();
export type Review = z.infer<typeof reviewSchema>;

export const manifestSchema = z
  .array(
    z.object({
      path: pathSchema,
      digest: z.string().regex(/^[a-f0-9]{64}$/),
    }),
  )
  .min(1)
  .max(maxFiles);

export const citationSchema = z
  .object({
    path: pathSchema,
    start: z.number().int().min(1).max(800),
    end: z.number().int().min(1).max(800),
    digest: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .refine((c) => c.end >= c.start && c.end - c.start < 20);
export type Citation = z.infer<typeof citationSchema>;
export function locationLabel(ref: Citation) {
  return (
    ref.path + ":L" + ref.start + (ref.end === ref.start ? "" : "-L" + ref.end)
  );
}
