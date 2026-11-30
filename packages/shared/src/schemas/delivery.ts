import { z } from 'zod';
import { idSchema, paginationSchema } from './common';

export const fileSchema = z.object({ id: idSchema, mime: z.string(), size: z.number().int() });
export type FileInfo = z.infer<typeof fileSchema>;

/** A short-lived link; the file itself is only served through it, after the access check is repeated. */
export const signedLinkSchema = z.object({ url: z.string(), expiresAt: z.iso.datetime() });
export type SignedLink = z.infer<typeof signedLinkSchema>;

export const EXPORT_FORMATS = ['md', 'pdf'] as const;
export const createExportSchema = z.object({ format: z.enum(EXPORT_FORMATS) });
export const exportSchema = z.object({
  id: idSchema,
  pageId: idSchema,
  format: z.enum(EXPORT_FORMATS),
  state: z.enum(['pending', 'ready', 'failed']),
  link: signedLinkSchema.nullable(),
});
export type ExportInfo = z.infer<typeof exportSchema>;

export const searchQuerySchema = paginationSchema.extend({ q: z.string().trim().min(1).max(200) });
export const searchHitSchema = z.object({ docId: idSchema, title: z.string(), snippet: z.string(), rank: z.number() });

export const notificationSchema = z.object({
  id: idSchema,
  docId: idSchema,
  docTitle: z.string(),
  kind: z.enum(['mention', 'reply', 'suggestion_decided']),
  payload: z.record(z.string(), z.unknown()),
  read: z.boolean(),
  createdAt: z.iso.datetime(),
});
export const unreadCountSchema = z.object({ count: z.number().int() });

export const leaseRowSchema = z.object({ docId: idSchema, holder: z.string().nullable(), epoch: z.number().int(), expiresAt: z.iso.datetime().nullable() });
export const leaseEventSchema = z.object({
  docId: idSchema, fromHolder: z.string().nullable(), toHolder: z.string().nullable(), epoch: z.number().int(), reason: z.string(), startSeq: z.number().int(), at: z.iso.datetime(),
});
export const instanceRowSchema = z.object({ id: z.string(), addr: z.string(), heartbeatAt: z.iso.datetime(), live: z.boolean() });
export const rejectedRowSchema = z.object({ id: idSchema, docId: idSchema, authorId: idSchema, code: z.string(), at: z.iso.datetime() });
export const failedJobSchema = z.object({ id: z.number().int(), kind: z.string(), attempts: z.number().int(), lastError: z.string().nullable(), createdAt: z.iso.datetime() });
export const moveDocSchema = z.object({ target: z.string().min(1).max(100) });
export const adminListQuery = paginationSchema.extend({ docId: idSchema.optional() });
