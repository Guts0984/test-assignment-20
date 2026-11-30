'use client';

import { useState } from 'react';
import { useAuthorship, useCreateVersion, useDiff, useVersions } from '@/entities/version';
import { RestoreButton } from '@/features/restore-version';
import { colorFor, cn } from '@/shared/lib';
import { Badge, Button, Empty, Spinner } from '@/shared/ui';

const when = (iso: string): string => new Date(iso).toLocaleString();

export type HistoryState = { from: string | undefined; to: string | undefined; tab: 'versions' | 'authors' };

/** Versions, what changed between two of them, and who wrote each part of the current text. The compared versions live in the URL. */
export const HistoryPanel = ({ pageId, canEdit, state, onChange }: { pageId: string; canEdit: boolean; state: HistoryState; onChange: (s: HistoryState) => void }) => {
  const versions = useVersions(pageId);
  const create = useCreateVersion(pageId);
  const diff = useDiff(pageId, state.from, state.to);
  const authors = useAuthorship(pageId);
  const [label, setLabel] = useState('');
  const list = versions.data?.toSorted((a, b) => b.upToSeq - a.upToSeq) ?? [];
  const pick = (id: string): void => {
    if (id === state.from || id === state.to) return onChange({ ...state, from: undefined, to: undefined }); // pressing a chosen version again clears the choice
    if (!state.from || (state.from && state.to)) onChange({ ...state, from: id, to: undefined });
    else {
      // always compare older -> newer, whichever was clicked first
      const seq = (v: string) => list.find((x) => x.id === v)?.upToSeq ?? 0;
      const [older, newer] = seq(state.from) <= seq(id) ? [state.from, id] : [id, state.from];
      onChange({ ...state, from: older, to: newer });
    }
  };
  return (
    <div className="flex flex-col gap-3">
      <div role="tablist" className="flex gap-1">
        {(['versions', 'authors'] as const).map((t) => (
          <Button key={t} role="tab" aria-selected={state.tab === t} variant={state.tab === t ? 'primary' : 'secondary'} onClick={() => onChange({ ...state, tab: t })}>{t === 'versions' ? 'Versions' : 'Who wrote what'}</Button>
        ))}
      </div>
      {state.tab === 'authors' ? (
        authors.isLoading ? <Spinner /> : (
          <div data-testid="authorship" className="rounded-md border border-line bg-surface p-3 text-sm leading-relaxed">
            {authors.data?.map((r, i) => (
              <span key={i} title={r.authorName ?? 'unknown'} style={{ borderBottom: `2px solid ${colorFor(r.authorId ?? 'x')}` }} data-author={r.authorName ?? ''}>{r.text}{' '}</span>
            ))}
            <ul className="mt-3 flex flex-wrap gap-2">
              {[...new Map((authors.data ?? []).filter((r) => r.authorId).map((r) => [r.authorId, r.authorName])).entries()].map(([id, name]) => (
                <li key={id}><Badge><span style={{ color: colorFor(id ?? 'x') }}>■</span> {name}</Badge></li>
              ))}
            </ul>
          </div>
        )
      ) : (
        <>
          {canEdit ? (
            <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); create.mutate(label.trim() || undefined, { onSuccess: () => setLabel('') }); }}>
              <input aria-label="Version name" placeholder="Name this version (optional)" value={label} onChange={(e) => setLabel(e.target.value)} maxLength={100} className="min-h-10 min-w-0 flex-1 rounded-md border border-line bg-surface px-2 text-base" />
              <Button type="submit" busy={create.isPending}>Save version</Button>
            </form>
          ) : null}
          <p className="text-xs text-muted">Choose two versions to see what changed between them.</p>
          {versions.isLoading ? <Spinner /> : null}
          {list.length === 0 && !versions.isLoading ? <Empty>No versions yet. They are saved automatically while you write.</Empty> : null}
          <ul className="flex flex-col gap-2" aria-label="Versions">
            {list.map((v) => (
              <li key={v.id} data-testid="version" className={cn('flex flex-col gap-2 rounded-md border bg-surface p-3 text-sm', v.id === state.from || v.id === state.to ? 'border-brand' : 'border-line')}>
                <div className="flex items-center justify-between gap-2">
                  <span><strong>{v.label ?? (v.kind === 'auto' ? 'Automatic version' : v.kind === 'restore' ? 'Restore point' : 'Version')}</strong> <span className="text-muted">{when(v.createdAt)}</span></span>
                  <Button variant={v.id === state.from ? 'primary' : v.id === state.to ? 'primary' : 'secondary'} className="min-h-9" aria-pressed={v.id === state.from || v.id === state.to} onClick={() => pick(v.id)}>
                    {v.id === state.from ? 'From' : v.id === state.to ? 'To' : 'Compare'}
                  </Button>
                </div>
                {canEdit ? <RestoreButton pageId={pageId} versionId={v.id} /> : null}
              </li>
            ))}
          </ul>
          {state.from && state.to ? (
            <section aria-label="Changes between versions" className="flex flex-col gap-2">
              <h3 className="font-semibold">Changes</h3>
              {diff.isLoading ? <Spinner /> : null}
              {diff.data?.length === 0 ? <Empty>No differences.</Empty> : null}
              <ul className="flex flex-col gap-2">
                {diff.data?.map((c) => (
                  <li key={c.seq} className="rounded-md border border-line bg-surface p-3 text-sm" data-testid="change">
                    <strong>{c.authorName}</strong> <span className="text-xs text-muted">{when(c.at)}</span>
                    {c.inserted ? <div><ins className="text-ok">{c.inserted}</ins></div> : null}
                    {c.deleted ? <div><del className="text-danger">{c.deleted}</del></div> : null}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </>
      )}
    </div>
  );
};
