import Image from '@tiptap/extension-image';
import { api } from '@/shared/api';

type Link = { readonly url: string; readonly expiresAt: number };
const links = new Map<string, Promise<Link | undefined>>();

/** A short-lived signed link for one uploaded file. Links are cached until shortly before they expire. */
const linkFor = (pageId: string, fileId: string): Promise<Link | undefined> => {
  const cached = links.get(fileId);
  if (cached) {
    return cached.then((l) => (l && l.expiresAt - Date.now() > 20_000 ? l : fetchLink(pageId, fileId)));
  }
  return fetchLink(pageId, fileId);
};

const fetchLink = (pageId: string, fileId: string): Promise<Link | undefined> => {
  const p = api.POST('/api/pages/{id}/files/{fileId}/link', { params: { path: { id: pageId, fileId } } }).then((r) => (r.data ? { url: r.data.url, expiresAt: Date.parse(r.data.expiresAt) } : undefined));
  links.set(fileId, p);
  return p;
};

/** Images are never URLs in the document: only the id of a file uploaded to this page. The picture is loaded through a signed link. */
export const createPageImage = (pageId: string) =>
  Image.extend({
    inline: true,
    group: 'inline',
    addAttributes: () => ({ fileId: { default: null }, alt: { default: '' } }),
    parseHTML: () => [{ tag: 'img[data-file-id]' }],
    renderHTML: ({ node }) => ['img', { 'data-file-id': String(node.attrs.fileId), alt: String(node.attrs.alt ?? '') }],
    addNodeView: () => ({ node }) => {
      const img = document.createElement('img');
      img.alt = String(node.attrs.alt ?? '');
      img.dataset.fileId = String(node.attrs.fileId);
      void linkFor(pageId, String(node.attrs.fileId)).then((l) => {
        if (l) img.src = l.url;
      });
      return { dom: img };
    },
  });
