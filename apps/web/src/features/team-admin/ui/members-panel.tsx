'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { inviteSchema } from '@docs/shared/schemas/team';
import { useInvite, useMembers, useRemoveMember, type Member } from '@/entities/team';
import { failureOf } from '@/shared/api';
import { applyServerErrors, messageFor } from '@/shared/lib';
import { Banner, Button, Field } from '@/shared/ui';

const ROLE: Readonly<Record<Member['role'], string>> = { owner: 'Team owner', member: 'Member' };

const InviteForm = ({ teamId }: { teamId: string }) => {
  const invite = useInvite(teamId);
  const [sent, setSent] = useState<string>();
  const [formError, setFormError] = useState<string>();
  const { register, handleSubmit, reset, setError, formState: { errors } } = useForm({ resolver: zodResolver(inviteSchema), defaultValues: { email: '' } });
  return (
    <form
      noValidate
      className="flex flex-col gap-2"
      onSubmit={handleSubmit(async (v) => {
        setFormError(undefined);
        try {
          await invite.mutateAsync(v.email);
          setSent(v.email);
          reset();
        } catch (e) {
          setFormError(applyServerErrors(setError, e, ['email']));
        }
      })}
    >
      {formError ? <Banner tone="error">{formError}</Banner> : null}
      {sent ? <Banner tone="ok">Invitation sent to {sent}.</Banner> : null}
      <Field label="Invite by email" type="email" error={errors.email?.message} {...register('email')} />
      <Button type="submit" busy={invite.isPending}>Send invitation</Button>
    </form>
  );
};

/** Asks once more before someone loses access: the second press within the same row does it. */
const RemoveButton = ({ label, busy, onConfirm }: { label: string; busy: boolean; onConfirm: () => void }) => {
  const [asked, setAsked] = useState(false);
  return asked ? (
    <span className="flex gap-1">
      <Button variant="danger" className="min-h-9" busy={busy} onClick={onConfirm}>Yes, {label.toLowerCase()}</Button>
      <Button className="min-h-9" onClick={() => setAsked(false)}>Cancel</Button>
    </span>
  ) : (
    <Button variant="danger" className="min-h-9" onClick={() => setAsked(true)}>{label}</Button>
  );
};

export const MembersPanel = ({ teamId, isOwner, meId, onLeft }: { teamId: string; isOwner: boolean; meId: string; onLeft: () => void }) => {
  const members = useMembers(teamId);
  const remove = useRemoveMember(teamId);
  return (
    <section aria-label="Team members" className="flex flex-col gap-3">
      <h2 className="text-lg font-semibold">Members</h2>
      {remove.error ? <Banner tone="error">{messageFor(failureOf(remove.error).code)}</Banner> : null}
      <ul className="divide-y divide-line rounded-md border border-line bg-surface">
        {members.data?.map((m) => (
          <li key={m.userId} data-testid="member" className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
            <span className="min-w-0 break-words">{m.name} <span className="break-all text-muted">{m.email}</span></span>
            <span className="flex items-center gap-2">
              <span className="text-muted">{ROLE[m.role]}</span>
              {m.userId === meId && m.role !== 'owner' ? <RemoveButton label="Leave team" busy={remove.isPending} onConfirm={() => remove.mutate(m.userId, { onSuccess: onLeft })} /> : null}
              {m.userId !== meId && isOwner ? <RemoveButton label="Remove" busy={remove.isPending} onConfirm={() => remove.mutate(m.userId)} /> : null}
            </span>
          </li>
        ))}
      </ul>
      {isOwner ? <InviteForm teamId={teamId} /> : null}
    </section>
  );
};
