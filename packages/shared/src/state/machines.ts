import { defineMachine } from './machine';

/** Client-side state of one outbox entry (ASSIGNMENT: pending, sent, acked, rejected). */
export const updateMachine = defineMachine({
  name: 'update',
  states: ['pending', 'sent', 'acked', 'rejected'],
  initial: 'pending',
  transitions: [
    { from: 'pending', event: 'send', to: 'sent', trigger: 'Written to IndexedDB, then emitted on the socket' },
    { from: 'sent', event: 'ack', to: 'acked', trigger: 'Server acked after the Postgres commit (or returned the original ack of a duplicate)' },
    { from: 'sent', event: 'reject', to: 'rejected', trigger: 'Server rejected the update whole (role, protected section, ban, forged client id, invalid)' },
    { from: 'sent', event: 'retry', to: 'pending', trigger: 'Socket dropped before an answer, or the server asked to retry (RATE_LIMITED, MISSING_DEPS, LEASE_LOST)' },
    { from: 'pending', event: 'reject', to: 'rejected', trigger: 'An earlier update this one depends on was rejected (DEPENDS_ON_REJECTED) and it could not be rebased' },
  ],
} as const);

export const suggestionMachine = defineMachine({
  name: 'suggestion',
  states: ['open', 'accepted', 'rejected'],
  initial: 'open',
  transitions: [
    { from: 'open', event: 'accept', to: 'accepted', trigger: 'Owner or editor accepts; won the compare-and-set on state=open' },
    { from: 'open', event: 'reject', to: 'rejected', trigger: 'Owner or editor rejects; won the compare-and-set on state=open' },
  ],
} as const);

export const threadMachine = defineMachine({
  name: 'thread',
  states: ['open', 'resolved', 'detached'],
  initial: 'open',
  transitions: [
    { from: 'open', event: 'resolve', to: 'resolved', trigger: 'A user with comment rights closes the thread' },
    { from: 'resolved', event: 'reopen', to: 'open', trigger: 'A user with comment rights reopens the thread' },
    { from: 'open', event: 'detach', to: 'detached', trigger: 'Every item of the anchored fragment was deleted (checked on write)' },
    { from: 'resolved', event: 'detach', to: 'detached', trigger: 'Every item of the anchored fragment was deleted (checked on write)' },
    { from: 'detached', event: 'reattach', to: 'open', trigger: 'A restored version brought the fragment back and the anchor was re-created' },
  ],
} as const);

/** Lease of one document on one api copy; `epoch` increases on every takeover. */
export const leaseMachine = defineMachine({
  name: 'lease',
  states: ['unheld', 'held', 'draining', 'expired'],
  initial: 'unheld',
  transitions: [
    { from: 'unheld', event: 'acquire', to: 'held', trigger: 'A copy needs the document and inserts or takes the free lease (epoch + 1)' },
    { from: 'held', event: 'renew', to: 'held', trigger: 'Holder renews every ttl/3 with a matching holder and epoch' },
    { from: 'held', event: 'lapse', to: 'expired', trigger: 'expires_at passes without a renewal (holder crashed, frozen or cut off)' },
    { from: 'expired', event: 'takeover', to: 'held', trigger: 'Another copy wins UPDATE ... WHERE expires_at < now and increments the epoch' },
    { from: 'held', event: 'handoff', to: 'draining', trigger: 'Admin requested a manual move; holder sees handoff_to on its next renewal' },
    { from: 'draining', event: 'release', to: 'unheld', trigger: 'Holder finished its queue and released; the target then acquires' },
    { from: 'draining', event: 'lapse', to: 'expired', trigger: 'Holder died while draining' },
    { from: 'held', event: 'release', to: 'unheld', trigger: 'Document idle: no clients, holder releases' },
  ],
} as const);
