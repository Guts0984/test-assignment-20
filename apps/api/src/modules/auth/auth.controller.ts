import { Body, Controller, Get, HttpCode, Inject, Post, Req, Res } from '@nestjs/common';
import { ApiAcceptedResponse, ApiBearerAuth, ApiBody, ApiCookieAuth, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { loginSchema, passwordResetConfirmSchema, passwordResetRequestSchema, registerSchema, verifyEmailSchema, type LoginInput, type RegisterInput } from '@docs/shared/schemas/auth';
import { ApiErrors } from '../../common/api-errors';
import { ClientIp, CurrentUser, Public } from '../../common/decorators';
import { unwrap } from '../../common/errors';
import type { AuthUser } from '../../common/request';
import { TOKENS } from '../../common/tokens';
import { zod } from '../../common/zod.pipe';
import type { ApiEnv } from '../../config/env.schema';
import { LoginDto, PasswordResetConfirmDto, PasswordResetRequestDto, RegisterDto, RegisterResultDto, SessionDto, UserDto, VerifyEmailDto } from './dto/auth.dto';
import type { AuthService, Issued } from './domain/auth-service';

const REFRESH_COOKIE = 'refresh';
const COOKIE_PATH = '/api/auth';

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    @Inject(TOKENS.AUTH) private readonly auth: AuthService,
    @Inject(TOKENS.ENV) private readonly env: ApiEnv,
  ) {}

  private start(res: Response, issued: Issued) {
    res.cookie(REFRESH_COOKIE, issued.refreshToken, {
      httpOnly: true,
      sameSite: 'strict',
      secure: this.env.COOKIE_SECURE,
      path: COOKIE_PATH,
      maxAge: issued.refreshMaxAgeSec * 1000,
    });
    return issued.session;
  }

  /** Always answers the same way: whether the address already has an account is only told to the address itself, by mail. */
  @Public()
  @Post('register')
  @HttpCode(202)
  @ApiBody({ type: RegisterDto })
  @ApiAcceptedResponse({ type: RegisterResultDto })
  @ApiErrors()
  async register(@Body(zod(registerSchema)) body: RegisterInput, @ClientIp() ip: string) {
    unwrap(await this.auth.register(body, ip));
    return { status: 'verification_sent' as const };
  }

  /** The mailed token creates the account (once) and signs the person in. */
  @Public()
  @Post('verify-email')
  @HttpCode(200)
  @ApiBody({ type: VerifyEmailDto })
  @ApiOkResponse({ type: SessionDto })
  @ApiErrors(401, 429)
  async verifyEmail(@Body(zod(verifyEmailSchema)) body: { token: string; password: string }, @ClientIp() ip: string, @Res({ passthrough: true }) res: Response) {
    return this.start(res, unwrap(await this.auth.verifyEmail(body.token, body.password, ip)));
  }

  @Public()
  @Post('login')
  @HttpCode(200)
  @ApiBody({ type: LoginDto })
  @ApiOkResponse({ type: SessionDto })
  @ApiErrors(401)
  async login(@Body(zod(loginSchema)) body: LoginInput, @ClientIp() ip: string, @Res({ passthrough: true }) res: Response) {
    return this.start(res, unwrap(await this.auth.login(body, ip)));
  }

  @Public()
  @Post('refresh')
  @HttpCode(200)
  @ApiCookieAuth()
  @ApiOkResponse({ type: SessionDto })
  @ApiErrors(401)
  async refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const cookie = (req.cookies as Record<string, unknown> | undefined)?.[REFRESH_COOKIE];
    const result = await this.auth.refresh(typeof cookie === 'string' ? cookie : undefined);
    if (!result.ok) res.clearCookie(REFRESH_COOKIE, { path: COOKIE_PATH });
    return this.start(res, unwrap(result));
  }

  @Public()
  @Post('logout')
  @HttpCode(204)
  @ApiCookieAuth()
  @ApiErrors()
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<void> {
    const cookie = (req.cookies as Record<string, unknown> | undefined)?.[REFRESH_COOKIE];
    const bearer = typeof req.headers.authorization === 'string' ? /^Bearer (.+)$/.exec(req.headers.authorization)?.[1] : undefined;
    const claims = bearer ? await this.auth.authenticate(bearer) : undefined;
    await this.auth.logout(typeof cookie === 'string' ? cookie : undefined, claims?.ok ? claims.value.sessionId : undefined);
    res.clearCookie(REFRESH_COOKIE, { path: COOKIE_PATH });
  }

  @Public()
  @Post('password-reset')
  @HttpCode(202)
  @ApiBody({ type: PasswordResetRequestDto })
  @ApiErrors()
  async requestReset(@Body(zod(passwordResetRequestSchema)) body: { email: string }, @ClientIp() ip: string): Promise<void> {
    unwrap(await this.auth.requestPasswordReset(body.email, ip));
  }

  @Public()
  @Post('password-reset/confirm')
  @HttpCode(204)
  @ApiBody({ type: PasswordResetConfirmDto })
  @ApiErrors(401)
  async confirmReset(@Body(zod(passwordResetConfirmSchema)) body: { token: string; password: string }): Promise<void> {
    unwrap(await this.auth.confirmPasswordReset(body.token, body.password));
  }
}

@ApiBearerAuth()
@ApiTags('auth')
@Controller('me')
export class MeController {
  constructor(@Inject(TOKENS.AUTH) private readonly auth: AuthService) {}

  @Get()
  @ApiOkResponse({ type: UserDto })
  @ApiErrors(401)
  async me(@CurrentUser() user: AuthUser) {
    return unwrap(await this.auth.me(user.id));
  }
}
