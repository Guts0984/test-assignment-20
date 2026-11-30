'use client';

import type { DocSession, DocView } from '@/entities/document';
import { messageFor } from '@/shared/lib';
import { Banner } from '@/shared/ui';

/**
 * "Saved" appears only when the server has acknowledged everything: it is derived from the outbox
 * (updates still waiting) and the connection, never from the editor having been typed into.
 */
export const SaveIndicator = ({ view }: { view: DocView }) => {
  const text =
    view.saveState === 'saved' ? 'Saved'
      : view.saveState === 'offline' ? `Offline${view.outboxSize ? ` · ${view.outboxSize} change${view.outboxSize === 1 ? '' : 's'} waiting` : ''}`
        : `Not saved yet${view.outboxSize ? ` · ${view.outboxSize} waiting` : ''}`;
  return (
    <span role="status" aria-live="polite" data-testid="save-indicator" data-state={view.saveState} data-outbox={view.outboxSize} className="text-sm text-muted">
      {view.saveState === 'saved' ? '✓ ' : '● '}{text}
    </span>
  );
};

/** Updates the server refused are shown to their author, with the reason; their effect is already rolled back. */
export const RejectedNotice = ({ session, view }: { session: DocSession; view: DocView }) => {
  if (view.rejectedCount === 0) return null;
  const items = session.engine.rejected();
  return (
    <Banner tone="warn">
      <span data-testid="rejected-notice">
        {items.length === 1 ? 'One of your changes was not accepted' : `${items.length} of your changes were not accepted`}:{' '}
        {[...new Set(items.map((i) => messageFor(i.code ?? 'FORBIDDEN', i.message)))].join(' ')}
      </span>
    </Banner>
  );
};
