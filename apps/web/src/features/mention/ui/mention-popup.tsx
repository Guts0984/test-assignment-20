'use client';

import type { Editor } from '@tiptap/react';
import { useSyncExternalStore } from 'react';
import { PeopleList } from '@/shared/ui';
import type { MentionPicker } from '../model/mention-picker';

const WIDTH = 224;
const EDGE = 8;

/** The list under the "@" being typed. It never takes the focus, and stays inside the screen on a phone. */
export const MentionPopup = ({ editor, picker }: { editor: Editor; picker: MentionPicker }) => {
  const s = useSyncExternalStore(picker.subscribe, picker.state, () => undefined);
  if (!s) return null;
  const left = Math.max(EDGE, Math.min(s.left, window.innerWidth - WIDTH - EDGE));
  return (
    <div className="fixed z-40" style={{ left, top: s.bottom + 4, width: WIDTH }}>
      <PeopleList people={s.people} index={s.index} onPick={(p) => picker.pick(editor.view, p)} />
    </div>
  );
};
