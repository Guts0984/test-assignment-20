import type { Pool } from 'pg';
import { fromPg } from '@docs/db/queryable';
import { heartbeatInstance, liveInstances, type InstanceRow } from '@docs/db/sql/sync';
import type { Clock } from '../../../common/clock';

export type InstanceDeps = {
  readonly pool: Pool;
  readonly clock: Clock;
  /** Unique per process start. */
  readonly me: string;
  readonly addr: () => string;
  readonly heartbeatMs: number;
  readonly ttlMs: number;
  /** Called when this process was frozen (docker pause, SIGSTOP, a long stall) for longer than a lease lives. */
  readonly onFrozen: () => void;
};

/**
 * Publishes this copy to the registry and notices when the whole process was frozen: timers resume
 * late, and a copy that was away for more than a lease must assume everything it held was taken.
 */
export const createInstance = (d: InstanceDeps) => {
  const q = fromPg(d.pool);
  let timer: NodeJS.Timeout | undefined;
  let lastTick = Date.now();

  const tick = async (): Promise<void> => {
    const realNow = Date.now();
    const gap = realNow - lastTick;
    lastTick = realNow;
    if (gap > d.ttlMs) d.onFrozen();
    try {
      await heartbeatInstance(q, { id: d.me, addr: d.addr(), now: d.clock.now() });
    } catch {
      // the database is unreachable; peers will treat this copy as gone, and it stops writing by itself
    }
  };

  return {
    start: async (): Promise<void> => {
      await q.query("DELETE FROM api_instances WHERE heartbeat_at < now() - interval '1 hour'");
      await tick();
      timer = setInterval(() => void tick(), d.heartbeatMs);
      timer.unref();
    },
    stop: (): void => {
      if (timer) clearInterval(timer);
    },
    /** Copies that heartbeated recently, optionally without this one. */
    peers: async (maxAgeMs: number): Promise<readonly InstanceRow[]> =>
      (await liveInstances(q, d.clock.now(), maxAgeMs)).filter((i) => i.id !== d.me),
    all: async (maxAgeMs: number): Promise<readonly InstanceRow[]> => liveInstances(q, d.clock.now(), maxAgeMs),
  };
};

export type Instance = ReturnType<typeof createInstance>;
