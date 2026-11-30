'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTeams } from '@/entities/team';
import { useTrash, useRestorePage } from '@/entities/page';
import { CreateTeamForm, MembersPanel } from '@/features/team-admin';
import { useCurrentUser } from '@/entities/user';
import { Button, Empty } from '@/shared/ui';
import { AppShell } from '@/widgets/app-shell';
import { PageTree } from '@/widgets/page-tree';

export const TeamPage = ({ teamId }: { teamId: string }) => {
  const router = useRouter();
  const teams = useTeams();
  const me = useCurrentUser();
  const team = teams.data?.find((t) => t.id === teamId);
  const trash = useTrash(teamId);
  const restore = useRestorePage();
  return (
    <AppShell
      sidebar={
        <div className="flex flex-col gap-4">
          <label className="flex flex-col gap-1 text-xs text-muted">
            Team
            <select aria-label="Team" className="min-h-10 rounded border border-line bg-surface px-2 text-base text-ink" value={teamId} onChange={(e) => router.push(`/teams/${e.target.value}`)}>
              {teams.data?.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </label>
          <PageTree teamId={teamId} />
        </div>
      }
    >
      <div className="mx-auto flex max-w-2xl flex-col gap-8">
        <header>
          <h1 className="text-2xl font-semibold">{team?.name ?? 'Team'}</h1>
          <p className="text-muted">Pick a page from the list, or create one.</p>
        </header>
        <MembersPanel teamId={teamId} isOwner={team?.role === 'owner'} meId={me?.id ?? ''} onLeft={() => router.replace('/')} />
        <section aria-label="Trash" className="flex flex-col gap-2">
          <h2 className="text-lg font-semibold">Trash</h2>
          {trash.data?.length ? (
            <ul className="divide-y divide-line rounded-md border border-line bg-surface">
              {trash.data.map((p) => (
                <li key={p.id} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
                  <span className="truncate">{p.title}</span>
                  <Button onClick={() => restore.mutate(p.id)}>Restore</Button>
                </li>
              ))}
            </ul>
          ) : (
            <Empty>Trash is empty. Deleted pages stay here for 30 days.</Empty>
          )}
        </section>
        <section aria-label="New team" className="flex flex-col gap-2">
          <h2 className="text-lg font-semibold">Another team</h2>
          <CreateTeamForm onCreated={(id) => router.push(`/teams/${id}`)} />
          <Link href="/" className="text-sm underline">Back to start</Link>
        </section>
      </div>
    </AppShell>
  );
};
