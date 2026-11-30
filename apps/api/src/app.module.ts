import { Module, type DynamicModule } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { TOKENS } from './common/tokens';
import type { Core } from './bootstrap/core';
import { AuthController, MeController } from './modules/auth/auth.controller';
import { AuthGuard } from './modules/auth/auth.guard';
import { authProviders } from './modules/auth/auth.providers';
import { AclController } from './modules/acl/acl.controller';
import { domainProviders } from './modules/domain.providers';
import type { RevocationPort } from './modules/acl/domain/acl-service';
import { PagesController } from './modules/pages/pages.controller';
import { PublicLinksController } from './modules/public-links/public-links.controller';
import { TeamsController } from './modules/teams/teams.controller';

@Module({})
export class AppModule {
  /** Wires the feature controllers to the dependencies in `core`. */
  static register(core: Core, revocation?: RevocationPort): DynamicModule {
    return {
      module: AppModule,
      controllers: [AuthController, MeController, TeamsController, PagesController, AclController, PublicLinksController],
      providers: [
        { provide: TOKENS.ENV, useValue: core.env },
        { provide: TOKENS.PG_POOL, useValue: core.pool },
        { provide: TOKENS.REDIS, useValue: core.redis },
        { provide: TOKENS.CLOCK, useValue: core.clock },
        { provide: TOKENS.LIMITER, useValue: core.limiter },
        ...authProviders(core),
        ...domainProviders(core, revocation),
        { provide: APP_GUARD, useClass: AuthGuard },
      ],
    };
  }
}
