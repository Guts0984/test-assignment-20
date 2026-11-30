import pg from 'pg';
import * as Y from 'yjs';
import { describe, expect, it } from 'vitest';
import { indexLog } from '@docs/shared/authorship/authorship';
import { newDoc } from '@docs/shared/doc/build';
import { FRAGMENT } from '@docs/shared/doc/schema';
import { resolveAnchor } from '@docs/shared/anchors/anchors';
import { hasSuggestion } from '@docs/shared/suggestions/decide';
import { validateUpdate } from '@docs/shared/validation/validate-update';
import { loadSeedIfEmpty } from '../../src/seed/load';
import { buildSeedPlan } from '../../src/seed/plan';
import { cloneDatabase, workerDatabaseName } from '@docs/testkit/pool';
import { loadTestkitEnv } from '@docs/testkit/env';
import { useDb } from '../helpers';

const db = useDb();

type UpdateRow = { seq: number; author_id: string; kind: string; payload: Buffer; created_at: Date; yjs_client_id: number };

describe('seed', () => {
  it('loads into an empty database, once, and a second run changes nothing', async () => {
    const plan = buildSeedPlan('small', 'hash');
    expect(await loadSeedIfEmpty(db.pool, plan)).toEqual({ seeded: true });
    const count = async () => (await db.q.query<{ n: number }>('SELECT (SELECT count(*) FROM doc_updates)::int + (SELECT count(*) FROM pages)::int AS n')).rows[0]?.n;
    const before = await count();
    expect(before).toBeGreaterThan(14);
    expect(await loadSeedIfEmpty(db.pool, plan)).toEqual({ seeded: false });
    expect(await count()).toBe(before);
  });

  it('two concurrent starters on an empty database seed exactly once', async () => {
    const url = await cloneDatabase(loadTestkitEnv().TEST_DATABASE_ADMIN_URL, workerDatabaseName(db.ctx.runId, `${db.ctx.worker}c`));
    const fresh = new pg.Pool({ connectionString: url, max: 4 });
    try {
      const plan = buildSeedPlan('small', 'hash');
      const results = await Promise.all([loadSeedIfEmpty(fresh, plan), loadSeedIfEmpty(fresh, plan), loadSeedIfEmpty(fresh, plan)]);
      expect(results.filter((r) => r.seeded)).toHaveLength(1);
      expect((await fresh.query<{ n: number }>('SELECT count(*)::int AS n FROM users')).rows[0]?.n).toBe(8);
    } finally {
      await fresh.end();
    }
  });

  it('every seeded document is consistent: legal updates, snapshot + tail = full replay, states match the text', async () => {
    const pages = (await db.q.query<{ id: string; owner_id: string; direct_edit_banned: boolean }>('SELECT id, owner_id, direct_edit_banned FROM pages')).rows;
    expect(pages.length).toBe(14);
    let audited = 0;
    for (const page of pages) {
      const updates = (await db.q.query<UpdateRow>('SELECT seq, author_id, kind, payload, created_at, yjs_client_id FROM doc_updates WHERE doc_id = $1 ORDER BY seq', [page.id])).rows;
      const roles = new Map((await db.q.query<{ user_id: string; role: string }>('SELECT user_id, role FROM page_access WHERE page_id = $1', [page.id])).rows.map((r) => [r.user_id, r.role]));
      const clients = (await db.q.query<{ yjs_client_id: number; user_id: string }>('SELECT yjs_client_id, user_id FROM doc_clients WHERE doc_id = $1', [page.id])).rows;
      const sections = (await db.q.query<{ id: string; from_seq: number; to_seq: number | null }>('SELECT id, from_seq, to_seq FROM protected_sections WHERE doc_id = $1', [page.id])).rows;
      const editors = (await db.q.query<{ section_id: string; user_id: string }>('SELECT section_id, user_id FROM protected_section_editors WHERE section_id = ANY($1)', [sections.map((s) => s.id)])).rows;

      const doc = newDoc();
      for (const u of updates) {
        if (u.kind === 'client') {
          const role = u.author_id === page.owner_id ? 'owner' : (roles.get(u.author_id) as 'editor' | undefined);
          const active = sections.filter((s) => s.from_seq < u.seq && (s.to_seq === null || u.seq <= s.to_seq));
          const verdict = validateUpdate({
            base: doc,
            update: new Uint8Array(u.payload),
            sender: { userId: u.author_id, role: role ?? 'viewer', allowedClientIds: new Set(clients.filter((c) => c.user_id === u.author_id).map((c) => c.yjs_client_id)) },
            directEditBanned: page.direct_edit_banned,
            protections: new Map(active.map((s) => [s.id, new Set(editors.filter((e) => e.section_id === s.id).map((e) => e.user_id))])),
            maxUpdateBytes: 4_194_304,
            maxStructs: 100_000,
          });
          expect(verdict.ok, `page ${page.id} seq ${u.seq}: ${verdict.ok ? '' : verdict.error.code}`).toBe(true);
          audited++;
        }
        Y.applyUpdate(doc, new Uint8Array(u.payload));
      }

      const snap = (await db.q.query<{ up_to_seq: number; state: Buffer }>('SELECT up_to_seq, state FROM snapshots WHERE doc_id = $1', [page.id])).rows[0];
      if (snap) {
        const viaSnapshot = newDoc();
        Y.applyUpdate(viaSnapshot, new Uint8Array(snap.state));
        for (const u of updates) if (u.seq > snap.up_to_seq) Y.applyUpdate(viaSnapshot, new Uint8Array(u.payload));
        expect(Buffer.from(Y.encodeStateAsUpdate(viaSnapshot)).equals(Buffer.from(Y.encodeStateAsUpdate(doc)))).toBe(true);
      }
      expect(indexLog(updates.map((u) => ({ authorId: u.author_id, at: u.created_at.getTime(), update: new Uint8Array(u.payload) }))).size).toBeGreaterThan(0);

      const fragment = doc.getXmlFragment(FRAGMENT);
      for (const s of (await db.q.query<{ id: string; state: string }>('SELECT id, state FROM suggestions WHERE doc_id = $1', [page.id])).rows) {
        expect(hasSuggestion(fragment, s.id), `suggestion ${s.id} is ${s.state}`).toBe(s.state === 'open');
      }
      for (const t of (await db.q.query<{ state: string; anchor_start: Buffer; anchor_end: Buffer }>('SELECT state, anchor_start, anchor_end FROM comment_threads WHERE doc_id = $1', [page.id])).rows) {
        const alive = resolveAnchor(doc, { start: new Uint8Array(t.anchor_start), end: new Uint8Array(t.anchor_end) }) !== undefined;
        expect(alive, `thread is ${t.state}`).toBe(t.state !== 'detached');
      }
      const head = updates.length;
      const counter = (await db.q.query<{ next_seq: number }>('SELECT next_seq FROM doc_counters WHERE doc_id = $1', [page.id])).rows[0]?.next_seq;
      expect(counter).toBe(head + 1);
    }
    expect(audited).toBeGreaterThan(40);
  });

  it('the first real lease acquisition works on a seeded document and starts a new epoch', async () => {
    const { acquireLease } = await import('../../src/sql/lease');
    const page = (await db.q.query<{ id: string }>('SELECT id FROM pages LIMIT 1')).rows[0];
    expect(await acquireLease(db.pool, { docId: page?.id ?? '', me: 'a', addr: 'a:1', now: new Date('2026-06-01T00:00:00Z'), ttlMs: 3000, reason: 'acquire' })).toBe(1);
  });
});
