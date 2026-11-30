'use client';

import { useState } from 'react';
import type { OutboxEntry } from '@docs/shared/sync-client/types';
import type { DocSession, DocView } from '@/entities/document';
import { insertedText, messageFor } from '@/shared/lib';
import { Banner, Button } from '@/shared/ui';

const copy = async (text: string): Promise<boolean> => navigator.clipboard.writeText(text).then(() => true, () => false);

const Refused = ({ entry, onDismiss }: { entry: OutboxEntry; onDismiss: () => void }) => {
  const text = insertedText(entry.update);
  const [copied, setCopied] = useState(false);
  return (
    <li className="flex flex-wrap items-center gap-2" data-testid="rejected-item">
      <span className="min-w-0 flex-1 break-words">
        {messageFor(entry.code ?? 'FORBIDDEN', entry.message)} {text ? <q data-testid="rejected-text" className="whitespace-pre-wrap">{text}</q> : <span>(no text was added by this change)</span>}
      </span>
      {text && 'clipboard' in navigator ? <Button className="min-h-9" onClick={() => void copy(text).then(setCopied)}>{copied ? 'Copied' : 'Copy text'}</Button> : null}
      <Button className="min-h-9" onClick={onDismiss}>Dismiss</Button>
    </li>
  );
};

/** Updates the server refused are shown to their author: the reason and the text, which is already gone from the document. */
export const RejectedNotice = ({ session, view, left }: { session: DocSession; view: DocView; left: readonly OutboxEntry[] }) => {
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const hide = (ids: readonly string[]): void => {
    const next = new Set([...hidden, ...ids]);
    setHidden(next);
    if (session.engine.rejected().every((e) => next.has(e.clientUpdateId))) session.engine.dismissRejected(); // forgotten on this device too
  };
  const all = view.rejectedCount + left.length > 0 ? [...session.engine.rejected(), ...left] : [];
  const items = all.filter((e) => !hidden.has(e.clientUpdateId));
  if (items.length === 0) return null;
  return (
    <Banner tone="warn">
      <div data-testid="rejected-notice" className="flex flex-col gap-2">
        <strong>{items.length === 1 ? 'One of your changes was not accepted' : `${items.length} of your changes were not accepted`}</strong>
        <ul className="flex max-h-60 flex-col gap-2 overflow-y-auto">
          {items.map((e) => <Refused key={e.clientUpdateId} entry={e} onDismiss={() => hide([e.clientUpdateId])} />)}
        </ul>
        {items.length > 1 ? <Button className="self-start" onClick={() => hide(all.map((e) => e.clientUpdateId))}>Dismiss all</Button> : null}
      </div>
    </Banner>
  );
};
