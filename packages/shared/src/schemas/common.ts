import { z } from 'zod';

export const idSchema = z.uuid();
export const emailSchema = z.string().trim().toLowerCase().pipe(z.email().max(254));
export const passwordSchema = z.string().min(10, 'Use at least 10 characters').max(128);
export const nameSchema = z.string().trim().min(1, 'Enter a name').max(80);
export const roleSchema = z.enum(['viewer', 'commenter', 'editor', 'owner']);
export const shareRoleSchema = z.enum(['viewer', 'commenter', 'editor']);

export const paginationSchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});
