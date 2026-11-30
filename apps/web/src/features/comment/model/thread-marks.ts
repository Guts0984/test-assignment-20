import { Extension } from '@tiptap/core';
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { Thread } from '@/entities/comment-thread';
import { decodePosition, encodePosition } from '@/shared/editor';

export const threadMarksKey = new PluginKey('threadMarks');

export type ThreadMarkDeps = { readonly getThreads: () => readonly Thread[]; readonly getActive: () => string | undefined; readonly onOpen: (id: string) => void };

/** Highlights the text each open thread is anchored to; clicking it opens the thread (the id goes into the URL). */
export const createThreadMarks = (deps: ThreadMarkDeps) =>
  Extension.create({
    name: 'threadMarks',
    addProseMirrorPlugins: () => [
      new Plugin({
        key: threadMarksKey,
        props: {
          decorations: (state) => {
            const active = deps.getActive();
            const decos: Decoration[] = [];
            for (const t of deps.getThreads()) {
              if (t.state === 'detached') continue;
              const from = decodePosition(state, t.anchor.start);
              const to = decodePosition(state, t.anchor.end);
              if (from === undefined || to === undefined || to <= from || to > state.doc.content.size) continue;
              decos.push(Decoration.inline(from, to, { class: t.id === active ? 'thread-anchor thread-anchor-active' : 'thread-anchor', 'data-thread': t.id }));
            }
            return DecorationSet.create(state.doc, decos);
          },
          handleClick: (_view, _pos, event) => {
            const id = (event.target as HTMLElement).closest('[data-thread]')?.getAttribute('data-thread');
            if (id) deps.onOpen(id);
            return false;
          },
        },
      }),
    ],
  });

export type SelectionAnchor = { readonly start: string; readonly end: string; readonly quote: string };

/** The current selection as a comment anchor. A thread covers text inside one paragraph. */
export const selectionAnchor = (state: EditorState): SelectionAnchor | 'empty' | 'multi-block' => {
  const { from, to, $from, $to } = state.selection;
  if (from === to) return 'empty';
  if (!$from.sameParent($to)) return 'multi-block';
  const start = encodePosition(state, from);
  const end = encodePosition(state, to);
  return start && end ? { start, end, quote: state.doc.textBetween(from, to).slice(0, 500) } : 'empty';
};
