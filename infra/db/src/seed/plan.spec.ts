import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { buildSeedPlan } from './plan';
import { createRng } from './rng';
import { SEED_SIZES } from './types';

const digest = (p: ReturnType<typeof buildSeedPlan>): string =>
  createHash('sha256')
    .update(JSON.stringify(p, (_k, v: unknown) => (v instanceof Uint8Array ? Buffer.from(v).toString('base64') : v)))
    .digest('hex');

describe('seed plan', () => {
  it('is deterministic: two builds are byte-identical', () => {
    expect(digest(buildSeedPlan('small', 'hash'))).toBe(digest(buildSeedPlan('small', 'hash')));
  });

  it('matches the assignment sizes: 5 teams, 50 users, 300 pages', () => {
    const plan = buildSeedPlan('full', 'hash');
    expect([plan.teams.length, plan.users.length, plan.pages.length]).toEqual([5, 50, 300]);
    expect(SEED_SIZES.full).toMatchObject({ teams: 5, users: 50, pages: 300 });
  });

  it('covers every feature the assignment lists', () => {
    const plan = buildSeedPlan('full', 'hash');
    const states = new Set(plan.suggestions.map((s) => s.state));
    expect(plan.doc_updates.length).toBeGreaterThan(300 * 4);
    expect(plan.comment_threads.length).toBeGreaterThan(20);
    expect(plan.comments.length).toBeGreaterThan(20);
    expect(plan.protected_sections.length).toBeGreaterThan(20);
    expect(plan.versions.length).toBeGreaterThan(300);
    expect(plan.snapshots.length).toBeGreaterThan(50);
    expect([...states].sort()).toEqual(['accepted', 'open', 'rejected']);
    expect(new Set(plan.comment_threads.map((t) => t.state)).size).toBe(3);
    expect(plan.users.filter((u) => u.is_service_admin)).toHaveLength(1);
  });

  it('gives users multi-team membership and uses unique emails', () => {
    const plan = buildSeedPlan('full', 'hash');
    const teamsPerUser = new Map<unknown, number>();
    for (const m of plan.team_members) teamsPerUser.set(m.user_id, (teamsPerUser.get(m.user_id) ?? 0) + 1);
    expect([...teamsPerUser.values()].some((n) => n > 1)).toBe(true);
    expect(new Set(plan.users.map((u) => u.email)).size).toBe(50);
  });
});

describe('seed rng', () => {
  it('same seed gives the same sequence, different seeds differ', () => {
    const a = createRng(1);
    const b = createRng(1);
    const c = createRng(2);
    const seqA = Array.from({ length: 5 }, () => a.next());
    expect(Array.from({ length: 5 }, () => b.next())).toEqual(seqA);
    expect(Array.from({ length: 5 }, () => c.next())).not.toEqual(seqA);
  });

  it('produces well-formed uuids', () => {
    const r = createRng(7);
    for (let i = 0; i < 50; i++) expect(r.uuid()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});
