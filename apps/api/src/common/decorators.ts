import { SetMetadata, createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import type { AuthUser } from './request';

export const PUBLIC_KEY = 'isPublic';
export const ADMIN_KEY = 'adminOnly';

/** Routes are protected by default; this opts one out (login, register, public links, health). */
export const Public = () => SetMetadata(PUBLIC_KEY, true);
/** Only service admins may call the route. */
export const AdminOnly = () => SetMetadata(ADMIN_KEY, true);

export const CurrentUser = createParamDecorator((_data: unknown, ctx: ExecutionContext): AuthUser => {
  const req = ctx.switchToHttp().getRequest<Request>();
  if (!req.authUser) throw new Error('CurrentUser used on a route without authentication');
  return req.authUser;
});

export const ClientIp = createParamDecorator((_data: unknown, ctx: ExecutionContext): string => ctx.switchToHttp().getRequest<Request>().clientIp);
