import type { Provider } from '@nestjs/common';
import type { Core } from '../bootstrap/core';
import { TOKENS } from '../common/tokens';
import { createAclService, noopRevocation, type RevocationPort } from './acl/domain/acl-service';
import { createAdminService } from './admin/domain/admin-service';
import { createExportService } from './export/domain/export-service';
import { createFilesService } from './files/domain/files-service';
import { createNotificationsService } from './notifications/domain/notifications-service';
import { createSearchService } from './search/domain/search-service';
import { createPagesService } from './pages/domain/pages-service';
import { createPublicLinksService } from './public-links/domain/public-links-service';
import { createTeamsService } from './teams/domain/teams-service';

/** Services that only need the shared core. The realtime layer overrides the revocation port. */
export const domainProviders = (core: Core, revocation: RevocationPort = noopRevocation): Provider[] => {
  const { env, pool, clock, limiter, storage } = core;
  const files = createFilesService({
    pool, clock, storage, limiter,
    config: { secret: env.SIGNED_LINK_SECRET, linkTtlSec: env.SIGNED_LINK_TTL_SEC, maxBytes: env.UPLOAD_MAX_BYTES, uploadPerMin: env.IP_LIMIT_UPLOAD_PER_MIN },
  });
  return [
    { provide: TOKENS.FILES, useValue: files },
    { provide: TOKENS.EXPORTS, useValue: createExportService({ pool, clock, storage, limiter, issue: files.issue, config: { secret: env.SIGNED_LINK_SECRET, exportsPerHour: env.IP_LIMIT_EXPORT_PER_HOUR } }) },
    { provide: TOKENS.SEARCH, useValue: createSearchService({ pool, limiter, perMin: env.IP_LIMIT_SEARCH_PER_MIN }) },
    { provide: TOKENS.NOTIFICATIONS, useValue: createNotificationsService({ pool, clock }) },
    { provide: TOKENS.ADMIN, useValue: createAdminService({ pool, clock, liveWithinMs: env.LEASE_TTL_MS * 2 }) },
    { provide: TOKENS.REVOCATION, useValue: revocation },
    { provide: TOKENS.TEAMS, useValue: createTeamsService({ pool, clock, limiter, revocation, invitesPerHour: env.LIMIT_INVITES_PER_HOUR, invitesPerRecipientPerDay: env.LIMIT_INVITES_PER_RECIPIENT_PER_DAY, teamsPerDay: env.LIMIT_TEAMS_PER_DAY, invitationTtlDays: env.INVITATION_TTL_DAYS }) },
    { provide: TOKENS.PAGES, useValue: createPagesService({ pool, clock, config: { trashRetentionDays: env.TRASH_RETENTION_DAYS } }) },
    { provide: TOKENS.ACL, useValue: createAclService({ pool, clock, revocation }) },
    { provide: TOKENS.PUBLIC_LINKS, useValue: createPublicLinksService({ pool, clock }) },
  ];
};
