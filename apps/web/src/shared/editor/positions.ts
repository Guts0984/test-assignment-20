import { absolutePositionToRelativePosition, relativePositionToAbsolutePosition, ySyncPluginKey } from 'y-prosemirror';
import * as Y from 'yjs';
import type { EditorState } from '@tiptap/pm/state';
import { fromBase64, toBase64 } from '../lib';

type SyncState = { doc: Y.Doc; type: Y.XmlFragment; binding: { mapping: Map<Y.AbstractType<unknown>, unknown> } | null };

const syncState = (state: EditorState): SyncState | undefined => {
  const s = ySyncPluginKey.getState(state) as SyncState | undefined;
  return s?.binding ? s : undefined;
};

/** A document position as an encoded Yjs relative position: it keeps pointing at the same character while others edit. */
export const encodePosition = (state: EditorState, pos: number): string | undefined => {
  const s = syncState(state);
  if (!s?.binding) return undefined;
  return toBase64(Y.encodeRelativePosition(absolutePositionToRelativePosition(pos, s.type, s.binding.mapping as never)));
};

export const decodePosition = (state: EditorState, encoded: string): number | undefined => {
  const s = syncState(state);
  if (!s?.binding) return undefined;
  try {
    const rel = Y.decodeRelativePosition(fromBase64(encoded));
    return relativePositionToAbsolutePosition(s.doc, s.type, rel, s.binding.mapping as never) ?? undefined;
  } catch {
    return undefined;
  }
};
