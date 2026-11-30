'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { useForm } from 'react-hook-form';
import { createTeamSchema } from '@docs/shared/schemas/team';
import { useCreateTeam } from '@/entities/team';
import { applyServerErrors } from '@/shared/lib';
import { Button, Field } from '@/shared/ui';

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
