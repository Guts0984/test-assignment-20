import { Node } from '@tiptap/core';
import Link from '@tiptap/extension-link';
import OrderedList from '@tiptap/extension-ordered-list';
import { TableCell } from '@tiptap/extension-table-cell';
import { TableHeader } from '@tiptap/extension-table-header';
import { isSafeHref } from '@docs/shared/doc/schema';

/** Inline mention of a person. The id lives in the document; the label is only for display. */
export const Mention = Node.create({
  name: 'mention',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addAttributes: () => ({ mid: { default: null }, userId: { default: null }, label: { default: '' } }),
  parseHTML: () => [{ tag: 'span[data-mention]' }],
  renderHTML: ({ node }) => ['span', { 'data-mention': String(node.attrs.userId), 'data-mid': String(node.attrs.mid) }, `@${String(node.attrs.label)}`],
});

/** Only `href` is stored; the link is rendered with rel="noopener noreferrer" and unsafe schemes never reach the document or the page. */
export const SafeLink = Link.extend({
  addAttributes: () => ({ href: { default: null } }),
  renderHTML: ({ HTMLAttributes }) => {
    const href = HTMLAttributes.href;
    return isSafeHref(href) ? ['a', { href, rel: 'noopener noreferrer', target: '_blank' }, 0] : ['span', {}, 0];
  },
}).configure({ openOnClick: false, autolink: false, protocols: ['http', 'https', 'mailto'], validate: (href) => isSafeHref(href) });

// The server accepts a fixed set of attributes per node, so the extensions below expose exactly those.
export const SafeOrderedList = OrderedList.extend({ addAttributes: () => ({ start: { default: 1 } }) });
const spanAttrs = () => ({ colspan: { default: 1 }, rowspan: { default: 1 } });
export const SafeTableCell = TableCell.extend({ addAttributes: spanAttrs });
export const SafeTableHeader = TableHeader.extend({ addAttributes: spanAttrs });
