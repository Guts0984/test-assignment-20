'use client';

import { useState } from 'react';
import { api, failureOf, must } from '@/shared/api';
import { messageFor } from '@/shared/lib';
import { Banner, Button } from '@/shared/ui';

type State = { kind: 'idle' } | { kind: 'working'; format: 'md' | 'pdf' } | { kind: 'error'; message: string };

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Starts a background export and downloads the file through its short-lived signed link when it is ready. */
export const ExportMenu = ({ pageId }: { pageId: string }) => {
  const [state, setState] = useState<State>({ kind: 'idle' });
  const run = async (format: 'md' | 'pdf'): Promise<void> => {
    setState({ kind: 'working', format });
    try {
      const started = must(await api.POST('/api/pages/{id}/exports', { params: { path: { id: pageId } }, body: { format } }));
      for (let i = 0; i < 90; i++) {
        const cur = must(await api.GET('/api/pages/{id}/exports/{exportId}', { params: { path: { id: pageId, exportId: started.id } } }));
        if (cur.state === 'failed') throw new Error('The export failed. Try again.');
        if (cur.state === 'ready' && cur.link) {
          window.location.assign(cur.link.url);
          return setState({ kind: 'idle' });
        }
        await wait(700);
      }
      throw new Error('The export is taking too long. Try again later.');
    } catch (e) {
      setState({ kind: 'error', message: e instanceof Error && !('apiError' in e) ? e.message : messageFor(failureOf(e).code) });
    }
  };
  const busy = state.kind === 'working';
  return (
    <span className="flex flex-wrap items-center gap-2">
      <Button busy={busy && state.format === 'md'} disabled={busy} onClick={() => void run('md')}>Export Markdown</Button>
      <Button busy={busy && state.format === 'pdf'} disabled={busy} onClick={() => void run('pdf')}>Export PDF</Button>
      {state.kind === 'error' ? <Banner tone="error">{state.message}</Banner> : null}
    </span>
  );
};
