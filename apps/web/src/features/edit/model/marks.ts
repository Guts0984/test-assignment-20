import { Mark } from '@tiptap/core';

/**
* Suggestion marks carry the suggestion id and its author. They are not inclusive: text typed next to a
 * suggestion is never silently turned into someone else's suggestion (the server would refuse a forged author). They exclude themselves (the default): a mark that may overlap itself is stored under a hashed name that the server's schema does not know.
 */
const suggestionMark = (name: 'suggestionInsert' | 'suggestionDelete', dataFlag: string) =>
  Mark.create({
    name,
    inclusive: false,
    addAttributes: () => ({
      sid: { default: null, parseHTML: (el) => el.getAttribute('data-sid-mark'), renderHTML: (a) => (a.sid ? { 'data-sid-mark': String(a.sid) } : {}) },
      author: { default: null, parseHTML: (el) => el.getAttribute('data-author'), renderHTML: (a) => (a.author ? { 'data-author': String(a.author) } : {}) },
    }),
    parseHTML: () => [{ tag: `span[${dataFlag}]` }],
    renderHTML: ({ HTMLAttributes }) => ['span', { ...HTMLAttributes, [dataFlag]: '' }, 0],
  });

export const SuggestionInsert = suggestionMark('suggestionInsert', 'data-suggest-insert');
export const SuggestionDelete = suggestionMark('suggestionDelete', 'data-suggest-delete');
