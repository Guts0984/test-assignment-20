import { z } from 'zod';
import { DONE, type Deps, type Handler } from '../types';

const reset = z.object({ userId: z.uuid(), token: z.string().min(20) });
const invite = z.object({ invitationId: z.uuid(), email: z.string(), teamId: z.uuid(), token: z.string().min(20), invitedBy: z.uuid() });

export const createPasswordResetEmailHandler = (d: Deps): Handler => async (job) => {
  const p = reset.parse(job.payload);
  const user = (await d.q.query<{ email: string; name: string }>('SELECT email, name FROM users WHERE id = $1', [p.userId])).rows[0];
  if (!user) return DONE;
  await d.mail.send({
    to: user.email,
    subject: 'Reset your password',
    text: `Hi ${user.name},\n\nUse this link to choose a new password (valid for one hour):\n${d.config.publicAppUrl}/reset-password?token=${p.token}\n\nIf you did not ask for this, you can ignore this email.\n`,
  });
  return DONE;
};

export const createInvitationEmailHandler = (d: Deps): Handler => async (job) => {
  const p = invite.parse(job.payload);
  const row = (
    await d.q.query<{ team: string; inviter: string }>('SELECT t.name AS team, u.name AS inviter FROM teams t, users u WHERE t.id = $1 AND u.id = $2', [p.teamId, p.invitedBy])
  ).rows[0];
  if (!row) return DONE;
  await d.mail.send({
    to: p.email,
    subject: `${row.inviter} invited you to ${row.team}`,
    text: `${row.inviter} invited you to the team "${row.team}".\n\nAccept the invitation:\n${d.config.publicAppUrl}/invitations/accept?token=${p.token}\n`,
  });
  return DONE;
};
