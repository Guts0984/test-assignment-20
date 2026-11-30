'use client';

import type { Editor } from '@tiptap/react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useShares } from '@/entities/page';
import { api, failureOf, must } from '@/shared/api';
import { messageFor } from '@/shared/lib';
import { Banner, Button, Dialog } from '@/shared/ui';

export const protectionsKey = (pageId: string) => ['protections', pageId] as const;

/** The blocks touched by the selection, by their ids. */
const selectedBlockIds = (editor: Editor): string[] => {
  const { from, to } = editor.state.selection;
  const ids: string[] = [];
  editor.state.doc.forEach((node, offset) => {
    const end = offset + node.nodeSize;
    if (end > from && offset <= to && typeof node.attrs.bid === 'string') ids.push(node.attrs.bid);
  });
  return ids;
};

/** Owner-only: protect the selected blocks so that only chosen people can edit them. */
export const ProtectSection = ({ editor, pageId }: { editor: Editor; pageId: string }) => {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [allowed, setAllowed] = useState<string[]>([]);
  const [error, setError] = useState<string>();
  const shares = useShares(pageId, true);
  const list = useQuery({ queryKey: protectionsKey(pageId), queryFn: async () => must(await api.GET('/api/pages/{id}/protections', { params: { path: { id: pageId } } })) });
  const editors = shares.data?.filter((s) => s.role === 'editor') ?? [];
  const run = async (fn: () => Promise<unknown>): Promise<void> => {
    setError(undefined);
    try {
      await fn();
      await qc.invalidateQueries({ queryKey: protectionsKey(pageId) });
    } catch (e) {
      setError(messageFor(failureOf(e).code));
    }
  };
  return (
    <>
      <Button onClick={() => setOpen(true)} title="Allow only chosen people to edit the selected blocks">🔒 Protect</Button>
      <Dialog open={open} title="Protected sections" onClose={() => setOpen(false)}>
        {error ? <Banner tone="error">{error}</Banner> : null}
        <p className="text-sm text-muted">Protect the blocks in your selection. Only the people you tick (and you) can change them.</p>
        <fieldset className="flex flex-col gap-1">
          <legend className="text-sm font-medium">People who may edit</legend>
          {editors.length === 0 ? <span className="text-sm text-muted">Share the page with an editor first.</span> : null}
          {editors.map((s) => (
            <label key={s.userId} className="flex items-center gap-2 text-sm">
              <input type="checkbox" className="size-5" checked={allowed.includes(s.userId)} onChange={(e) => setAllowed((a) => (e.target.checked ? [...a, s.userId] : a.filter((x) => x !== s.userId)))} />
              {s.name}
            </label>
          ))}
        </fieldset>
        <Button
          variant="primary"
          onClick={() => {
            const blockIds = selectedBlockIds(editor);
            if (blockIds.length === 0) return setError('Select the blocks to protect first.');
            void run(async () => must(await api.POST('/api/pages/{id}/protections', { params: { path: { id: pageId } }, body: { blockIds, allowedUserIds: allowed } })));
          }}
        >
          Protect selected blocks
        </Button>
        <ul className="flex flex-col gap-2" aria-label="Existing protected sections">
          {list.data?.map((p, i) => (
            <li key={p.id} className="flex items-center justify-between gap-2 rounded-md border border-line px-3 py-2 text-sm">
              <span>Section {i + 1} · {p.editors.length} allowed</span>
              <Button variant="danger" onClick={() => void run(async () => must(await api.DELETE('/api/pages/{id}/protections/{sectionId}', { params: { path: { id: pageId, sectionId: p.id } } })))}>Unprotect</Button>
            </li>
          ))}
        </ul>
      </Dialog>
    </>
  );
};
