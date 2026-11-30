import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { newId } from '@/shared/lib';

/** Block types that carry server-managed attributes (ids, section and suggestion markers). */
const BLOCK_TYPES = ['paragraph', 'heading', 'blockquote', 'bulletList', 'orderedList', 'listItem', 'taskList', 'taskItem', 'table', 'codeBlock', 'horizontalRule'];

const dataAttr = (name: string, attr: string) => ({
  default: null,
  parseHTML: (el: HTMLElement) => el.getAttribute(attr),
  renderHTML: (attrs: Record<string, unknown>) => (attrs[name] ? { [attr]: String(attrs[name]) } : {}),
});

/**
 * Every top-level block has a unique `bid` (the server and the comment/protection features address blocks by it).
 * Splitting a block copies its attributes, so duplicates are given fresh ids right after any edit.
 */
const ensureBlockIds = new PluginKey('ensureBlockIds');

export const BlockMeta = Extension.create({
  name: 'blockMeta',
  addGlobalAttributes: () => [
    {
      types: BLOCK_TYPES,
      attributes: {
        bid: dataAttr('bid', 'data-bid'),
        sid: dataAttr('sid', 'data-sid'),
        sg: dataAttr('sg', 'data-sg'),
        sga: dataAttr('sga', 'data-sga'),
      },
    },
  ],
  addProseMirrorPlugins: () => [
    new Plugin({
      key: ensureBlockIds,
      appendTransaction: (_transactions, _old, state) => {
        const seen = new Set<string>();
        const fixes: { pos: number; attrs: Record<string, unknown> }[] = [];
        state.doc.forEach((node, offset) => {
          const bid = node.attrs.bid as string | null;
          if (!bid || seen.has(bid)) {
            fixes.push({ pos: offset, attrs: { ...node.attrs, bid: newId().slice(0, 12), ...(bid ? { sid: null } : {}) } });
          } else {
            seen.add(bid);
          }
        });
        if (fixes.length === 0) return null;
        const tr = state.tr;
        for (const f of fixes) tr.setNodeMarkup(f.pos, undefined, f.attrs);
        return tr.setMeta('addToHistory', false);
      },
    }),
  ],
});
