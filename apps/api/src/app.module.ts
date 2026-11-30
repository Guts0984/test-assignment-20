import { Module, type DynamicModule } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { TOKENS } from './common/tokens';
import type { Core } from './bootstrap/core';
import { AuthController, MeController } from './modules/auth/auth.controller';
import { AuthGuard } from './modules/auth/auth.guard';
import { authProviders } from './modules/auth/auth.providers';
import { AdminController } from './modules/admin/admin.controller';
import { ExportController } from './modules/export/export.controller';
import { FilesController } from './modules/files/files.controller';
import { NotificationsController } from './modules/notifications/notifications.controller';
import { SearchController } from './modules/search/search.controller';
import { createTestClock, createTestHooks } from './modules/testing/domain/test-hooks';
import { TestClockController, TestHooksController } from './modules/testing/test-hooks.controller';
import { AclController } from './modules/acl/acl.controller';
import { domainProviders } from './modules/domain.providers';
import type { RevocationPort } from './modules/acl/domain/acl-service';
import { CommentsController, ProtectionsController, SuggestionsController, VersionsController } from './modules/collab/collab.controller';
import { createCollabService } from './modules/collab/domain/collab-service';
import { SyncGateway } from './modules/sync/sync.gateway';
import { SyncLifecycle } from './modules/sync/sync.lifecycle';
import { createSyncRuntime } from './modules/sync/sync.runtime';
import { PagesController } from './modules/pages/pages.controller';
import { PublicLinksController } from './modules/public-links/public-links.controller';
import { TeamsController } from './modules/teams/teams.controller';

@Module({})
export class AppModule {
  /** Wires the feature controllers to the dependencies in `core`. */
  static register(core: Core, revocation?: RevocationPort): DynamicModule {
    const runtime = createSyncRuntime(core);
    return {
      module: AppModule,
      controllers: [AuthController, MeController, TeamsController, PagesController, AclController, PublicLinksController, ProtectionsController, SuggestionsController, CommentsController, VersionsController,
        FilesController, ExportController, SearchController, NotificationsController, AdminController,
        ...(core.env.TEST_HOOKS ? [TestHooksController] : []),
        ...(core.env.TEST_HOOKS && core.offsetClock ? [TestClockController] : []),
      ],
      providers: [
        ...(core.env.TEST_HOOKS ? [{ provide: TOKENS.TEST_HOOKS, useValue: createTestHooks({ pool: core.pool }) }] : []),
        ...(core.env.TEST_HOOKS && core.offsetClock ? [{ provide: TOKENS.TEST_CLOCK, useValue: createTestClock({ pool: core.pool, clock: core.offsetClock }) }] : []),
        { provide: TOKENS.ENV, useValue: core.env },
        { provide: TOKENS.PG_POOL, useValue: core.pool },
        { provide: TOKENS.REDIS, useValue: core.redis },
        { provide: TOKENS.CLOCK, useValue: core.clock },
        { provide: TOKENS.LIMITER, useValue: core.limiter },
        { provide: TOKENS.TRUSTED_PROXIES, useValue: core.proxies },
        { provide: TOKENS.SYNC, useValue: runtime.sync },
        { provide: TOKENS.HUB, useValue: runtime.hub },
        { provide: TOKENS.SYNC_RUNTIME, useValue: runtime },
        { provide: TOKENS.COLLAB, useValue: createCollabService({ pool: core.pool, clock: core.clock, sync: runtime.sync, hub: runtime.hub, mentionDelayMs: core.env.MENTION_DELAY_MS }) },
        SyncGateway,
        SyncLifecycle,
        ...authProviders(core),
        ...domainProviders(core, revocation ?? runtime.revocation),
        { provide: APP_GUARD, useClass: AuthGuard },
      ],
    };
  }
}
