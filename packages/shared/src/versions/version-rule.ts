export type VersionClock = {
  /** When the oldest edit that is not yet part of a version was committed; undefined if none. */
  readonly firstUnversionedEditAt: number | undefined;
  readonly lastEditAt: number | undefined;
  readonly now: number;
};

export type VersionRuleConfig = {
  /** After this much continuous editing since the last version (default 10 min). */
  readonly activeMs: number;
  /** After this much quiet with unversioned edits (default 5 min). */
  readonly idleMs: number;
};

/** True when an automatic version is due: 10 minutes of edits OR 5 minutes of quiet. */
export const isVersionDue = (c: VersionClock, cfg: VersionRuleConfig): boolean => {
  if (c.firstUnversionedEditAt === undefined || c.lastEditAt === undefined) return false;
  return c.now - c.firstUnversionedEditAt >= cfg.activeMs || c.now - c.lastEditAt >= cfg.idleMs;
};

/** The earliest instant at which `isVersionDue` becomes true if no further edit arrives. */
export const nextVersionCheckAt = (c: Omit<VersionClock, 'now'>, cfg: VersionRuleConfig): number | undefined => {
  if (c.firstUnversionedEditAt === undefined || c.lastEditAt === undefined) return undefined;
  return Math.min(c.firstUnversionedEditAt + cfg.activeMs, c.lastEditAt + cfg.idleMs);
};
