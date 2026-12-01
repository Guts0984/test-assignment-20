import type { Pool } from 'pg';
import type { Clock } from '@docs/shared/clock/clock';
import type { Queryable } from '@docs/db/queryable';
import type { Mailer } from '../infra/mail';
import type { Storage } from '../infra/storage';

export type JobsConfig = {
  readonly versionActiveMs: number;
  readonly versionIdleMs: number;
  readonly digestWindowMs: number;
  /** Digest mails one person receives in an hour, over all pages; later ones wait. */
  readonly digestsPerRecipientPerHour: number;
  readonly trashRetentionDays: number;
  readonly trashPurgeEveryMs: number;
  readonly publicAppUrl: string;
  readonly pdf: { readonly timeoutMs: number; readonly noSandbox: boolean; readonly chromiumPath: string | undefined };
};

export type Deps = {
  readonly pool: Pool;
  readonly q: Queryable;
  readonly clock: Clock;
  readonly mail: Mailer;
  readonly storage: Storage;
  readonly config: JobsConfig;
};

/** One claimed outbox row. */
export type JobInput = { readonly id: number; readonly kind: string; readonly payload: unknown; readonly attempts: number };

/** Done, or "not yet": keep the row and run it again at that time. */
export type JobResult = { readonly done: true } | { readonly reschedule: Date };

export const DONE: JobResult = { done: true };

export type Handler = (job: JobInput) => Promise<JobResult>;
