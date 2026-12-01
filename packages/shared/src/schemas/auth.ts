import { z } from 'zod';
import { emailSchema, idSchema, nameSchema, passwordSchema } from './common';

export const registerSchema = z.strictObject({ email: emailSchema, password: passwordSchema, name: nameSchema });
export const loginSchema = z.strictObject({ email: emailSchema, password: z.string().min(1, 'Enter your password').max(128) });
export const registerResultSchema = z.object({ status: z.literal('verification_sent') });
export const verifyEmailSchema = z.strictObject({ token: z.string().min(20).max(200), password: z.string().min(1, 'Enter the password you chose').max(128) });
export const passwordResetRequestSchema = z.strictObject({ email: emailSchema });
export const passwordResetConfirmSchema = z.strictObject({ token: z.string().min(20).max(200), password: passwordSchema });

export const userSchema = z.object({ id: idSchema, email: z.string(), name: z.string(), isServiceAdmin: z.boolean() });
export const sessionSchema = z.object({ accessToken: z.string(), user: userSchema });

export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type User = z.infer<typeof userSchema>;
export type Session = z.infer<typeof sessionSchema>;
