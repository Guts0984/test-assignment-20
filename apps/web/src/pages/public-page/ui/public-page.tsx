'use client';

import { useQuery } from '@tanstack/react-query';
import { api, failureOf, must } from '@/shared/api';
import { Banner, Spinner } from '@/shared/ui';

type Block = { type?: string; text?: string; children?: Block[]; attrs?: Record<string, unknown> };

/** A shared page, read-only. The text is rendered as text nodes: nothing from the document is ever inserted as HTML. */
const Node = ({ n }: { n: unknown }) => {
  const b = (n ?? {}) as Block;
  if (typeof b.text === 'string') return <>{b.text}</>;
  const kids = (b.children ?? []).map((c, i) => <Node key={i} n={c} />);
  switch (b.type) {
    case 'heading': return <h2 className="mt-4 text-xl font-semibold">{kids}</h2>;
    case 'bulletList': return <ul className="list-disc pl-6">{kids}</ul>;
    case 'orderedList': return <ol className="list-decimal pl-6">{kids}</ol>;
    case 'listItem': return <li>{kids}</li>;
    case 'blockquote': return <blockquote className="border-l-2 border-line pl-3 text-muted">{kids}</blockquote>;
    case 'codeBlock': return <pre className="overflow-x-auto rounded bg-canvas p-2">{kids}</pre>;
    default: return <p className="my-2">{kids}</p>;
  }
};

export const PublicPage = ({ token }: { token: string }) => {
  const q = useQuery({ queryKey: ['public', token], queryFn: async () => must(await api.GET('/api/public/{token}', { params: { path: { token } } })), retry: false });
  return (
    <main className="mx-auto flex max-w-2xl flex-col gap-4 p-4">
      {q.isLoading ? <Spinner /> : null}
      {q.error ? <Banner tone="error">This link is not available any more. {failureOf(q.error).code === 'NOT_FOUND' ? '' : 'Try again later.'}</Banner> : null}
      {q.data ? (
        <>
          <h1 className="text-2xl font-semibold">{q.data.title}</h1>
          <article>{q.data.content.map((n, i) => <Node key={i} n={n} />)}</article>
        </>
      ) : null}
    </main>
  );
};
