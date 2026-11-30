import type * as Y from 'yjs';
import type { Role } from '../access/roles';
import type { ErrorCode } from '../errors/codes';

export type Rejection = { readonly code: ErrorCode; readonly message: string };

export type Sender = {
  readonly userId: string;
  readonly role: Role;
  /** Yjs client ids the server registered to this user for this document. */
  readonly allowedClientIds: ReadonlySet<number>;
};

export type ValidationInput = {
  /** The owner's current document. It is never modified. */
  readonly base: Y.Doc;
  readonly update: Uint8Array;
  readonly sender: Sender;
  readonly directEditBanned: boolean;
  /** Active protected sections: section id -> users allowed besides the page owner. */
  readonly protections: ReadonlyMap<string, ReadonlySet<string>>;
  readonly maxUpdateBytes: number;
  readonly maxStructs: number;
};

export type NewSuggestion = { readonly sid: string; readonly authorId: string };

export type Accepted = {
  readonly newSuggestions: readonly NewSuggestion[];
  readonly touchedBlocks: number;
};

export const reject = (code: ErrorCode, message: string): { readonly ok: false; readonly error: Rejection } => ({
  ok: false,
  error: { code, message },
});
