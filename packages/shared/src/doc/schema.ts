/** Shared document schema: which nodes, marks and attributes may exist in a document. */
export const FRAGMENT = 'default';

/** Attributes on blocks managed by the server model, not by the editor schema. */
export const BLOCK_ID_ATTR = 'bid';
export const SECTION_ATTR = 'sid';
export const SUGGESTED_BLOCK_ATTR = 'sg';
export const SUGGESTED_BLOCK_AUTHOR_ATTR = 'sga';

export const MARK_INSERT = 'suggestionInsert';
export const MARK_DELETE = 'suggestionDelete';

export type AttrKind = 'string' | 'int' | 'bool';

const common: Readonly<Record<string, AttrKind>> = {
  [BLOCK_ID_ATTR]: 'string',
  [SECTION_ATTR]: 'string',
  [SUGGESTED_BLOCK_ATTR]: 'string',
  [SUGGESTED_BLOCK_AUTHOR_ATTR]: 'string',
};

export const NODE_ATTRS: Readonly<Record<string, Readonly<Record<string, AttrKind>>>> = {
  paragraph: common,
  heading: { ...common, level: 'int' },
  blockquote: common,
  bulletList: common,
  orderedList: { ...common, start: 'int' },
  listItem: common,
  taskList: common,
  taskItem: { ...common, checked: 'bool' },
  table: common,
  tableRow: common,
  tableCell: { ...common, colspan: 'int', rowspan: 'int' },
  tableHeader: { ...common, colspan: 'int', rowspan: 'int' },
  codeBlock: { ...common, language: 'string' },
  horizontalRule: common,
  hardBreak: common,
  image: { ...common, fileId: 'string', alt: 'string' },
  mention: { ...common, mid: 'string', userId: 'string', label: 'string' },
};

export const ALLOWED_NODES: ReadonlySet<string> = new Set(Object.keys(NODE_ATTRS));
export const MAX_DEPTH = 12;
export const MAX_ATTR_STRING = 500;

export const MARK_NAMES = ['bold', 'italic', 'strike', 'code', 'link', MARK_INSERT, MARK_DELETE] as const;
export const ALLOWED_MARKS: ReadonlySet<string> = new Set(MARK_NAMES);

const SAFE_PROTOCOLS: ReadonlySet<string> = new Set(['http:', 'https:', 'mailto:']);

/** Only absolute http(s) and mailto links are allowed; `javascript:` and friends are not. */
export const isSafeHref = (href: unknown): href is string => {
  if (typeof href !== 'string' || href.length === 0 || href.length > 2048) return false;
  if (/[\p{Cc}\s]/u.test(href)) return false;
  try {
    return SAFE_PROTOCOLS.has(new URL(href).protocol);
  } catch {
    return false;
  }
};

export const sanitizeHref = (href: unknown): string | undefined => (isSafeHref(href) ? href : undefined);
