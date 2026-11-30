'use client';

import { useEffect, useRef, useState } from 'react';
import { useReply, useThreads, useThreadState, type Thread } from '@/entities/comment-thread';
import { CommentBody, EMPTY_DRAFT, MentionTextarea } from '@/features/comment';
import { failureOf } from '@/shared/api';
import { cn, messageFor, toMentionTokens, type Person } from '@/shared/lib';
import { Badge, Banner, Button, Empty, Spinner } from '@/shared/ui';

const ThreadCard = ({ thread, pageId, people, active, canComment, onSelect }: { thread: Thread; pageId: string; people: readonly Person[]; active: boolean; canComment: boolean; onSelect: (id: string) => void }) => {
  const [draft, setDraft] = useState(EMPTY_DRAFT);
  const body = toMentionTokens(draft.text, draft.picked).trim();
  const reply = useReply(pageId);
  const state = useThreadState(pageId);
  const ref = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (active) ref.current?.scrollIntoView({ block: 'nearest' });
  }, [active]);
  const failure = reply.error ?? state.error;
  return (
    <li ref={ref} data-testid="thread" data-thread-id={thread.id} className={cn('flex flex-col gap-2 rounded-md border bg-surface p-3', active ? 'border-brand' : 'border-line')}>
      <button type="button" className="text-left text-sm text-muted" onClick={() => onSelect(thread.id)} aria-expanded={active}>
        <q>{thread.quote || 'Comment'}</q>{' '}
        {thread.state === 'detached' ? <Badge tone="warn">text deleted</Badge> : null}
        {thread.state === 'resolved' ? <Badge tone="ok">resolved</Badge> : null}
      </button>
      <ul className="flex flex-col gap-2">
        {thread.comments.map((c) => (
          <li key={c.id} className="text-sm">
            <strong>{c.authorName}</strong> <span className="text-xs text-muted">{new Date(c.createdAt).toLocaleString()}</span>
            <CommentBody body={c.body} people={people} />
          </li>
        ))}
      </ul>
      {failure ? <Banner tone="error">{messageFor(failureOf(failure).code)}</Banner> : null}
      {canComment ? (
        <form
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (body) reply.mutate({ threadId: thread.id, body }, { onSuccess: () => setDraft(EMPTY_DRAFT) });
          }}
        >
          <MentionTextarea label="Reply" placeholder="Reply…" rows={2} people={people} value={draft} onChange={setDraft} />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant="primary" busy={reply.isPending} disabled={!body}>Reply</Button>
            {thread.state === 'open' ? <Button onClick={() => state.mutate({ threadId: thread.id, action: 'resolve' })}>Resolve</Button> : null}
            {thread.state === 'resolved' ? <Button onClick={() => state.mutate({ threadId: thread.id, action: 'reopen' })}>Reopen</Button> : null}
          </div>
        </form>
      ) : null}
    </li>
  );
};

export const CommentsSidebar = ({ pageId, people, canComment, activeThread, onSelect }: { pageId: string; people: readonly Person[]; canComment: boolean; activeThread: string | undefined; onSelect: (id: string) => void }) => {
  const { data, isLoading } = useThreads(pageId);
  if (isLoading) return <Spinner />;
  if (!data?.length) return <Empty>No comments yet. Select text and press Comment.</Empty>;
  return (
    <ul className="flex flex-col gap-3" aria-label="Comment threads">
      {data.map((t) => <ThreadCard key={t.id} thread={t} pageId={pageId} people={people} active={t.id === activeThread} canComment={canComment} onSelect={onSelect} />)}
    </ul>
  );
};
