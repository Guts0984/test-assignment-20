/** Dependency-injection tokens. Providers are plain objects built by `createX(deps)` factories. */
export const TOKENS = {
  ENV: 'ENV',
  PG_POOL: 'PG_POOL',
  REDIS: 'REDIS',
  CLOCK: 'CLOCK',
  LIMITER: 'LIMITER',
  TRUSTED_PROXIES: 'TRUSTED_PROXIES',
  AUTH: 'AUTH',
  TEAMS: 'TEAMS',
  PAGES: 'PAGES',
  ACL: 'ACL',
  PUBLIC_LINKS: 'PUBLIC_LINKS',
  REVOCATION: 'REVOCATION',
  SYNC: 'SYNC',
  HUB: 'HUB',
  SYNC_RUNTIME: 'SYNC_RUNTIME',
  COLLAB: 'COLLAB',
} as const;
