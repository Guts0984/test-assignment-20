import { createZodDto } from 'nestjs-zod';
import { loginSchema, passwordResetConfirmSchema, passwordResetRequestSchema, registerResultSchema, registerSchema, sessionSchema, userSchema, verifyEmailSchema } from '@docs/shared/schemas/auth';

export class RegisterDto extends createZodDto(registerSchema) {}
export class RegisterResultDto extends createZodDto(registerResultSchema) {}
export class VerifyEmailDto extends createZodDto(verifyEmailSchema) {}
export class LoginDto extends createZodDto(loginSchema) {}
export class PasswordResetRequestDto extends createZodDto(passwordResetRequestSchema) {}
export class PasswordResetConfirmDto extends createZodDto(passwordResetConfirmSchema) {}
export class SessionDto extends createZodDto(sessionSchema) {}
export class UserDto extends createZodDto(userSchema) {}
