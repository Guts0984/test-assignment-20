export type Row = Record<string, unknown>;

export type SeedSize = 'small' | 'full';

export type SeedConfig = {
  readonly teams: number;
  readonly users: number;
  readonly pages: number;
  readonly minEdits: number;
  readonly maxEdits: number;
};

export const SEED_SIZES: Readonly<Record<SeedSize, SeedConfig>> = {
  small: { teams: 2, users: 8, pages: 14, minEdits: 4, maxEdits: 8 },
  // Reduced from the assignment's 5 teams / 50 users / 300 pages by the user's explicit permission (plan.md DV-13).
  full: { teams: 3, users: 12, pages: 42, minEdits: 5, maxEdits: 14 },
};

/** Tables in foreign-key order: each can be inserted after the ones before it. */
export const TABLE_ORDER = [
  'users', 'teams', 'team_members', 'pages', 'page_access', 'page_access_log', 'doc_counters', 'doc_leases',
  'doc_clients', 'doc_updates', 'snapshots', 'versions', 'protected_sections', 'protected_section_editors',
  'suggestions', 'comment_threads', 'comments', 'search_docs', 'mentions_seen', 'notifications', 'public_links',
] as const;

export type SeedTable = (typeof TABLE_ORDER)[number];
export type SeedPlan = Readonly<Record<SeedTable, Row[]>>;

export const emptyPlan = (): Record<SeedTable, Row[]> =>
  Object.fromEntries(TABLE_ORDER.map((t) => [t, [] as Row[]])) as Record<SeedTable, Row[]>;

/** Stable demo credentials, documented in the README. */
export const DEMO_PASSWORD = 'DemoPass123!';
export const ADMIN_EMAIL = 'admin@example.test';
export const userEmail = (n: number): string => (n === 1 ? ADMIN_EMAIL : `user${String(n).padStart(2, '0')}@example.test`);
export const DEMO_PUBLIC_TOKEN = 'demo-public-link-token';
