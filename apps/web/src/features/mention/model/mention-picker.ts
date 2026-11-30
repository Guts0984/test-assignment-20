import { Extension } from '@tiptap/core';
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';
import { matchPeople, mentionQuery, type Person } from '@/shared/lib';

export type PickerState = {
  /** Where the typed "@query" stands in the document, and where on the screen. */
  readonly from: number;
  readonly to: number;
  readonly query: string;
  readonly left: number;
  readonly bottom: number;
  readonly people: readonly Person[];
  readonly index: number;
};

export type MentionPickerDeps = {
  readonly people: () => readonly Person[];
  readonly onPick: (view: EditorView, range: { from: number; to: number }, person: Person) => void;
};

/** The "@query" right before the caret. Never in code: an "@" there is just an "@". */
const queryAt = (state: EditorState): { from: number; to: number; query: string } | undefined => {
  const { $from, empty, from } = state.selection;
  if (!empty || !$from.parent.isTextblock || $from.parent.type.spec.code) return undefined;
  if ((state.storedMarks ?? $from.marks()).some((m) => m.type.name === 'code')) return undefined;
  const found = mentionQuery($from.parent.textBetween(0, $from.parentOffset, undefined, '￼'));
  return found ? { from: from - found.length, to: from, query: found.query } : undefined;
};

/** Typing "@" offers people to mention; arrows, Enter/Tab and Escape work without leaving the text. */
export const createMentionPicker = (d: MentionPickerDeps) => {
  let current: PickerState | undefined;
  let dismissed: number | undefined;
  const listeners = new Set<() => void>();
  const set = (next: PickerState | undefined): void => {
    if (next === current) return;
    current = next;
    listeners.forEach((l) => l());
  };

  const refresh = (view: EditorView): void => {
    const q = view.editable && view.hasFocus() ? queryAt(view.state) : undefined;
    if (!q) {
      dismissed = undefined;
      return set(undefined);
    }
    if (dismissed === q.from) return set(undefined);
    const people = matchPeople(d.people(), q.query);
    if (people.length === 0) return set(undefined);
    const at = view.coordsAtPos(q.from);
    const same = current?.from === q.from && current.query === q.query;
    set({ ...q, left: at.left, bottom: at.bottom, people, index: same ? Math.min(current?.index ?? 0, people.length - 1) : 0 });
  };

  const pick = (view: EditorView, person: Person): void => {
    if (!current) return;
    const { from, to } = current;
    set(undefined);
    d.onPick(view, { from, to }, person);
  };

  const onKey = (view: EditorView, key: string): boolean => {
    const s = current;
    if (!s) return false;
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      const step = key === 'ArrowDown' ? 1 : s.people.length - 1;
      set({ ...s, index: (s.index + step) % s.people.length });
      return true;
    }
    if (key === 'Escape') {
      dismissed = s.from;
      set(undefined);
      return true;
    }
    const person = s.people[s.index];
    if ((key === 'Enter' || key === 'Tab') && person) {
      pick(view, person);
      return true;
    }
    return false;
  };

  const extension = Extension.create({
    name: 'mentionPicker',
    priority: 1000, // before Enter splits the paragraph
    addProseMirrorPlugins: () => [
      new Plugin({
        key: new PluginKey('mentionPicker'),
        props: {
          handleKeyDown: (view, e) => !e.isComposing && onKey(view, e.key),
          handleDOMEvents: { blur: () => { set(undefined); return false; }, focus: (view) => { refresh(view); return false; } },
        },
        view: () => ({ update: refresh, destroy: () => set(undefined) }),
      }),
    ],
  });

  return {
    extension,
    pick,
    state: (): PickerState | undefined => current,
    subscribe: (fn: () => void): (() => void) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
};

export type MentionPicker = ReturnType<typeof createMentionPicker>;
