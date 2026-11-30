import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { Logger } from '@nestjs/common';
import type { Core } from '../../bootstrap/core';
import { createHostManager, type HostManager } from '../leases/domain/host-manager';
import { startNotifyListener, type CommitListener } from '@docs/db/notify-listener';
import { createHub, type Hub } from './domain/hub';
import { createInstance, type Instance } from './domain/instance';
import { createInternalClient, createInternalServer, type InternalClient } from './domain/internal';
import { createRevocation } from './domain/revocation';
import { createSyncService, type SyncService } from './domain/sync-service';
import { createCommandEngine } from './domain/command-engine';
import { createWriteEngine } from './domain/write-engine';

export type SyncRuntime = {
  readonly hub: Hub;
  readonly sync: SyncService;
  readonly instance: Instance;
  readonly internal: InternalClient;
  readonly manager: HostManager;
  readonly revocation: ReturnType<typeof createRevocation>;
  /** Where other copies reach this one; known once `start` has run. */
  readonly address: () => string;
  readonly start: () => Promise<void>;
  readonly stop: () => Promise<void>;
};

const MAX_STRUCTS = 100_000;
const VERSION_IDLE_MS = 300_000;

/** Wires the realtime side of one api copy. Nothing connects until `start`. */
export const createSyncRuntime = (core: Core): SyncRuntime => {
  const { env, pool, clock, limiter } = core;
  const logger = new Logger('Sync');
  const me = `${env.INSTANCE_ID}#${randomBytes(3).toString('hex')}`;
  let address = '';
  let listener: CommitListener | undefined;

  const hub = createHub();
  const internal = createInternalClient({ secret: env.INTERNAL_SECRET, timeoutMs: env.FORWARD_TIMEOUT_MS, slowTimeoutMs: env.LEASE_TTL_MS });

  const manager = createHostManager({
    pool, clock, me, addr: () => address, ttlMs: env.LEASE_TTL_MS, renewMs: env.LEASE_RENEW_MS, idleReleaseMs: env.HOST_IDLE_RELEASE_MS,
    hasSubscribers: hub.hasSubscribers,
    onDropped: (docId, reason) => logger.log(`stopped hosting ${docId}: ${reason}`),
  });

  const instance = createInstance({
    pool, clock, me, addr: () => address, heartbeatMs: env.INSTANCE_HEARTBEAT_MS, ttlMs: env.LEASE_TTL_MS,
    onFrozen: () => {
      logger.warn('this copy was frozen for longer than a lease: dropping all documents and connections');
      manager.fenceAll('process was frozen');
      hub.disconnectAll();
    },
  });

  const engine = createWriteEngine({
    pool, clock, manager, maxUpdateBytes: env.LIMIT_UPDATE_MAX_BYTES, maxStructs: MAX_STRUCTS, compactionEvery: env.COMPACTION_EVERY_N_UPDATES,
    versionIdleMs: VERSION_IDLE_MS, retryAfterMs: env.LEASE_POLL_MS, emit: hub.broadcast, threadsChanged: hub.threadsChanged, mentionDelayMs: env.MENTION_DELAY_MS,
  });

  const commands = createCommandEngine({
    pool, clock, manager, maxUpdateBytes: env.LIMIT_UPDATE_MAX_BYTES, maxStructs: MAX_STRUCTS, emit: hub.broadcast, threadsChanged: hub.threadsChanged,
  });

  const sync = createSyncService({
    pool, clock, manager, engine, commands, limiter, internal,
    config: { updatesPerSec: env.LIMIT_UPDATES_PER_SEC, updatesBurst: env.LIMIT_UPDATES_BURST, maxUpdateBytes: env.LIMIT_UPDATE_MAX_BYTES, pollMs: env.LEASE_POLL_MS, maxCatchUpRows: 2000 },
  });

  const revocation = createRevocation({ hub, instance, internal, liveWithinMs: env.LEASE_TTL_MS * 2 });

  const server = createInternalServer({
    secret: env.INTERNAL_SECRET,
    maxBodyBytes: env.LIMIT_UPDATE_MAX_BYTES * 2 + 4096,
    handlers: {
      forward: sync.submitForwarded,
      command: (docId, userId, command) => sync.runForwardedCommand(userId, docId, command),
      revoke: async (pageId, userId) => void (await hub.kick(pageId, userId)),
      advanceClock: (ms) => core.offsetClock?.advance(ms),
      hosted: () => manager.list().map((h) => ({ docId: h.docId, epoch: h.epoch, headSeq: h.headSeq })),
    },
  });

  return {
    hub, sync, instance, internal, manager, revocation,
    address: () => address,
    start: async () => {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(env.INTERNAL_PORT, '0.0.0.0', resolve);
      });
      address = `http://${env.INTERNAL_HOST}:${(server.address() as AddressInfo).port}`;
      await instance.start();
      manager.start();
      listener = startNotifyListener({
        connectionString: env.DATABASE_URL,
        handlers: {
          doc_committed: (payload) => {
            const [docId, seq] = payload.split(':');
            if (docId && seq && Number.isInteger(Number(seq))) hub.hintHead(docId, Number(seq));
          },
          notification: (userId) => hub.notifyUser(userId),
          session_revoked: (sessionId) => hub.endSession(sessionId),
          // the shared test clock: only present, and only followed, when time is controlled
          ...(core.offsetClock ? { test_clock: (v: string) => core.offsetClock?.set(Number(v)) } : {}),
        },
      });
      logger.log(`${me} internal address ${address}`);
    },
    stop: async () => {
      manager.stop();
      instance.stop();
      await listener?.stop();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
};
