import { z } from 'zod';
import { emailSchema, idSchema, nameSchema } from './common';

export const createTeamSchema = z.strictObject({ name: nameSchema });
export const inviteSchema = z.strictObject({ email: emailSchema });
export const acceptInvitationSchema = z.strictObject({ token: z.string().min(20).max(200) });

export const teamSchema = z.object({ id: idSchema, name: z.string(), role: z.enum(['owner', 'member']) });
export const memberSchema = z.object({ userId: idSchema, name: z.string(), email: z.string(), role: z.enum(['owner', 'member']) });
export const invitationSchema = z.object({ id: idSchema, email: z.string(), expiresAt: z.string() });
