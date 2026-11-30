import { Inject, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { ADMIN_KEY, PUBLIC_KEY } from '../../common/decorators';
import { AppHttpException, unwrap } from '../../common/errors';
import { TOKENS } from '../../common/tokens';
import type { AuthService } from './domain/auth-service';

/** Global guard: every route needs a valid access token unless it is marked @Public(). */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(TOKENS.AUTH) private readonly auth: AuthService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, targets)) return true;

    const req = context.switchToHttp().getRequest<Request>();
    const header = req.headers.authorization;
    const match = typeof header === 'string' ? /^Bearer ([A-Za-z0-9._-]+)$/.exec(header) : null;
    if (!match?.[1]) throw new AppHttpException({ code: 'UNAUTHENTICATED', message: 'Authentication is required' });

    req.authUser = unwrap(await this.auth.authenticate(match[1]));
    if (this.reflector.getAllAndOverride<boolean>(ADMIN_KEY, targets) && !req.authUser.isServiceAdmin) {
      throw new AppHttpException({ code: 'FORBIDDEN', message: 'Service admin access is required' });
    }
    return true;
  }
}
