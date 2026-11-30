'use client';

import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { failureOf } from '@/shared/api';
import { messageFor, useDebounced, useUrlParams } from '@/shared/lib';
import { Banner, Empty, Spinner } from '@/shared/ui';
import { search } from '../api/search-api';

/** The search box lives in the header; the query is part of the URL (`/search?q=...`), so reload and Back restore it. */
export const SearchBox = () => {
  const router = useRouter();
  const params = useUrlParams();
  const [text, setText] = useState(params.get('q') ?? '');
  useEffect(() => setText(params.get('q') ?? ''), [params]);
  return (
    <form
      role="search"
      className="min-w-0 flex-1"
      onSubmit={(e) => {
        e.preventDefault();
        const q = text.trim();
        if (q) router.push(`/search?q=${encodeURIComponent(q)}`);
      }}
    >
      <input
        type="search"
        aria-label="Search pages"
        placeholder="Search pages…"
        value={text}
        onChange={(e) => setText(e.target.value)}
        className="min-h-10 w-full rounded-md border border-line bg-surface px-3 text-base"
      />
    </form>
  );
};

/** Snippets come back with `<b>` highlights from the database; they are shown as text, never as HTML. */
const plain = (snippet: string): string => snippet.replace(/<\/?b>/g, '');

export const SearchResults = ({ q }: { q: string }) => {
  const debounced = useDebounced(q, 150);
  const { data, error, isLoading } = useQuery({ queryKey: ['search', debounced], queryFn: () => search(debounced), enabled: debounced.length > 0 });
  if (!q) return <Empty>Type something to search the pages you can read.</Empty>;
  if (isLoading) return <Spinner label="Searching" />;
  if (error) return <Banner tone="error">{messageFor(failureOf(error).code)}</Banner>;
  if (!data?.length) return <Empty>No pages match “{q}”.</Empty>;
  return (
    <ul className="flex flex-col divide-y divide-line rounded-md border border-line bg-surface">
      {data.map((h) => (
        <li key={h.docId}>
          <Link href={`/pages/${h.docId}`} className="flex flex-col gap-1 px-3 py-3 hover:bg-canvas">
            <span className="font-medium">{h.title}</span>
            <span className="text-sm text-muted">{plain(h.snippet)}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
};
