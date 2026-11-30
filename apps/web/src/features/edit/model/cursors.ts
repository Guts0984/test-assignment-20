import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { Peer } from '@docs/shared/protocol/events';
import { colorFor } from '@/shared/lib';
import { decodePosition, encodePosition } from '@/shared/editor';

export const cursorsKey = new PluginKey('remoteCursors');

export type CursorDeps = {
  readonly getPeers: () => readonly Peer[];
  readonly mySocketId: () => string | undefined;
  readonly send: (cursor: { anchor: string; head: string } | null) => void;
};

const caret = (peer: Peer, color: string): HTMLElement => {
  const el = document.createElement('span');
  el.className = 'remote-caret';
  el.style.setProperty('--caret', color);
  el.dataset.testid = 'remote-caret';
  el.dataset.userId = peer.userId;
  const label = document.createElement('span');
  label.textContent = peer.name;
  el.append(label);
  return el;
};

/** Other people's cursors and selections, drawn from the positions the server relays, and our own cursor sent out (throttled). */
export const createCursors = (deps: CursorDeps) =>
  Extension.create({
    name: 'remoteCursors',
    addProseMirrorPlugins: () => [
      new Plugin({
        key: cursorsKey,
        props: {
          decorations: (state) => {
            const me = deps.mySocketId();
            const decos: Decoration[] = [];
            for (const peer of deps.getPeers()) {
              if (peer.socketId === me || !peer.cursor) continue;
              const head = decodePosition(state, peer.cursor.head);
              const anchor = decodePosition(state, peer.cursor.anchor);
              if (head === undefined || head > state.doc.content.size) continue;
              const color = colorFor(peer.userId);
              if (anchor !== undefined && anchor !== head && Math.max(anchor, head) <= state.doc.content.size) {
                decos.push(Decoration.inline(Math.min(anchor, head), Math.max(anchor, head), { class: 'remote-selection', style: `--caret:${color}` }));
              }
              decos.push(Decoration.widget(head, () => caret(peer, color), { side: 1, key: `caret-${peer.socketId}` }));
            }
            return DecorationSet.create(state.doc, decos);
          },
        },
        view: () => {
          let timer: ReturnType<typeof setTimeout> | undefined;
          let last = '';
          return {
            update: (view, prev) => {
              if (view.state.selection.eq(prev.selection) && view.hasFocus() === false) return;
              if (view.state.selection.eq(prev.selection)) return;
              clearTimeout(timer);
              timer = setTimeout(() => {
                const sel = view.state.selection;
                const anchor = encodePosition(view.state, sel.anchor);
                const head = encodePosition(view.state, sel.head);
                const next = anchor && head ? { anchor, head } : null;
                const key = JSON.stringify(next);
                if (key === last) return;
                last = key;
                deps.send(next);
              }, 80);
            },
            destroy: () => clearTimeout(timer),
          };
        },
      }),
    ],
  });
