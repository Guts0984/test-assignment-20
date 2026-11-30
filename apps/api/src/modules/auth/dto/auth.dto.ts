import { createZodDto } from 'nestjs-zod';
import { loginSchema, passwordResetConfirmSchema, passwordResetRequestSchema, registerSchema, sessionSchema, userSchema } from '@docs/shared/schemas/auth';

export class RegisterDto extends createZodDto(registerSchema) {}
export class LoginDto extends createZodDto(loginSchema) {}
export class PasswordResetRequestDto extends createZodDto(passwordResetRequestSchema) {}
export class PasswordResetConfirmDto extends createZodDto(passwordResetConfirmSchema) {}
export class SessionDto extends createZodDto(sessionSchema) {}
export class UserDto extends createZodDto(userSchema) {}
