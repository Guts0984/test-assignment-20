'use client';

import { useUrlParams } from '@/shared/lib';

import { SearchResults } from '@/features/search';
import { AppShell } from '@/widgets/app-shell';

export const SearchPage = () => {
  const q = useUrlParams().get('q')?.trim() ?? '';
  return (
    <AppShell>
      <div className="mx-auto flex max-w-2xl flex-col gap-4">
        <h1 className="text-2xl font-semibold">Search</h1>
        <SearchResults q={q} />
      </div>
    </AppShell>
  );
};
