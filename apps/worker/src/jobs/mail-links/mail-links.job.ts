import { z } from 'zod';
import { DONE, type Deps, type Handler } from '../types';

const reset = z.object({ userId: z.uuid(), token: z.string().min(20) });
const verify = z.object({ email: z.string(), token: z.string().min(20).nullable() });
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

/** Nothing the person registering typed (their name, for one) goes into the mail: it may be somebody else's address. */
export const createVerifyEmailHandler = (d: Deps): Handler => async (job) => {
  const p = verify.parse(job.payload);
  await d.mail.send(
    p.token === null
      ? {
          to: p.email,
          subject: 'You already have an account',
          text: `Someone tried to register with this address, but you already have an account.\n\nSign in: ${d.config.publicAppUrl}/login\nIf you forgot your password, reset it there. If this was not you, you can ignore this email.\n`,
        }
      : {
          to: p.email,
          subject: 'Confirm your email address',
          text: `Confirm your address to finish registering:\n${d.config.publicAppUrl}/verify-email?token=${p.token}\n\nIf you did not register, ignore this email: no account is created until the link is opened.\n`,
        },
  );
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
