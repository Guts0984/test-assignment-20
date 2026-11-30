import type { PageInfo } from '../api/page-api';

export type TreeNode = { readonly page: PageInfo; readonly children: readonly TreeNode[] };

/** Builds the sidebar tree. A page whose parent the person cannot see is shown at the top level. */
export const buildTree = (pages: readonly PageInfo[]): readonly TreeNode[] => {
  const ids = new Set(pages.map((p) => p.id));
  const byParent = new Map<string | null, PageInfo[]>();
  for (const p of pages) {
    const key = p.parentId && ids.has(p.parentId) ? p.parentId : null;
    byParent.set(key, [...(byParent.get(key) ?? []), p]);
  }
  const make = (parent: string | null): readonly TreeNode[] =>
    (byParent.get(parent) ?? []).toSorted((a, b) => a.position - b.position || a.title.localeCompare(b.title)).map((page) => ({ page, children: make(page.id) }));
  return make(null);
};
