import { enqueueOutbox } from '@docs/db/sql/outbox';
import { purgeExpiredRegistrations, purgeExpiredTrash } from '@docs/db/sql/notifications';
import { type Deps, type Handler } from '../types';

const DAY_MS = 86_400_000;

/** Permanently deletes pages that have been in the trash for the retention period and registrations nobody confirmed, then schedules the next sweep. */
export const createTrashPurgeHandler = (d: Deps): Handler => async () => {
  const now = d.clock.now();
  await purgeExpiredTrash(d.q, new Date(now.getTime() - d.config.trashRetentionDays * DAY_MS));
  await purgeExpiredRegistrations(d.q, now);
  return { reschedule: new Date(now.getTime() + d.config.trashPurgeEveryMs) };
};

/** Makes sure the recurring sweep exists (there is only ever one pending row). */
export const ensureTrashPurgeScheduled = async (d: Deps): Promise<void> => {
  await enqueueOutbox(d.q, { kind: 'trash-purge', dedupeKey: 'global', payload: {}, runAfter: d.clock.now(), now: d.clock.now() });
};
