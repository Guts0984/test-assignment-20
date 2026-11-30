import Collaboration from '@tiptap/extension-collaboration';
import { TableRow } from '@tiptap/extension-table-row';
import { Table } from '@tiptap/extension-table';
import TaskItem from '@tiptap/extension-task-item';
import TaskList from '@tiptap/extension-task-list';
import StarterKit from '@tiptap/starter-kit';
import type { Doc } from 'yjs';
import { FRAGMENT } from '@docs/shared/doc/schema';
import { BlockMeta } from './block-meta';
import { createPageImage } from './image';
import { SuggestionDelete, SuggestionInsert } from './marks';
import { Mention, SafeLink, SafeOrderedList, SafeTableCell, SafeTableHeader } from './nodes';

/** The editor schema. It mirrors packages/shared's document schema; anything outside it would be refused by the server. */
export const buildExtensions = (p: { doc: Doc; pageId: string }) => [
  StarterKit.configure({ history: false, orderedList: false, heading: { levels: [1, 2, 3] }, dropcursor: { width: 2 } }),
  SafeOrderedList,
  SafeLink,
  TaskList,
  TaskItem.configure({ nested: false }),
  Table.configure({ resizable: false }),
  TableRow,
  SafeTableCell,
  SafeTableHeader,
  createPageImage(p.pageId),
  Mention,
  SuggestionInsert,
  SuggestionDelete,
  BlockMeta,
  Collaboration.configure({ document: p.doc, field: FRAGMENT }),
];
