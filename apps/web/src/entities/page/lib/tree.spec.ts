import { describe, expect, it } from 'vitest';
import type { PageInfo } from '../api/page-api';
import { buildTree } from './tree';

const page = (id: string, parentId: string | null, position = 0, title = id): PageInfo => ({
  id, teamId: 't', parentId, ownerId: 'o', title, position, directEditBanned: false, aclVersion: 0, trashedAt: null, role: 'owner',
});

describe('buildTree', () => {
  it('nests pages under their parents and orders siblings by position, then title', () => {
    const tree = buildTree([page('b', null, 1), page('a', null, 0), page('a2', 'a', 1), page('a1', 'a', 0)]);
    expect(tree.map((n) => n.page.id)).toEqual(['a', 'b']);
    expect(tree[0]?.children.map((n) => n.page.id)).toEqual(['a1', 'a2']);
  });

  it('shows a page whose parent the person cannot see at the top level instead of hiding it', () => {
    const tree = buildTree([page('child', 'secret-parent'), page('root', null)]);
    expect(tree.map((n) => n.page.id).sort()).toEqual(['child', 'root']);
  });

  it('does not loop on a corrupted cycle', () => {
    expect(buildTree([page('x', 'y'), page('y', 'x')])).toEqual([]);
  });
});
