import * as Y from 'yjs';

const MAX = 500;

/** The text a refused update tried to insert, so its author can read and copy it. Empty when it inserted no text (a deletion, a format). */
export const insertedText = (update: Uint8Array): string => {
  try {
    const parts = Y.decodeUpdate(update).structs.flatMap((s) => (s instanceof Y.Item && s.content instanceof Y.ContentString ? [s.content.str] : []));
    const text = parts.join('');
    return text.length > MAX ? `${text.slice(0, MAX)}…` : text;
  } catch {
    return '';
  }
};
