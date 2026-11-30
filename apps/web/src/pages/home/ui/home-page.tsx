'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { useTeams } from '@/entities/team';
import { CreateTeamForm } from '@/features/team-admin';
import { AppShell } from '@/widgets/app-shell';
import { Spinner } from '@/shared/ui';

/** Sends people to their first team, or lets a new person create one. */
export const HomePage = () => {
  const router = useRouter();
  const teams = useTeams();
  const first = teams.data?.[0];
  useEffect(() => {
    if (first) router.replace(`/teams/${first.id}`);
  }, [first, router]);
  return (
    <AppShell>
      {teams.isLoading || first ? (
        <Spinner />
      ) : (
        <div className="mx-auto flex max-w-md flex-col gap-4">
          <h1 className="text-2xl font-semibold">Welcome</h1>
          <p className="text-muted">Create a team to start writing together.</p>
          <CreateTeamForm onCreated={(id) => router.replace(`/teams/${id}`)} />
        </div>
      )}
    </AppShell>
  );
};
