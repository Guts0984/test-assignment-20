import { z } from 'zod';
import { ERROR_CODE_LIST, type ErrorCode } from '../errors/codes';

/** Socket.IO delivers binary as Buffer (Node) or ArrayBuffer (browser); both become a Uint8Array. */
export const bytes = z
  .union([z.instanceof(Uint8Array), z.instanceof(ArrayBuffer)])
  .transform((v) => (v instanceof Uint8Array ? v : new Uint8Array(v)));

export const EVENTS = {
  join: 'doc:join',
  leave: 'doc:leave',
  update: 'doc:update',
  broadcast: 'doc:updated',
  sync: 'doc:sync',
  presence: 'doc:presence',
  head: 'doc:head',
  left: 'doc:left',
  threads: 'doc:threads',
  notification: 'notification:new',
  revoked: 'doc:revoked',
} as const;

const code = z.enum(ERROR_CODE_LIST as [ErrorCode, ...ErrorCode[]]);
const id = z.uuid();
const seq = z.number().int().nonnegative();

/** Client -> server */
/** `yjsClientId` is the author id this tab already has; without one (or with one that is not its own) the server assigns a new one. */
export const joinSchema = z.object({ docId: id, tabId: id, lastSeq: seq, yjsClientId: z.number().int().positive().nullish() });
export const leaveSchema = z.object({ docId: id });
/** `abandoned`: the edit is too large to send; `update` only names the clocks it would have used, so later edits can follow. */
export const updateSchema = z.object({ docId: id, clientUpdateId: id, update: bytes, abandoned: z.boolean().optional() });
export const syncRequestSchema = z.object({ docId: id, fromSeq: seq });
/** A cursor or selection as two encoded Yjs relative positions (base64). The server stamps the identity. */
const position = z.string().max(400);
export const presenceSchema = z.object({
  docId: id,
  cursor: z.object({ anchor: position, head: position }).nullable(),
});
export const peerSchema = z.object({
  socketId: z.string(),
  userId: id,
  name: z.string(),
  color: z.string(),
  cursor: z.object({ anchor: position, head: position }).nullable(),
});
export const presenceBroadcastSchema = z.object({ docId: id, peer: peerSchema });
export const leftSchema = z.object({ docId: id, socketId: z.string() });
export const headSchema = z.object({ docId: id, seq: seq });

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
  /** `placeholder`: the server stored an empty placeholder for the refused clocks, so later edits of this author can follow. */
  z.object({ status: z.literal('rejected'), clientUpdateId: id, code, message: z.string(), placeholder: z.boolean() }),
  z.object({ status: z.literal('retry'), clientUpdateId: id, code, retryAfterMs: z.number().int().nonnegative() }),
]);

export const broadcastSchema = z.object({
  docId: id,
  seq,
  /** `server` marks content-free placeholders the server wrote to close the gap left by a rejected update. */
  kind: z.enum(['client', 'server']),
  update: bytes,
  authorId: id,
  aclVersion: z.number().int().nonnegative(),
  epoch: z.number().int().nonnegative(),
});

export const revokedSchema = z.object({ docId: id });

export type Peer = z.infer<typeof peerSchema>;
export type Join = z.infer<typeof joinSchema>;
export type UpdateMessage = z.infer<typeof updateSchema>;
export type Joined = z.infer<typeof joinedSchema>;
export type Ack = z.infer<typeof ackSchema>;
export type Broadcast = z.infer<typeof broadcastSchema>;
