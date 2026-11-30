import { createHash } from 'node:crypto';
import { personName, title } from './content';
import { buildHistory, type PageSeed } from './history';
import { createRng } from './rng';
import { DEMO_PUBLIC_TOKEN, SEED_SIZES, emptyPlan, userEmail, type Row, type SeedPlan, type SeedSize } from './types';

const SEED = 20260101;
const BASE = Date.UTC(2026, 0, 1);
const ROLES = ['editor', 'editor', 'commenter', 'commenter', 'viewer', 'viewer'] as const;

const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');

const notification = (m: Row, at: Date): Row => ({
  recipient_id: m.recipient_id,
  doc_id: m.doc_id,
  kind: 'mention',
  mention_id: m.mention_id,
  dedupe_key: `mention:${String(m.doc_id)}:${String(m.mention_id)}`,
  payload: { docId: m.doc_id, mentionId: m.mention_id },
  read_at: null,
  emailed_at: null,
  created_at: at,
});

/** The whole demo data set as rows. Pure and deterministic: the same size always yields the same plan. */
export const buildSeedPlan = (size: SeedSize, passwordHash: string): SeedPlan => {
  const cfg = SEED_SIZES[size];
  const rng = createRng(SEED);
  const plan = emptyPlan();
  let clientIdCounter = 1000;
  const alloc = { nextClientId: () => clientIdCounter++ };

  const userIds = Array.from({ length: cfg.users }, () => rng.uuid());
  userIds.forEach((id, i) => {
    plan.users.push({
      id,
      email: userEmail(i + 1),
      name: i === 0 ? 'Service Admin' : personName(i),
      password_hash: passwordHash,
      is_service_admin: i === 0,
      created_at: new Date(BASE),
    });
  });

  const teamIds = Array.from({ length: cfg.teams }, () => rng.uuid());
  const members: string[][] = teamIds.map(() => []);
  userIds.forEach((id, i) => members[i % cfg.teams]?.push(id));
  members.forEach((m, k) => {
    for (const extra of (members[(k + 1) % cfg.teams] ?? []).slice(0, 2)) if (!m.includes(extra)) m.push(extra);
  });
  teamIds.forEach((teamId, k) => {
    const team = members[k] ?? [];
    plan.teams.push({ id: teamId, name: `Team ${k + 1}`, created_by: team[0], created_at: new Date(BASE) });
    team.forEach((userId, n) =>
      plan.team_members.push({ team_id: teamId, user_id: userId, role: n === 0 ? 'owner' : 'member', created_at: new Date(BASE) }),
    );
  });

  const perTeam = Math.floor(cfg.pages / cfg.teams);
  let pageNo = 0;
  teamIds.forEach((teamId, k) => {
    const team = members[k] ?? [];
    const depths = new Map<string, number>();
    const pagesOfTeam: string[] = [];
    for (let j = 0; j < perTeam; j++, pageNo++) {
      const id = rng.uuid();
      const parents = pagesOfTeam.filter((p) => (depths.get(p) ?? 0) < 3);
      const parent = j > 0 && parents.length > 0 && rng.chance(0.6) ? rng.pick(parents) : null;
      depths.set(id, parent ? (depths.get(parent) ?? 0) + 1 : 0);
      pagesOfTeam.push(id);
      const ownerId = rng.pick(team);
      const pageTitle = title(rng);
      const shares = rng
        .shuffle(team.filter((u) => u !== ownerId))
        .slice(0, rng.int(0, 4))
        .map((userId) => ({ userId, role: rng.pick(ROLES) }));
      const editors = shares.filter((s) => s.role === 'editor').map((s) => s.userId);
      const commenters = shares.filter((s) => s.role === 'commenter').map((s) => s.userId);
      const withAccess = shares.map((s) => s.userId);
      const createdAt = new Date(BASE + pageNo * 3_600_000);
      const flags: PageSeed = {
        pageId: id,
        teamId,
        ownerId,
        editors,
        commenters,
        banned: editors.length > 0 && rng.chance(0.1),
        protect: rng.chance(0.25),
        suggest: editors.length > 0 && rng.chance(0.35),
        comment: rng.chance(0.4),
        mention: withAccess.length > 0 && rng.chance(0.2) ? { userId: rng.pick(withAccess), name: 'Colleague' } : undefined,
        edits: rng.int(cfg.minEdits, cfg.maxEdits),
        baseTime: createdAt.getTime(),
      };
      plan.pages.push({
        id,
        team_id: teamId,
        parent_id: parent,
        owner_id: ownerId,
        title: pageTitle,
        position: j,
        trashed_at: null,
        trashed_root_id: null,
        direct_edit_banned: flags.banned,
        acl_version: shares.length,
        created_at: createdAt,
      });
      shares.forEach((s, n) => {
        plan.page_access.push({ page_id: id, user_id: s.userId, role: s.role, granted_by: ownerId, created_at: createdAt });
        plan.page_access_log.push({ page_id: id, user_id: s.userId, role: s.role, acl_version: n + 1, at: createdAt });
      });

      const h = buildHistory(flags, rng, alloc);
      const head = h.updates.length;
      plan.doc_counters.push({ doc_id: id, next_seq: head + 1 });
      plan.doc_leases.push({ doc_id: id, holder: null, holder_addr: null, epoch: 0, expires_at: new Date(0), handoff_to: null });
      plan.doc_clients.push(...h.clients);
      plan.doc_updates.push(...h.updates);
      plan.snapshots.push(...h.snapshots);
      plan.versions.push(...h.versions);
      plan.protected_sections.push(...h.sections);
      plan.protected_section_editors.push(...h.sectionEditors);
      plan.suggestions.push(...h.suggestions);
      plan.comment_threads.push(...h.threads);
      plan.comments.push(...h.comments);
      plan.mentions_seen.push(...h.mentions);
      h.mentions.forEach((m) => plan.notifications.push(notification(m, createdAt)));
      plan.search_docs.push({ doc_id: id, team_id: teamId, title: pageTitle, body_text: h.bodyText, indexed_seq: head });
      if (pageNo % 37 === 0) {
        const token = pageNo === 0 ? DEMO_PUBLIC_TOKEN : `${DEMO_PUBLIC_TOKEN}-${pageNo}`;
        plan.public_links.push({ token_hash: sha256(token), page_id: id, created_by: ownerId, created_at: createdAt, revoked_at: null });
      }
    }
  });
  return plan;
};
