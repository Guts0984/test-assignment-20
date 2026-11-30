import { z } from 'zod';
import { ERROR_CODE_LIST, type ErrorCode } from '../errors/codes';

/** Socket.IO delivers binary as Buffer (Node) or ArrayBuffer (browser); both become a Uint8Array. */
export const bytes = z
  .union([z.instanceof(Uint8Array), z.instanceof(ArrayBuffer)])
  .transform((v) => (v instanceof Uint8Array ? v : new Uint8Array(v)));

export const EVENTS = {
  join: 'doc:join',
  joined: 'doc:joined',
  leave: 'doc:leave',
  update: 'doc:update',
  ack: 'doc:ack',
  broadcast: 'doc:updated',
  sync: 'doc:sync',
  synced: 'doc:synced',
  awareness: 'doc:awareness',
  revoked: 'doc:revoked',
  leaseChanged: 'doc:lease',
} as const;

const code = z.enum(ERROR_CODE_LIST as [ErrorCode, ...ErrorCode[]]);
const id = z.uuid();
const seq = z.number().int().nonnegative();

/** Client -> server */
export const joinSchema = z.object({ docId: id, tabId: id, lastSeq: seq });
export const leaveSchema = z.object({ docId: id });
export const updateSchema = z.object({ docId: id, clientUpdateId: id, update: bytes });
export const syncRequestSchema = z.object({ docId: id, fromSeq: seq });
export const awarenessSchema = z.object({ docId: id, update: bytes });

/** Server -> client */
export const loggedUpdateSchema = z.object({ seq, update: bytes, authorId: id.optional() });

export const joinedSchema = z.object({
  docId: id,
  /** The Yjs client id the server registered to this (user, tab); the client must use it. */
  yjsClientId: z.number().int().positive(),
  role: z.enum(['viewer', 'commenter', 'editor', 'owner']),
  directEditBanned: z.boolean(),
  headSeq: seq,
  aclVersion: z.number().int().nonnegative(),
  epoch: z.number().int().nonnegative(),
  /** Full state when the client is behind the last snapshot, otherwise the missing tail. */
  state: bytes.optional(),
  updates: z.array(loggedUpdateSchema),
});

export const ackSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('acked'), clientUpdateId: id, seq, duplicate: z.boolean() }),
  z.object({ status: z.literal('rejected'), clientUpdateId: id, code, message: z.string() }),
  z.object({ status: z.literal('retry'), clientUpdateId: id, code, retryAfterMs: z.number().int().nonnegative() }),
]);

export const broadcastSchema = z.object({
  docId: id,
  seq,
  update: bytes,
  authorId: id,
  aclVersion: z.number().int().nonnegative(),
  epoch: z.number().int().nonnegative(),
});

export const revokedSchema = z.object({ docId: id });
export const leaseChangedSchema = z.object({ docId: id, epoch: z.number().int().nonnegative() });

export type Join = z.infer<typeof joinSchema>;
export type UpdateMessage = z.infer<typeof updateSchema>;
export type Joined = z.infer<typeof joinedSchema>;
export type Ack = z.infer<typeof ackSchema>;
export type Broadcast = z.infer<typeof broadcastSchema>;
