import { z } from 'zod';
import { ERROR_CODE_LIST, type ErrorCode } from '../errors/codes';

const id = z.uuid();

/** Changes the owner copy performs on a document on someone's behalf (they write the document, so they run there). */
export const commandSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('protect'), blockIds: z.array(z.string().min(1).max(64)).min(1).max(100), allowedUserIds: z.array(id).max(50) }),
  z.object({ type: z.literal('unprotect'), sectionId: id }),
  z.object({ type: z.literal('decide'), sid: id, decision: z.enum(['accept', 'reject']) }),
  z.object({ type: z.literal('restore'), versionId: id }),
]);

export type Command = z.infer<typeof commandSchema>;

const code = z.enum(ERROR_CODE_LIST as [ErrorCode, ...ErrorCode[]]);

export const commandResultSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), seq: z.number().int().nonnegative(), data: z.record(z.string(), z.unknown()).optional() }),
  z.object({ ok: z.literal(false), code, message: z.string(), current: z.string().optional() }),
]);

export type CommandResult = z.infer<typeof commandResultSchema>;
