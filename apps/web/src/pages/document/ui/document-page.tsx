'use client';

import { useQueryClient } from '@tanstack/react-query';
import type { Editor } from '@tiptap/react';
import Link from 'next/link';
import { Suspense, useCallback, useEffect, useState } from 'react';
import { threadKeys, useThreads, type Thread } from '@/entities/comment-thread';
import { useDocSession } from '@/entities/document';
import { usePage, useUpdatePage, type PageInfo } from '@/entities/page';
import { useMembers, type Member } from '@/entities/team';
import { useCurrentUser } from '@/entities/user';
import { SuggestionList } from '@/features/accept-reject';
import { RejectedNotice, SaveIndicator } from '@/features/edit';
import { ExportMenu } from '@/features/export';
import { ShareDialog } from '@/features/share';
import { collectSuggestions } from '@/features/suggest';
import { failureOf } from '@/shared/api';
import { cn, messageFor, ROLE_NAME } from '@/shared/lib';
import { keepForOffline } from '@/shared/offline';
import { installTestHooks } from '@/shared/testing';
import { Badge, Banner, Button, Spinner } from '@/shared/ui';
import { AppShell } from '@/widgets/app-shell';
import { CommentsSidebar } from '@/widgets/comments-sidebar';
import { DocumentEditor } from '@/widgets/editor';
import { HistoryPanel } from '@/widgets/history-panel';
import { PageTree } from '@/widgets/page-tree';
import { PresenceBar } from '@/widgets/presence-bar';
import { useDocUrlState } from '../model/url-state';

const NO_THREADS: readonly Thread[] = [];
const NOBODY: readonly Member[] = [];
const PANEL_NAME = { comments: 'Comments', suggestions: 'Suggestions', history: 'Version history' } as const;

const TitleEditor = ({ page }: { page: PageInfo }) => {
  const update = useUpdatePage(page.id);
  const [title, setTitle] = useState(page.title);
  useEffect(() => setTitle(page.title), [page.title]);
  const canEdit = page.role === 'owner' || page.role === 'editor';
  return (
    <input
      aria-label="Page title"
      value={title}
      readOnly={!canEdit}
      maxLength={200}
      onChange={(e) => setTitle(e.target.value)}
      onBlur={() => title.trim() && title !== page.title && update.mutate({ title: title.trim() })}
      className="min-w-0 flex-1 rounded-md bg-transparent px-1 text-2xl font-semibold"
    />
  );
};

const Workspace = ({ page }: { page: PageInfo }) => {
  const user = useCurrentUser();
  const qc = useQueryClient();
  const url = useDocUrlState();
  const threads = useThreads(page.id);
  const people = useMembers(page.teamId).data ?? NOBODY;
  const [editor, setEditor] = useState<Editor | null>(null);
  const [suggesting, setSuggesting] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [previews, setPreviews] = useState<ReturnType<typeof collectSuggestions>>([]);
  const onThreads = useCallback(() => void qc.invalidateQueries({ queryKey: threadKeys.list(page.id) }), [qc, page.id]);
  const { session, view, leftRejected } = useDocSession({ docId: page.id, userId: user?.id ?? '', onThreads });

  useEffect(() => {
    if (!session) return undefined;
    return installTestHooks({
      docJSON: () => session.engine.getDoc().getXmlFragment('default').toJSON(),
      outboxSize: () => session.engine.outbox().length,
      syncState: () => session.engine.saveState(),
      leaseEpochSeen: () => session.view().epochSeen,
    });
  }, [session]);

  useEffect(() => {
    if (!editor) return undefined;
    const read = () => setPreviews((prev) => {
      const next = collectSuggestions(editor.state.doc);
      return JSON.stringify(prev) === JSON.stringify(next) ? prev : next;
    });
    read();
    editor.on('transaction', read);
    return () => void editor.off('transaction', read);
  }, [editor]);

  const role = view.role ?? page.role;
  const canEdit = role === 'owner' || role === 'editor';
  const openThread = useCallback((id: string) => url.set({ panel: 'comments', thread: id }), [url]);
  const panel = url.panel;
  const togglePanel = (p: NonNullable<typeof panel>) => url.set({ panel: panel === p ? undefined : p });

  if (view.status === 'revoked') return <Banner tone="error">Your access to this page was removed. <Link className="underline" href="/">Back to start</Link></Banner>;
  if (view.status === 'denied') return <Banner tone="error">This page cannot be opened. <Link className="underline" href="/">Back to start</Link></Banner>;

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <TitleEditor page={page} />
        <Badge>{ROLE_NAME[role]}</Badge>
        <PresenceBar peers={view.peers} />
        <SaveIndicator view={view} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button onClick={() => togglePanel('comments')} aria-pressed={panel === 'comments'}>Comments</Button>
        <Button onClick={() => togglePanel('suggestions')} aria-pressed={panel === 'suggestions'}>Suggestions{previews.length ? ` (${previews.length})` : ''}</Button>
        <Button onClick={() => togglePanel('history')} aria-pressed={panel === 'history'}>History</Button>
        <Button onClick={() => setShareOpen(true)}>Share</Button>
        <ExportMenu pageId={page.id} />
      </div>
      {session ? <RejectedNotice session={session} view={view} left={leftRejected} /> : null}
      <div className={cn('grid gap-4', panel ? 'lg:grid-cols-[minmax(0,1fr)_22rem]' : '')}>
        <div className="min-w-0 rounded-lg border border-line bg-surface p-3 sm:p-5">
          {session && view.loaded && (view.status === 'ready' || view.canEditOffline) ? (
            <DocumentEditor
              key={view.generation}
              page={page}
              userId={user?.id ?? ''}
              session={session}
              view={view}
              threads={threads.data ?? NO_THREADS}
              activeThread={url.thread}
              suggesting={suggesting}
              onSuggesting={setSuggesting}
              onOpenThread={openThread}
              onEditor={setEditor}
            />
          ) : (
            <Spinner label="Opening the document" />
          )}
        </div>
        {panel ? (
          <aside aria-label={PANEL_NAME[panel]} className="min-w-0">
            {panel === 'comments' ? <CommentsSidebar pageId={page.id} people={people} canComment={role !== 'viewer'} activeThread={url.thread} onSelect={(id) => url.set({ thread: id })} /> : null}
            {panel === 'suggestions' ? <SuggestionList pageId={page.id} previews={previews} canDecide={canEdit} /> : null}
            {panel === 'history' ? (
              <HistoryPanel pageId={page.id} canEdit={canEdit} state={{ from: url.from, to: url.to, tab: url.tab }} onChange={(s) => url.set({ from: s.from, to: s.to, tab: s.tab === 'authors' ? 'authors' : undefined })} />
            ) : null}
          </aside>
        ) : null}
      </div>
      <ShareDialog page={page} open={shareOpen} onClose={() => setShareOpen(false)} />
    </div>
  );
};

export const DocumentPage = ({ pageId }: { pageId: string }) => {
  const user = useCurrentUser();
  const page = usePage(user?.id, pageId);
  useEffect(() => {
    if (page.data) void keepForOffline(`/pages/${pageId}`);
  }, [page.data, pageId]);
  return (
    <AppShell sidebar={page.data ? <PageTree teamId={page.data.teamId} activePageId={pageId} /> : undefined}>
      {page.isLoading ? <Spinner label="Opening the page" /> : null}
      {page.error ? <Banner tone="error">{messageFor(failureOf(page.error).code)} <Link className="underline" href="/">Back to start</Link></Banner> : null}
      {page.data ? <Suspense><Workspace key={pageId} page={page.data} /></Suspense> : null}
    </AppShell>
  );
};
