import type { Provider } from '@nestjs/common';
import { TOKENS } from '../../common/tokens';
import type { Core } from '../../bootstrap/core';
import { createAuthService } from './domain/auth-service';
import { createPasswordHasher } from './domain/passwords';
import { createAccessTokens } from './domain/tokens';

export const authProviders = (core: Core): Provider[] => {
  const { env } = core;
  const service = createAuthService({
    pool: core.pool,
    clock: core.clock,
    hasher: createPasswordHasher({ memoryKib: env.ARGON2_MEMORY_KIB }),
    tokens: createAccessTokens({ secret: env.JWT_ACCESS_SECRET, ttlSec: env.ACCESS_TOKEN_TTL_SEC, clock: core.clock }),
    limiter: core.limiter,
    config: {
      refreshTtlSec: env.REFRESH_TOKEN_TTL_SEC,
      refreshGraceSec: env.REFRESH_REUSE_GRACE_SEC,
      resetTtlSec: 3600,
      verifyTtlSec: env.VERIFY_EMAIL_TTL_SEC,
      mailsPerRecipientPerHour: env.LIMIT_MAILS_PER_RECIPIENT_PER_HOUR,
      loginFailuresPerAccountIp: env.LIMIT_LOGIN_PER_ACCOUNT_IP,
      loginWindowSec: env.LIMIT_LOGIN_WINDOW_SEC,
      registerPerHour: env.LIMIT_REGISTER_PER_HOUR,
      ipLoginPerMin: env.IP_LIMIT_LOGIN_PER_MIN,
      ipResetPerHour: env.IP_LIMIT_PASSWORD_RESET_PER_HOUR,
      ipVerifyPerHour: env.IP_LIMIT_VERIFY_PER_HOUR,
      adminEmails: new Set(env.SERVICE_ADMIN_EMAILS),
    },
  });
  return [{ provide: TOKENS.AUTH, useValue: service }];
};
