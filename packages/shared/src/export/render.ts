import type { BlockModel, Json, NodeModel, Run } from '../doc/model';
import { isSafeHref } from '../doc/schema';

const escapeHtml = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const attrString = (n: BlockModel, k: string): string => (typeof n.attrs[k] === 'string' ? (n.attrs[k] as string) : '');
const attrNumber = (n: BlockModel, k: string, d: number): number => (typeof n.attrs[k] === 'number' ? (n.attrs[k] as number) : d);
const linkOf = (r: Run): string | undefined => {
  const l = r.marks.link as Json | undefined;
  const href = typeof l === 'object' && l !== null && !Array.isArray(l) ? (l as { href?: unknown }).href : undefined;
  return isSafeHref(href) ? href : undefined;
};

// ---------------------------------------------------------------- Markdown

const mdEscape = (s: string): string => s.replace(/([\\`*_{}[\]<>#+!|])/g, '\\$1');

const mdRun = (r: Run): string => {
  if ('suggestionDelete' in r.marks) return ''; // text proposed for deletion is not part of the exported document
  let t = 'code' in r.marks ? `\`${r.text.replace(/`/g, "'")}\`` : mdEscape(r.text);
  if ('bold' in r.marks) t = `**${t}**`;
  if ('italic' in r.marks) t = `*${t}*`;
  if ('strike' in r.marks) t = `~~${t}~~`;
  const href = linkOf(r);
  return href ? `[${t}](${href})` : t;
};

const mdInline = (n: NodeModel): string => {
  if (n.kind === 'text') return n.runs.map(mdRun).join('');
  if (n.type === 'mention') return `@${mdEscape(attrString(n, 'label') || 'someone')}`;
  if (n.type === 'hardBreak') return '  \n';
  if (n.type === 'image') return `![${mdEscape(attrString(n, 'alt'))}](file:${attrString(n, 'fileId')})`;
  return n.children.map(mdInline).join('');
};

const mdBlock = (n: NodeModel, indent = ''): string => {
  if (n.kind === 'text') return `${indent}${mdInline(n)}`;
  const kids = n.children;
  switch (n.type) {
    case 'heading':
      return `${'#'.repeat(Math.min(6, Math.max(1, attrNumber(n, 'level', 1))))} ${kids.map(mdInline).join('')}`;
    case 'paragraph':
      return `${indent}${kids.map(mdInline).join('')}`;
    case 'blockquote':
      return kids.map((k) => `> ${mdBlock(k)}`).join('\n');
    case 'codeBlock':
      return `\`\`\`${attrString(n, 'language')}\n${kids.map((k) => (k.kind === 'text' ? k.runs.map((r) => r.text).join('') : '')).join('')}\n\`\`\``;
    case 'bulletList':
      return kids.map((k) => `${indent}- ${mdBlock(k, indent + '  ').trimStart()}`).join('\n');
    case 'orderedList':
      return kids.map((k, i) => `${indent}${attrNumber(n, 'start', 1) + i}. ${mdBlock(k, indent + '   ').trimStart()}`).join('\n');
    case 'taskList':
      return kids.map((k) => `${indent}- [${k.kind === 'element' && k.attrs.checked === true ? 'x' : ' '}] ${mdBlock(k, indent + '  ').trimStart()}`).join('\n');
    case 'listItem':
    case 'taskItem':
      return kids.map((k) => mdBlock(k, indent)).join('\n');
    case 'horizontalRule':
      return '---';
    case 'table': {
      const rows = kids.map((r) => (r.kind === 'element' ? r.children.map((c) => mdInline(c).replace(/\|/g, '\\|').replace(/\n/g, ' ')) : []));
      const head = rows[0] ?? [];
      return [`| ${head.join(' | ')} |`, `| ${head.map(() => '---').join(' | ')} |`, ...rows.slice(1).map((r) => `| ${r.join(' | ')} |`)].join('\n');
    }
    default:
      return kids.map((k) => mdBlock(k, indent)).join('\n');
  }
};

