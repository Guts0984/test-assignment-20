'use client';

import type { Editor } from '@tiptap/react';
import { useState } from 'react';
import { useCreateThread } from '@/entities/comment-thread';
import { failureOf } from '@/shared/api';
import { messageFor, toMentionTokens, type Person } from '@/shared/lib';
import { Banner, Button, Dialog } from '@/shared/ui';
import { selectionAnchor, type SelectionAnchor } from '../model/thread-marks';
import { EMPTY_DRAFT, MentionTextarea } from './mention-textarea';

/** Comment on the selected text. The anchor is two relative positions, so it follows the text as others edit around it. */
export const AddComment = ({ editor, pageId, people, onCreated }: { editor: Editor; pageId: string; people: readonly Person[]; onCreated: (threadId: string) => void }) => {
  const [anchor, setAnchor] = useState<SelectionAnchor>();
  const [hint, setHint] = useState<string>();
  const [draft, setDraft] = useState(EMPTY_DRAFT);
  const create = useCreateThread(pageId);
  const submit = () => {
    const body = toMentionTokens(draft.text, draft.picked).trim();
    if (!anchor || !body) return;
    create.mutate({ anchor: { start: anchor.start, end: anchor.end }, quote: anchor.quote, body }, { onSuccess: (t) => { setAnchor(undefined); setDraft(EMPTY_DRAFT); onCreated(t.id); } });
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
        <MentionTextarea autoFocus label="Comment" placeholder="Write a comment. Type @ to mention someone." rows={4} people={people} value={draft} onChange={setDraft} />
        <Button variant="primary" busy={create.isPending} disabled={!draft.text.trim()} onClick={submit}>Post comment</Button>
      </Dialog>
    </>
  );
};
