import { z } from 'zod';
import { idSchema } from './common';

const base64 = z.string().min(1).max(600).regex(/^[A-Za-z0-9+/_=-]+$/);
const body = z.string().trim().min(1, 'Write a comment').max(5000);

export const protectSchema = z.strictObject({ blockIds: z.array(z.string().min(1).max(64)).min(1).max(100), allowedUserIds: z.array(idSchema).max(50).default([]) });
export const setEditorsSchema = z.strictObject({ userIds: z.array(idSchema).max(50) });
export const protectionSchema = z.object({ id: idSchema, fromSeq: z.number().int(), editors: z.array(idSchema) });
export const sectionCreatedSchema = z.object({ sectionId: idSchema, seq: z.number().int() });

export const decisionSchema = z.strictObject({ decision: z.enum(['accept', 'reject']) });
export const decisionResultSchema = z.object({ state: z.enum(['accepted', 'rejected']), seq: z.number().int() });
export const suggestionStateQuery = z.object({ state: z.enum(['open', 'accepted', 'rejected']).optional() });
export const suggestionSchema = z.object({
  id: idSchema,
  authorId: idSchema,
  authorName: z.string(),
  state: z.enum(['open', 'accepted', 'rejected']),
  createdSeq: z.number().int(),
  decidedBy: idSchema.nullable(),
  decidedAt: z.string().nullable(),
});

export const createThreadSchema = z.strictObject({ anchor: z.strictObject({ start: base64, end: base64 }), quote: z.string().max(500), body });
export const replySchema = z.strictObject({ body });
export const commentSchema = z.object({ id: idSchema, authorId: idSchema, authorName: z.string(), body: z.string(), createdAt: z.string() });
export const threadSchema = z.object({
  id: idSchema,
  state: z.enum(['open', 'resolved', 'detached']),
  quote: z.string(),
  anchor: z.object({ start: z.string(), end: z.string() }),
  createdBy: idSchema,
  createdAt: z.string(),
  comments: z.array(commentSchema),
});

export const createVersionSchema = z.strictObject({ label: z.string().trim().max(100).optional() });
export const versionSchema = z.object({ id: idSchema, upToSeq: z.number().int(), kind: z.enum(['auto', 'manual', 'restore']), label: z.string().nullable(), createdBy: idSchema.nullable(), createdAt: z.string() });
export const diffQuery = z.object({ from: idSchema, to: idSchema });
export const changeSchema = z.object({ seq: z.number().int(), authorId: idSchema, authorName: z.string(), at: z.string(), inserted: z.string(), deleted: z.string() });
export const authorRunSchema = z.object({ bid: z.string().nullable(), text: z.string(), authorId: idSchema.nullable(), authorName: z.string().nullable(), at: z.string().nullable() });
export const restoreResultSchema = z.object({ versionId: idSchema, seq: z.number().int() });
export const versionQuery = z.object({ version: idSchema.optional() });
export const versionContentSchema = z.object({ versionId: idSchema, content: z.array(z.unknown()) });
