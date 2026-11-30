import { Extension } from '@tiptap/core';
import type { Mark, MarkType } from '@tiptap/pm/model';
import { Plugin, TextSelection, type Transaction } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';
import { ySyncPluginKey } from 'y-prosemirror';
import { newId } from '@/shared/lib';

export type SuggestState = { on: boolean; userId: string };

const GAP_MS = 4000;
/** Marks the transactions this mode makes itself. */
const SUGGESTED = 'suggested-edit';

/**
 * "Suggesting" mode: typing is inserted with a suggestion mark and deleting only marks the text as proposed
 * for deletion. One suggestion id covers a run of edits; a pause of a few seconds starts a new suggestion.
 * Text the person themself suggested is simply removed again.
 */
export const createSuggestMode = (mode: { current: SuggestState }) => {
  let sid = '';
  let lastAt = 0;
  const currentSid = (): string => {
    const now = Date.now();
    if (!sid || now - lastAt > GAP_MS) sid = newId();
    lastAt = now;
    return sid;
  };

  const types = (view: EditorView) => ({ ins: view.state.schema.marks.suggestionInsert as MarkType, del: view.state.schema.marks.suggestionDelete as MarkType });
  const isOwn = (m: Mark, ins: MarkType): boolean => m.type === ins && m.attrs.author === mode.current.userId;

  /** Marks [from, to) as proposed deletion, removing text that is the person's own suggestion. Returns where the cursor goes. */
  const proposeDelete = (view: EditorView, tr: Transaction, from: number, to: number, attrs: { sid: string; author: string }): void => {
    const { ins, del } = types(view);
    const remove: [number, number][] = [];
    const mark: [number, number][] = [];
    tr.doc.nodesBetween(from, to, (node, pos) => {
      if (!node.isText) return;
      const s = Math.max(pos, from);
      const e = Math.min(pos + node.nodeSize, to);
      if (node.marks.some((m) => isOwn(m, ins))) remove.push([s, e]);
      else if (!node.marks.some((m) => m.type === del)) mark.push([s, e]);
    });
    for (const [s, e] of mark) tr.addMark(s, e, del.create(attrs));
    for (const [s, e] of remove.toReversed()) tr.delete(s, e);
  };

  const handleText = (view: EditorView, from: number, to: number, text: string): boolean => {
    if (!mode.current.on) return false;
    const attrs = { sid: currentSid(), author: mode.current.userId };
    const { ins } = types(view);
    const tr = view.state.tr;
    if (to > from) proposeDelete(view, tr, from, to, attrs);
    const at = tr.mapping.map(to);
    tr.insertText(text, at);
    tr.addMark(at, at + text.length, ins.create(attrs));
    tr.setSelection(TextSelection.create(tr.doc, at + text.length));
    view.dispatch(tr.setMeta(SUGGESTED, true).scrollIntoView());
    return true;
  };

  const handleDeleteKey = (view: EditorView, forward: boolean): boolean => {
    const { selection } = view.state;
    const { $from, from, to, empty } = selection;
    if (empty && (forward ? $from.parentOffset >= $from.parent.content.size : $from.parentOffset === 0)) return false; // block joins are left to the editor
    const range: [number, number] = empty ? (forward ? [from, from + 1] : [from - 1, from]) : [from, to];
    const tr = view.state.tr;
    proposeDelete(view, tr, range[0], range[1], { sid: currentSid(), author: mode.current.userId });
    tr.setSelection(TextSelection.create(tr.doc, tr.mapping.map(forward ? range[1] : range[0], forward ? 1 : -1)));
    view.dispatch(tr.setMeta(SUGGESTED, true).scrollIntoView());
    return true;
  };

  /** Enter at the end of a top-level paragraph proposes a new one. Splitting existing text would be a direct edit. */
  const handleEnter = (view: EditorView): boolean => {
    const { $from, empty } = view.state.selection;
    const paragraph = view.state.schema.nodes.paragraph;
    if (!paragraph || !empty || $from.depth !== 1 || $from.parentOffset < $from.parent.content.size) return true;
    const at = $from.after(1);
    const tr = view.state.tr.insert(at, paragraph.create({ bid: newId().slice(0, 12), sg: currentSid(), sga: mode.current.userId }));
    tr.setSelection(TextSelection.create(tr.doc, at + 1));
    view.dispatch(tr.setMeta(SUGGESTED, true).scrollIntoView());
    return true;
  };

  const extension = Extension.create({
    name: 'suggestMode',
    addProseMirrorPlugins: () => [
      new Plugin({
        // whatever is not a suggestion (a split, a format, a drop) does not happen in this mode: the server may refuse it, and nobody meant it as a direct edit
        filterTransaction: (tr) =>
          !mode.current.on || !tr.docChanged || tr.getMeta(SUGGESTED) === true || tr.getMeta(ySyncPluginKey) !== undefined,
        props: {
          handleTextInput: (view, from, to, text) => handleText(view, from, to, text),
          handleKeyDown: (view, e) => {
            if (!mode.current.on || e.metaKey || e.ctrlKey || e.altKey) return false;
            if (e.key === 'Backspace') return handleDeleteKey(view, false);
            if (e.key === 'Delete') return handleDeleteKey(view, true);
            if (e.key === 'Enter') return handleEnter(view);
            return false;
          },
          handlePaste: (view, e) => {
            if (!mode.current.on) return false;
            const text = e.clipboardData?.getData('text/plain');
            if (!text) return false;
            const { from, to } = view.state.selection;
            return handleText(view, from, to, text.replace(/\s*\n+\s*/g, ' '));
          },
        },
      }),
    ],
  });
  /** Proposes `text` in place of [from, to). */
  return { extension, insertText: (view: EditorView, from: number, to: number, text: string): boolean => handleText(view, from, to, text) };
};
