'use client';

import { useQuery } from '@tanstack/react-query';
import { api, failureOf, must } from '@/shared/api';
import { Banner, Empty, Spinner } from '@/shared/ui';
import { readPublicBlocks } from '../lib/blocks';
import { BlockView } from './block-view';

/** A shared page, read-only, for anyone who has the link. */
export const PublicPage = ({ token }: { token: string }) => {
  const q = useQuery({ queryKey: ['public', token], queryFn: async () => must(await api.GET('/api/public/{token}', { params: { path: { token } } })), retry: false });
  const blocks = q.data ? readPublicBlocks(q.data.content) : [];
  return (
    <main className="mx-auto flex max-w-2xl flex-col gap-4 p-4">
      {q.isLoading ? <Spinner /> : null}
      {q.error ? <Banner tone="error">This link is not available any more. {failureOf(q.error).code === 'NOT_FOUND' ? '' : 'Try again later.'}</Banner> : null}
      {q.data ? (
        <>
          <h1 className="text-2xl font-semibold break-words">{q.data.title}</h1>
          <article aria-label="Page text" className="break-words">
            {blocks.map((n, i) => <BlockView key={i} node={n} />)}
            {blocks.length === 0 ? <Empty>This page is empty.</Empty> : null}
          </article>
        </>
      ) : null}
    </main>
  );
};
