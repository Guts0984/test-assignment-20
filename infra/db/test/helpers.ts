import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll } from 'vitest';
import { createWorkerContext, type WorkerContext } from '@docs/testkit/worker-context';
import { fromPg, type Queryable } from '../src/queryable';

export type Db = { ctx: WorkerContext; pool: pg.Pool; q: Queryable };

/** One migrated database clone per Vitest worker; tiny fixtures are created per test. */
export const useDb = (): Db => {
  const db = {} as { -readonly [K in keyof Db]: Db[K] };
  beforeAll(async () => {
    db.ctx = await createWorkerContext();
    db.pool = new pg.Pool({ connectionString: db.ctx.databaseUrl, max: 30 });
    db.q = fromPg(db.pool);
  });
  afterAll(async () => {
    await db.pool.end();
  });
  return db;
};

const suffix = (): string => randomUUID().slice(0, 8);

export const mkUser = async (q: Queryable, name = 'user'): Promise<string> => {
  const id = randomUUID();
  await q.query('INSERT INTO users (id, email, name, password_hash, created_at) VALUES ($1, $2, $3, $4, now())', [id, `${name}-${suffix()}@example.test`, name, 'x']);
  return id;
};

export const mkTeam = async (q: Queryable, ownerId: string): Promise<string> => {
  const id = randomUUID();
  await q.query('INSERT INTO teams (id, name, created_by, created_at) VALUES ($1, $2, $3, now())', [id, `team-${suffix()}`, ownerId]);
  await q.query("INSERT INTO team_members (team_id, user_id, role, created_at) VALUES ($1, $2, 'owner', now())", [id, ownerId]);
  return id;
};

export const mkPage = async (q: Queryable, teamId: string, ownerId: string, parentId: string | null = null): Promise<string> => {
  const id = randomUUID();
  await q.query('INSERT INTO pages (id, team_id, parent_id, owner_id, title, created_at) VALUES ($1, $2, $3, $4, $5, now())', [id, teamId, parentId, ownerId, `page-${suffix()}`]);
  return id;
};

export type World = { userId: string; teamId: string; pageId: string };

export const mkWorld = async (q: Queryable): Promise<World> => {
  const userId = await mkUser(q, 'owner');
  const teamId = await mkTeam(q, userId);
  const pageId = await mkPage(q, teamId, userId);
  return { userId, teamId, pageId };
};
