import { z } from 'zod';
import { bytes, joinedSchema, loggedUpdateSchema, peerSchema } from '@docs/shared/protocol/events';

/** Everything that arrives over the socket is validated here before the rest of the app sees it. */
const refusedSchema = z.object({ ok: z.literal(false), code: z.string() });

export const joinReplySchema = z.union([refusedSchema, joinedSchema.extend({ ok: z.literal(true), peers: z.array(peerSchema) })]);

export const syncReplySchema = z.union([
  refusedSchema,
  z.object({ ok: z.literal(true), headSeq: z.number().int().nonnegative(), state: bytes.optional(), updates: z.array(loggedUpdateSchema) }),
]);

export const updateReplySchema = z.union([
  refusedSchema,
  z.discriminatedUnion('status', [
    z.object({ status: z.literal('acked'), seq: z.number().int().nonnegative(), duplicate: z.boolean() }),
    z.object({ status: z.literal('rejected'), code: z.string(), message: z.string(), placeholder: z.boolean() }),
    z.object({ status: z.literal('retry'), code: z.string(), retryAfterMs: z.number().nonnegative() }),
  ]),
]);

/** Refusals that will not change by asking again. Everything else (a busy or moving server) is retried. */
export const isFinalRefusal = (code: string): boolean => code === 'NOT_FOUND' || code === 'FORBIDDEN' || code === 'ACCESS_REVOKED';
