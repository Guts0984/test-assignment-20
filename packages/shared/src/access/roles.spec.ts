import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { ACTIONS, ROLES, atLeast, can, minRoleFor } from './roles';

const roleArb = fc.constantFrom(...ROLES);
const actionArb = fc.constantFrom(...ACTIONS);

describe('access matrix', () => {
  it('no role means no action at all', () => {
    for (const a of ACTIONS) expect(can(undefined, a, { directEditBanned: false })).toBe(false);
  });

  it('is monotone: a higher role never loses an action a lower role has (ban off)', () => {
    fc.assert(
      fc.property(roleArb, roleArb, actionArb, (r1, r2, a) => {
        if (atLeast(r2, r1) && can(r1, a, { directEditBanned: false })) {
          expect(can(r2, a, { directEditBanned: false })).toBe(true);
        }
      }),
    );
  });

  it('commenter and viewer can never edit or suggest or decide', () => {
    for (const role of ['viewer', 'commenter'] as const) {
      for (const a of ['edit', 'suggest', 'decide_suggestion', 'restore_version'] as const) {
        expect(can(role, a, { directEditBanned: false })).toBe(false);
      }
    }
  });

  it('only the owner manages ACL, protections and the ban', () => {
    for (const a of ['manage_acl', 'protect_section', 'set_direct_edit_ban'] as const) {
      expect(minRoleFor(a)).toBe('owner');
      expect(can('editor', a, { directEditBanned: false })).toBe(false);
      expect(can('owner', a, { directEditBanned: false })).toBe(true);
    }
  });

  it('the direct-edit ban removes direct edit from everyone except the owner, but keeps suggest', () => {
    const banned = { directEditBanned: true };
    expect(can('editor', 'edit', banned)).toBe(false);
    expect(can('editor', 'suggest', banned)).toBe(true);
    expect(can('owner', 'edit', banned)).toBe(true);
  });
});
