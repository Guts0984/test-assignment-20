import { z } from 'zod';
import { idSchema, roleSchema, shareRoleSchema } from './common';

const titleSchema = z.string().trim().min(1, 'Enter a title').max(200);

export const createPageSchema = z.strictObject({ title: titleSchema, parentId: idSchema.nullable().optional() });
export const updatePageSchema = z.strictObject({ title: titleSchema.optional(), directEditBanned: z.boolean().optional() });
export const movePageSchema = z.strictObject({ parentId: idSchema.nullable(), position: z.number().int().min(0).max(100_000).default(0) });
export const setShareSchema = z.strictObject({ role: shareRoleSchema });

export const pageSchema = z.object({
  id: idSchema,
  teamId: idSchema,
  parentId: idSchema.nullable(),
  ownerId: idSchema,
  title: z.string(),
  position: z.number().int(),
  directEditBanned: z.boolean(),
  aclVersion: z.number().int(),
  trashedAt: z.string().nullable(),
  role: roleSchema,
});

export const shareSchema = z.object({ userId: idSchema, name: z.string(), email: z.string(), role: shareRoleSchema });
export const publicLinkSchema = z.object({ token: z.string() });
export const publicPageSchema = z.object({ title: z.string(), content: z.array(z.unknown()) });
export const pageContentSchema = z.object({ pageId: idSchema, headSeq: z.number().int(), content: z.array(z.unknown()) });

export type Page = z.infer<typeof pageSchema>;
export type CreatePage = z.infer<typeof createPageSchema>;
