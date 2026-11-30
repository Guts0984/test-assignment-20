import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { ySyncPluginKey } from 'y-prosemirror';

export type SectionAccess = { readonly userId: string; readonly isOwner: boolean; readonly editorsOf: () => ReadonlyMap<string, readonly string[]> };

const key = new PluginKey('readOnlySections');

const mayEdit = (a: SectionAccess, sid: string): boolean => a.isOwner || (a.editorsOf().get(sid) ?? []).includes(a.userId);

/**
 * A protected block is read-only for everyone who is not allowed to edit it: typing, deleting and pasting there is
 * refused before it is ever sent. (The server still checks every update; this only keeps people from trying.)
 */
export const createReadOnlySections = (access: SectionAccess) =>
  Extension.create({
    name: 'readOnlySections',
    addProseMirrorPlugins: () => [
      new Plugin({
        key,
        filterTransaction: (tr, state) => {
          if (!tr.docChanged || tr.getMeta(ySyncPluginKey)) return true; // changes coming from the network are not ours to refuse
          const locked: [number, number][] = [];
          state.doc.forEach((node, offset) => {
            const sid = node.attrs.sid as string | null;
            if (sid && !mayEdit(access, sid)) locked.push([offset, offset + node.nodeSize]);
          });
          if (locked.length === 0) return true;
          return !tr.steps.some((step) => {
            const map = step.getMap();
            let hit = false;
            map.forEach((from, to) => {
              if (locked.some(([a, b]) => from < b && to > a)) hit = true;
            });
            return hit;
          });
        },
        props: {
          decorations: (state) => {
            const decos: Decoration[] = [];
            state.doc.forEach((node, offset) => {
              const sid = node.attrs.sid as string | null;
              if (sid && !mayEdit(access, sid)) decos.push(Decoration.node(offset, offset + node.nodeSize, { class: 'section-readonly', 'aria-readonly': 'true', 'data-readonly': 'true' }));
            });
            return DecorationSet.create(state.doc, decos);
          },
        },
      }),
    ],
  });
