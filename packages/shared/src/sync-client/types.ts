import type { Role } from '../access/roles';
import type { updateMachine } from '../state/machines';

export type UpdateState = (typeof updateMachine.states)[number];

export type OutboxEntry = {
  readonly clientUpdateId: string;
  readonly update: Uint8Array;
  readonly state: UpdateState;
  readonly seq?: number;
  readonly code?: string;
  readonly message?: string;
  readonly createdAt: number;
};

export type CatchUp =
  | { readonly ok: true; readonly state?: Uint8Array; readonly updates: readonly { seq: number; update: Uint8Array }[]; readonly headSeq: number }
  | { readonly ok: false; readonly code: string };

export type JoinResult =
  | { readonly ok: true; readonly yjsClientId: number; readonly role: Role; readonly directEditBanned: boolean; readonly headSeq: number; readonly state?: Uint8Array; readonly updates: readonly { seq: number; update: Uint8Array }[] }
  | { readonly ok: false; readonly code: string };

export type SendResult =
  | { readonly status: 'acked'; readonly seq: number; readonly duplicate: boolean }
  | { readonly status: 'rejected'; readonly code: string; readonly message: string; readonly placeholder: boolean }
  | { readonly status: 'retry'; readonly code: string; readonly retryAfterMs: number };

/** What the engine needs from the network. A send that never answers must reject (timeout). */
export type Transport = {
  readonly join: (lastSeq: number, yjsClientId: number | undefined) => Promise<JoinResult>;
  readonly send: (entry: { clientUpdateId: string; update: Uint8Array; abandoned: boolean }) => Promise<SendResult>;
  readonly catchUp: (fromSeq: number) => Promise<CatchUp>;
};

/** What survives a reload: the server-confirmed state, the unconfirmed edits, and where we were. */
export type Persisted = {
  readonly baseState: Uint8Array | undefined;
  readonly outbox: readonly OutboxEntry[];
  readonly rejected: readonly OutboxEntry[];
  readonly lastSeq: number;
  readonly yjsClientId: number | undefined;
};

export type Store = {
  readonly load: () => Promise<Persisted>;
  readonly save: (p: Persisted) => Promise<void>;
};

export type Timers = {
  /** Returns a function that cancels the call. */
  readonly after: (fn: () => void, ms: number) => () => void;
  readonly now: () => number;
};

export type SaveState = 'saved' | 'unsaved' | 'offline';
