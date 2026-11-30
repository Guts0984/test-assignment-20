'use client';

import { EditorContent, useEditor, type Editor as TiptapEditor } from '@tiptap/react';
import { useEffect, useMemo, useRef } from 'react';
import type { Peer } from '@docs/shared/protocol/events';
import type { Thread } from '@/entities/comment-thread';
import type { DocSession, DocView } from '@/entities/document';
import type { PageInfo } from '@/entities/page';
import { createThreadMarks, threadMarksKey } from '@/features/comment';
import { buildExtensions, createCursors, mirrorDoc } from '@/features/edit';
import { createSuggestMode, type SuggestState } from '@/features/suggest';
import { Toolbar } from './toolbar';

type Props = {
  page: PageInfo;
  userId: string;
  session: DocSession;
  view: DocView;
  threads: readonly Thread[];
  activeThread: string | undefined;
  suggesting: boolean;
  onSuggesting: (on: boolean) => void;
  onOpenThread: (id: string) => void;
  onEditor: (e: TiptapEditor | null) => void;
};

const EDIT_ROLES = new Set(['editor', 'owner']);

/** The editing surface. It is bound to the sync engine's local document and rebinds when a rejection forced a rebuild. */
export const DocumentEditor = ({ page, userId, session, view, threads, activeThread, suggesting, onSuggesting, onOpenThread, onEditor }: Props) => {
  const role = view.role ?? (view.canEditOffline ? 'editor' : undefined);
  const canEdit = role !== undefined && EDIT_ROLES.has(role);
  const canComment = role !== undefined && role !== 'viewer';
  const locked = canEdit && view.directEditBanned && role !== 'owner';
  const mode = useRef<SuggestState>({ on: false, userId });
  mode.current = { on: canEdit && (suggesting || locked), userId };
  const refs = useRef({ peers: [] as readonly Peer[], threads, active: activeThread });
  refs.current = { peers: view.peers, threads, active: activeThread };
  const live = session.engine.getDoc();
  // people who cannot edit read a copy, so nothing the editor writes while starting is ever sent for them
  const source = useMemo(() => (canEdit ? { doc: live, stop: () => undefined } : mirrorDoc(live)), [canEdit, live]);
  useEffect(() => source.stop, [source]);
  const doc = source.doc;

  const extensions = useMemo(
    () => [
      ...buildExtensions({ doc, pageId: page.id }),
      createCursors({ getPeers: () => refs.current.peers, mySocketId: session.socketId, send: session.sendCursor }),
      createThreadMarks({ getThreads: () => refs.current.threads, getActive: () => refs.current.active, onOpen: onOpenThread }),
      createSuggestMode(mode),
    ],
    // one editor per local document; live values are read through refs
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [doc, page.id, session],
  );
  const editor = useEditor({ extensions, editable: canEdit, immediatelyRender: false, editorProps: { attributes: { 'aria-label': 'Document text', 'data-testid': 'editor' } } }, [extensions]);

  useEffect(() => {
    onEditor(editor);
    return () => onEditor(null);
  }, [editor, onEditor]);
  useEffect(() => void editor?.setEditable(canEdit), [editor, canEdit]);
  // cursors and thread highlights are drawn from refs: a no-op transaction makes the editor redraw them
  useEffect(() => {
    if (editor && !editor.isDestroyed) editor.view.dispatch(editor.state.tr.setMeta(threadMarksKey, true).setMeta('addToHistory', false));
  }, [editor, view.peers, threads, activeThread]);

  if (!editor) return null;
  return (
    <div className="doc-editor flex flex-col gap-3">
      <Toolbar
        editor={editor}
        pageId={page.id}
        teamId={page.teamId}
        canEdit={canEdit}
        canComment={canComment}
        isOwner={page.role === 'owner'}
        suggesting={suggesting || locked}
        suggestLocked={locked}
        onSuggesting={onSuggesting}
        onThread={onOpenThread}
      />
      {locked ? <p role="status" className="text-sm text-muted">Direct editing is off on this page: your changes are suggestions.</p> : null}
      <EditorContent editor={editor} />
    </div>
  );
};
