'use client';

import { useEffect, useRef, useState } from 'react';
import { useReply, useThreads, useThreadState, type Thread } from '@/entities/comment-thread';
import { failureOf } from '@/shared/api';
import { cn, messageFor } from '@/shared/lib';
import { Badge, Banner, Button, Empty, Spinner } from '@/shared/ui';

const ThreadCard = ({ thread, pageId, active, canComment, onSelect }: { thread: Thread; pageId: string; active: boolean; canComment: boolean; onSelect: (id: string) => void }) => {
  const [text, setText] = useState('');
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
            <p className="whitespace-pre-wrap break-words">{c.body}</p>
          </li>
        ))}
      </ul>
      {failure ? <Banner tone="error">{messageFor(failureOf(failure).code)}</Banner> : null}
      {canComment ? (
        <form
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (text.trim()) reply.mutate({ threadId: thread.id, body: text.trim() }, { onSuccess: () => setText('') });
          }}
        >
          <textarea aria-label="Reply" placeholder="Reply…" rows={2} value={text} onChange={(e) => setText(e.target.value)} maxLength={5000} className="rounded-md border border-line bg-surface p-2 text-base" />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant="primary" busy={reply.isPending} disabled={!text.trim()}>Reply</Button>
            {thread.state === 'open' ? <Button onClick={() => state.mutate({ threadId: thread.id, action: 'resolve' })}>Resolve</Button> : null}
            {thread.state === 'resolved' ? <Button onClick={() => state.mutate({ threadId: thread.id, action: 'reopen' })}>Reopen</Button> : null}
          </div>
        </form>
      ) : null}
    </li>
  );
};

export const CommentsSidebar = ({ pageId, canComment, activeThread, onSelect }: { pageId: string; canComment: boolean; activeThread: string | undefined; onSelect: (id: string) => void }) => {
  const { data, isLoading } = useThreads(pageId);
  if (isLoading) return <Spinner />;
  if (!data?.length) return <Empty>No comments yet. Select text and press Comment.</Empty>;
  return (
    <ul className="flex flex-col gap-3" aria-label="Comment threads">
      {data.map((t) => <ThreadCard key={t.id} thread={t} pageId={pageId} active={t.id === activeThread} canComment={canComment} onSelect={onSelect} />)}
    </ul>
  );
};
