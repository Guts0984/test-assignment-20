'use client';

import type { Editor } from '@tiptap/react';
import { useState } from 'react';
import { useCreateThread } from '@/entities/comment-thread';
import { failureOf } from '@/shared/api';
import { messageFor } from '@/shared/lib';
import { Banner, Button, Dialog } from '@/shared/ui';
import { selectionAnchor, type SelectionAnchor } from '../model/thread-marks';

/** Comment on the selected text. The anchor is two relative positions, so it follows the text as others edit around it. */
export const AddComment = ({ editor, pageId, onCreated }: { editor: Editor; pageId: string; onCreated: (threadId: string) => void }) => {
  const [anchor, setAnchor] = useState<SelectionAnchor>();
  const [hint, setHint] = useState<string>();
  const [body, setBody] = useState('');
  const create = useCreateThread(pageId);
  const submit = () => {
    if (!anchor || !body.trim()) return;
    create.mutate({ anchor: { start: anchor.start, end: anchor.end }, quote: anchor.quote, body: body.trim() }, { onSuccess: (t) => { setAnchor(undefined); setBody(''); onCreated(t.id); } });
  };
  return (
    <>
      <Button
        title="Comment on the selected text"
        onClick={() => {
          const a = selectionAnchor(editor.state);
          if (a === 'empty') return setHint('Select some text first.');
          if (a === 'multi-block') return setHint('Select text inside one paragraph.');
          setHint(undefined);
          setAnchor(a);
        }}
      >
        💬 Comment
      </Button>
      {hint ? <span role="status" className="text-xs text-muted">{hint}</span> : null}
      <Dialog open={!!anchor} title="New comment" onClose={() => setAnchor(undefined)}>
        <blockquote className="border-l-2 border-line pl-2 text-sm text-muted">{anchor?.quote}</blockquote>
        {create.error ? <Banner tone="error">{messageFor(failureOf(create.error).code)}</Banner> : null}
        <label className="flex flex-col gap-1 text-sm font-medium">
          Comment
          <textarea autoFocus value={body} onChange={(e) => setBody(e.target.value)} rows={4} maxLength={5000} className="rounded-md border border-line bg-surface p-2 text-base" />
        </label>
        <Button variant="primary" busy={create.isPending} disabled={!body.trim()} onClick={submit}>Post comment</Button>
      </Dialog>
    </>
  );
};
