'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { createTeamSchema, inviteSchema } from '@docs/shared/schemas/team';
import { useCreateTeam, useInvite, useMembers } from '@/entities/team';
import { applyServerErrors } from '@/shared/lib';
import { Banner, Button, Field } from '@/shared/ui';

export const CreateTeamForm = ({ onCreated }: { onCreated: (teamId: string) => void }) => {
  const create = useCreateTeam();
  const { register, handleSubmit, setError, formState: { errors } } = useForm({ resolver: zodResolver(createTeamSchema), defaultValues: { name: '' } });
  return (
    <form
      noValidate
      className="flex flex-col gap-3"
      onSubmit={handleSubmit((v) => create.mutateAsync(v.name).then((t) => onCreated(t.id), (e: unknown) => void applyServerErrors(setError, e, ['name'])))}
    >
      <Field label="Team name" error={errors.name?.message} {...register('name')} />
      <Button type="submit" variant="primary" busy={create.isPending}>Create team</Button>
    </form>
  );
};

export const MembersPanel = ({ teamId, isOwner }: { teamId: string; isOwner: boolean }) => {
  const members = useMembers(teamId);
  const invite = useInvite(teamId);
  const [sent, setSent] = useState<string>();
  const { register, handleSubmit, reset, setError, formState: { errors } } = useForm({ resolver: zodResolver(inviteSchema), defaultValues: { email: '' } });
  return (
    <section aria-label="Team members" className="flex flex-col gap-3">
      <h2 className="text-lg font-semibold">Members</h2>
      <ul className="divide-y divide-line rounded-md border border-line bg-surface">
        {members.data?.map((m) => (
          <li key={m.userId} className="flex items-center justify-between px-3 py-2 text-sm">
            <span>{m.name} <span className="text-muted">{m.email}</span></span>
            <span className="text-muted">{m.role}</span>
          </li>
        ))}
      </ul>
      {isOwner ? (
        <form
          noValidate
          className="flex flex-col gap-2"
          onSubmit={handleSubmit((v) => invite.mutateAsync(v.email).then(() => { setSent(v.email); reset(); }, (e: unknown) => void applyServerErrors(setError, e, ['email'])))}
        >
          {sent ? <Banner tone="ok">Invitation sent to {sent}.</Banner> : null}
          <Field label="Invite by email" type="email" error={errors.email?.message} {...register('email')} />
          <Button type="submit" busy={invite.isPending}>Send invitation</Button>
        </form>
      ) : null}
    </section>
  );
};
