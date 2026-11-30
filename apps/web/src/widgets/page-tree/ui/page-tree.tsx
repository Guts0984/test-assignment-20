'use client';

import Link from 'next/link';
import { useState } from 'react';
import { buildTree, useCreatePage, useMovePage, usePages, useTrashPage, type PageInfo, type TreeNode } from '@/entities/page';
import { failureOf } from '@/shared/api';
import { cn, messageFor } from '@/shared/lib';
import { Banner, Button, Spinner } from '@/shared/ui';

const descendants = (nodes: readonly TreeNode[], id: string): Set<string> => {
  const out = new Set<string>();
  const walk = (n: TreeNode, inside: boolean): void => {
    if (inside || n.page.id === id) out.add(n.page.id);
    n.children.forEach((c) => walk(c, inside || n.page.id === id));
  };
  nodes.forEach((n) => walk(n, false));
  return out;
};

const Row = ({ node, depth, active, all, onAdd, onMove, onTrash }: {
  node: TreeNode; depth: number; active: string | undefined; all: readonly PageInfo[];
  onAdd: (parentId: string) => void; onMove: (id: string, parentId: string | null) => void; onTrash: (id: string) => void;
}) => {
  const [menu, setMenu] = useState(false);
  const tree = buildTree(all);
  const blocked = descendants(tree, node.page.id);
  return (
    <li>
      <div className={cn('group flex items-center gap-1 rounded-md pr-1', node.page.id === active && 'bg-canvas font-medium')} style={{ paddingLeft: `${depth * 12 + 4}px` }}>
        <Link href={`/pages/${node.page.id}`} className="min-h-9 flex-1 truncate py-2 text-sm" aria-current={node.page.id === active ? 'page' : undefined}>
          {node.page.title}
        </Link>
        <Button variant="ghost" className="min-h-9 px-2" aria-label={`Actions for ${node.page.title}`} aria-expanded={menu} onClick={() => setMenu((m) => !m)}>⋯</Button>
      </div>
      {menu ? (
        <div className="ml-4 flex flex-col gap-1 rounded-md border border-line bg-surface p-2 text-sm" role="group" aria-label={`${node.page.title} actions`}>
          <Button variant="ghost" onClick={() => { onAdd(node.page.id); setMenu(false); }}>Add sub-page</Button>
          {node.page.role === 'owner' ? (
            <>
              <label className="flex items-center gap-2 text-xs text-muted">
                Move under
                <select
                  className="min-h-9 flex-1 rounded border border-line bg-surface px-1 text-sm text-ink"
                  value=""
                  onChange={(e) => { onMove(node.page.id, e.target.value === '_root' ? null : e.target.value); setMenu(false); }}
                >
                  <option value="" disabled>Choose…</option>
                  <option value="_root">Top level</option>
                  {all.filter((p) => !blocked.has(p.id)).map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
                </select>
              </label>
              <Button variant="danger" onClick={() => { onTrash(node.page.id); setMenu(false); }}>Move to trash</Button>
            </>
          ) : null}
        </div>
      ) : null}
      {node.children.length > 0 ? (
        <ul>{node.children.map((c) => <Row key={c.page.id} node={c} depth={depth + 1} active={active} all={all} onAdd={onAdd} onMove={onMove} onTrash={onTrash} />)}</ul>
      ) : null}
    </li>
  );
};

/** The page tree of one team. Everything it shows comes from the server, which only lists pages the person may read. */
export const PageTree = ({ teamId, activePageId }: { teamId: string; activePageId?: string | undefined }) => {
  const { data, isLoading, error } = usePages(teamId);
  const create = useCreatePage(teamId);
  const move = useMovePage();
  const trash = useTrashPage();
  const [adding, setAdding] = useState<{ parentId: string | null } | undefined>();
  const [title, setTitle] = useState('');
  const failure = create.error ?? move.error ?? trash.error ?? error;

  if (isLoading) return <Spinner label="Loading pages" />;
  return (
    <nav aria-label="Pages" className="flex flex-col gap-2">
      <div className="flex items-center justify-between">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-muted">Pages</h2>
        <Button variant="ghost" className="min-h-8 px-2" onClick={() => setAdding({ parentId: null })}>＋ New page</Button>
      </div>
      {failure ? <Banner tone="error">{messageFor(failureOf(failure).code)}</Banner> : null}
      {adding ? (
        <form
          className="flex gap-1"
          onSubmit={(e) => {
            e.preventDefault();
            const t = title.trim();
            if (!t) return;
            create.mutate({ title: t, parentId: adding.parentId }, { onSuccess: () => { setAdding(undefined); setTitle(''); } });
          }}
        >
          <input autoFocus aria-label="Page title" placeholder="Page title" value={title} onChange={(e) => setTitle(e.target.value)} className="min-h-9 min-w-0 flex-1 rounded border border-line bg-surface px-2 text-base" />
          <Button type="submit" variant="primary" busy={create.isPending}>Add</Button>
        </form>
      ) : null}
      <ul>
        {buildTree(data ?? []).map((n) => (
          <Row key={n.page.id} node={n} depth={0} active={activePageId} all={data ?? []} onAdd={(parentId) => setAdding({ parentId })} onMove={(id, parentId) => move.mutate({ id, parentId, position: 0 })} onTrash={(id) => trash.mutate(id)} />
        ))}
      </ul>
      {data?.length === 0 ? <p className="text-sm text-muted">No pages yet.</p> : null}
    </nav>
  );
};
