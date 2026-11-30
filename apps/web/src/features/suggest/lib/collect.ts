import type { Node } from '@tiptap/pm/model';

export type SuggestionText = { readonly sid: string; readonly author: string; readonly inserted: string; readonly deleted: string };

/** What each open suggestion in the current document proposes, read from its marks. */
export const collectSuggestions = (doc: Node): readonly SuggestionText[] => {
  const by = new Map<string, { author: string; inserted: string; deleted: string }>();
  doc.descendants((node) => {
    if (!node.isText) return;
    for (const m of node.marks) {
      if (m.type.name !== 'suggestionInsert' && m.type.name !== 'suggestionDelete') continue;
      const sid = String(m.attrs.sid);
      const cur = by.get(sid) ?? { author: String(m.attrs.author), inserted: '', deleted: '' };
      by.set(sid, m.type.name === 'suggestionInsert' ? { ...cur, inserted: cur.inserted + (node.text ?? '') } : { ...cur, deleted: cur.deleted + (node.text ?? '') });
    }
  });
  return [...by].map(([sid, v]) => ({ sid, ...v }));
};