/** The document as GitHub-flavoured Markdown. User text is escaped; only safe links survive. */
export const toMarkdown = (title: string, blocks: readonly NodeModel[]): string =>
  `# ${mdEscape(title)}\n\n${blocks.map((b) => mdBlock(b)).filter((s) => s.trim() !== '').join('\n\n')}\n`;

// -------------------------------------------------------------------- HTML

const htmlRun = (r: Run): string => {
  if ('suggestionDelete' in r.marks) return '';
  let t = escapeHtml(r.text);
  if ('code' in r.marks) t = `<code>${t}</code>`;
  if ('bold' in r.marks) t = `<strong>${t}</strong>`;
  if ('italic' in r.marks) t = `<em>${t}</em>`;
  if ('strike' in r.marks) t = `<s>${t}</s>`;
  const href = linkOf(r);
  return href ? `<a href="${escapeHtml(href)}">${t}</a>` : t;
};

export type ImageResolver = (fileId: string) => string | undefined;

const htmlNode = (n: NodeModel, image: ImageResolver): string => {
  if (n.kind === 'text') return n.runs.map(htmlRun).join('');
  const inner = (): string => n.children.map((c) => htmlNode(c, image)).join('');
  switch (n.type) {
    case 'heading':
      return `<h${Math.min(6, Math.max(1, attrNumber(n, 'level', 1)))}>${inner()}</h${Math.min(6, Math.max(1, attrNumber(n, 'level', 1)))}>`;
    case 'paragraph':
      return `<p>${inner()}</p>`;
    case 'blockquote':
      return `<blockquote>${inner()}</blockquote>`;
    case 'codeBlock':
      return `<pre><code>${inner()}</code></pre>`;
    case 'bulletList':
    case 'taskList':
      return `<ul>${inner()}</ul>`;
    case 'orderedList':
      return `<ol>${inner()}</ol>`;
    case 'listItem':
      return `<li>${inner()}</li>`;
    case 'taskItem':
      return `<li>${n.attrs.checked === true ? '&#9745;' : '&#9744;'} ${inner()}</li>`;
    case 'table':
      return `<table>${inner()}</table>`;
    case 'tableRow':
      return `<tr>${inner()}</tr>`;
    case 'tableHeader':
      return `<th>${inner()}</th>`;
    case 'tableCell':
      return `<td>${inner()}</td>`;
    case 'hardBreak':
      return '<br>';
    case 'horizontalRule':
      return '<hr>';
    case 'mention':
      return `<span class="mention">@${escapeHtml(attrString(n, 'label') || 'someone')}</span>`;
    case 'image': {
      const src = image(attrString(n, 'fileId'));
      return src ? `<img src="${escapeHtml(src)}" alt="${escapeHtml(attrString(n, 'alt'))}">` : '';
    }
    default:
      return inner();
  }
};

const STYLE = 'body{font:14px/1.5 -apple-system,Segoe UI,Helvetica,Arial,sans-serif;margin:24px;color:#111}table{border-collapse:collapse}td,th{border:1px solid #bbb;padding:4px 8px}pre{background:#f4f4f4;padding:8px;overflow:auto}code{font-family:ui-monospace,Menlo,monospace}img{max-width:100%}.mention{color:#1d4ed8}';

/**
 * A self-contained HTML page for the PDF renderer. Everything from the document is escaped, and the
 * only external references possible are images the caller resolves to `data:` URIs.
 */
export const toHtml = (title: string, blocks: readonly NodeModel[], image: ImageResolver = () => undefined): string =>
  `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"><title>${escapeHtml(title)}</title><style>${STYLE}</style></head><body><h1>${escapeHtml(title)}</h1>${blocks.map((b) => htmlNode(b, image)).join('')}</body></html>`;
