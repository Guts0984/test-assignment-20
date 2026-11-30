'use client';

import { useDecide, useSuggestions } from '@/entities/suggestion';
import { failureOf } from '@/shared/api';
import { messageFor } from '@/shared/lib';
import { Banner, Button, Empty } from '@/shared/ui';

export type SuggestionPreview = { readonly sid: string; readonly author: string; readonly inserted: string; readonly deleted: string };

/** Open suggestions with what each one proposes. Only people who may edit see the buttons; the server decides once even if several press at the same time. */
export const SuggestionList = ({ pageId, previews, canDecide }: { pageId: string; previews: readonly SuggestionPreview[]; canDecide: boolean }) => {
  const { data } = useSuggestions(pageId);
  const decide = useDecide(pageId);
  const error = decide.error ? failureOf(decide.error) : undefined;
  const open = data?.filter((s) => s.state === 'open') ?? [];
  return (
    <div className="flex flex-col gap-3">
      {error ? <Banner tone={error.code === 'SUGGESTION_ALREADY_DECIDED' ? 'warn' : 'error'}>{messageFor(error.code)}</Banner> : null}
      {open.length === 0 ? <Empty>No open suggestions.</Empty> : null}
      <ul className="flex flex-col gap-2" aria-label="Open suggestions">
        {open.map((s) => {
          const p = previews.find((x) => x.sid === s.id);
          return (
            <li key={s.id} data-testid="suggestion" data-sid={s.id} className="flex flex-col gap-2 rounded-md border border-line bg-surface p-3 text-sm">
              <div><strong>{s.authorName}</strong> suggests</div>
              {p?.inserted ? <div><span className="text-xs text-muted">Add </span><ins className="text-ok">{p.inserted}</ins></div> : null}
              {p?.deleted ? <div><span className="text-xs text-muted">Remove </span><del className="text-danger">{p.deleted}</del></div> : null}
              {!p ? <div className="text-muted">Loading the proposed change…</div> : null}
              {canDecide ? (
                <div className="flex gap-2">
                  <Button variant="primary" busy={decide.isPending} onClick={() => decide.mutate({ sid: s.id, decision: 'accept' })}>Accept</Button>
                  <Button busy={decide.isPending} onClick={() => decide.mutate({ sid: s.id, decision: 'reject' })}>Reject</Button>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
};
