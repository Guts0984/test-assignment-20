import type { Provider } from '@nestjs/common';
import type { Core } from '../bootstrap/core';
import { TOKENS } from '../common/tokens';
import { createAclService, noopRevocation, type RevocationPort } from './acl/domain/acl-service';
import { createPagesService } from './pages/domain/pages-service';
import { createPublicLinksService } from './public-links/domain/public-links-service';
import { createTeamsService } from './teams/domain/teams-service';

/** Services that only need the shared core. The realtime layer overrides the revocation port. */
export const domainProviders = (core: Core, revocation: RevocationPort = noopRevocation): Provider[] => {
  const { env, pool, clock, limiter } = core;
  return [
    { provide: TOKENS.REVOCATION, useValue: revocation },
    { provide: TOKENS.TEAMS, useValue: createTeamsService({ pool, clock, limiter, invitesPerHour: env.LIMIT_INVITES_PER_HOUR, invitationTtlDays: env.INVITATION_TTL_DAYS }) },
    { provide: TOKENS.PAGES, useValue: createPagesService({ pool, clock, config: { trashRetentionDays: env.TRASH_RETENTION_DAYS } }) },
    { provide: TOKENS.ACL, useValue: createAclService({ pool, clock, revocation }) },
    { provide: TOKENS.PUBLIC_LINKS, useValue: createPublicLinksService({ pool, clock }) },
  ];
};
