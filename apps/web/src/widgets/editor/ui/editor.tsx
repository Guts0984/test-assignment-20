'use client';

import { EditorContent, useEditor, type Editor as TiptapEditor } from '@tiptap/react';
import { TextSelection } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';
import { useEffect, useMemo, useRef } from 'react';
import type { Peer } from '@docs/shared/protocol/events';
import type { Thread } from '@/entities/comment-thread';
import type { DocSession, DocView } from '@/entities/document';
import type { PageInfo } from '@/entities/page';
import { useMembers, type Member } from '@/entities/team';
import { createThreadMarks, threadMarksKey } from '@/features/comment';
import { buildExtensions, createCursors, mirrorDoc } from '@/features/edit';
import { createMentionPicker, MentionPopup } from '@/features/mention';
import { createReadOnlySections, useProtections } from '@/features/protect-section';
import { createSuggestMode, type SuggestState } from '@/features/suggest';
import { newId, type Person } from '@/shared/lib';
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
const NOBODY: readonly Member[] = [];

/** The editing surface. It is bound to the sync engine's local document and rebinds when a rejection forced a rebuild. */
export const DocumentEditor = ({ page, userId, session, view, threads, activeThread, suggesting, onSuggesting, onOpenThread, onEditor }: Props) => {
  const role = view.role ?? page.role; // before the first answer (offline) the last known role of this page
  const canEdit = EDIT_ROLES.has(role);
  const canType = canEdit && view.canEditOffline; // without an author id from the server nothing typed could ever be sent
  const canComment = role !== 'viewer';
  const locked = canEdit && (page.directEditBanned || view.directEditBanned) && role !== 'owner';
  const mode = useRef<SuggestState>({ on: false, userId });
  mode.current = { on: canEdit && (suggesting || locked), userId };
  const protections = useProtections(page.id);
  const people = useMembers(page.teamId).data ?? NOBODY;
  const refs = useRef({ peers: [] as readonly Peer[], threads, active: activeThread, protections, people });
  refs.current = { peers: view.peers, threads, active: activeThread, protections, people };
  const live = session.engine.getDoc();
  // people who cannot edit read a copy, so nothing the editor writes while starting is ever sent for them
  const source = useMemo(() => (canEdit ? { doc: live, stop: () => undefined } : mirrorDoc(live)), [canEdit, live]);
  useEffect(() => source.stop, [source]);
  const doc = source.doc;

  const { extensions, picker, mention } = useMemo(
    () => {
      const suggest = createSuggestMode(mode);
      const mentionAt = (pmView: EditorView, range: { from: number; to: number }, p: Person): void => {
        if (mode.current.on) return void suggest.insertText(pmView, range.from, range.to, `@${p.name} `); // a proposal is text; it mentions nobody yet
        const { mention: node } = pmView.state.schema.nodes;
        if (!node) return;
        const atom = node.create({ mid: newId(), userId: p.userId, label: p.name });
        const tr = pmView.state.tr.replaceWith(range.from, range.to, [atom, pmView.state.schema.text(' ')]);
        pmView.dispatch(tr.setSelection(TextSelection.create(tr.doc, range.from + atom.nodeSize + 1)).scrollIntoView());
        pmView.focus();
      };
      const mentions = createMentionPicker({ people: () => refs.current.people, onPick: mentionAt });
      const list = [
        ...buildExtensions({ doc, pageId: page.id }),
        createCursors({ getPeers: () => refs.current.peers, mySocketId: session.socketId, send: session.sendCursor }),
        createThreadMarks({ getThreads: () => refs.current.threads, getActive: () => refs.current.active, onOpen: onOpenThread }),
        suggest.extension,
        mentions.extension,
        createReadOnlySections({ userId, isOwner: page.role === 'owner', editorsOf: () => refs.current.protections }),
      ];
      return { extensions: list, picker: mentions, mention: mentionAt };
    },
    // one editor per local document; live values are read through refs
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [doc, page.id, session, userId],
  );
  const editor = useEditor({ extensions, editable: canType, immediatelyRender: false, editorProps: { attributes: { 'aria-label': 'Document text', 'data-testid': 'editor' } } }, [extensions]);

  useEffect(() => {
    onEditor(editor);
    return () => onEditor(null);
  }, [editor, onEditor]);
  useEffect(() => void editor?.setEditable(canType), [editor, canType]);
  // cursors and thread highlights are drawn from refs: a no-op transaction makes the editor redraw them
  useEffect(() => {
    if (editor && !editor.isDestroyed) editor.view.dispatch(editor.state.tr.setMeta(threadMarksKey, true).setMeta('addToHistory', false));
  }, [editor, view.peers, threads, activeThread, protections]);

  if (!editor) return null;
  return (
    <div className="doc-editor flex flex-col gap-3">
      <Toolbar
        editor={editor}
        pageId={page.id}
        people={people}
        onMention={(p) => mention(editor.view, editor.state.selection, p)}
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
      <MentionPopup editor={editor} picker={picker} />
    </div>
  );
};
