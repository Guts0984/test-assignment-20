'use client';

import type { DocView } from '@/entities/document';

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
