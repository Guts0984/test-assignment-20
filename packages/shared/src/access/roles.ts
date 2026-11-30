export const ROLES = ['viewer', 'commenter', 'editor', 'owner'] as const;
export type Role = (typeof ROLES)[number];

export const SHARE_ROLES = ['viewer', 'commenter', 'editor'] as const;
export type ShareRole = (typeof SHARE_ROLES)[number];

const RANK: Readonly<Record<Role, number>> = { viewer: 0, commenter: 1, editor: 2, owner: 3 };

export const atLeast = (role: Role, min: Role): boolean => RANK[role] >= RANK[min];

export const ACTIONS = [
  'read',
  'comment',
  'edit',
  'suggest',
  'decide_suggestion',
  'restore_version',
  'export',
  'manage_acl',
  'protect_section',
  'set_direct_edit_ban',
  'delete_page',
] as const;
export type Action = (typeof ACTIONS)[number];

const MIN_ROLE: Readonly<Record<Action, Role>> = {
  read: 'viewer',
  comment: 'commenter',
  edit: 'editor',
  suggest: 'editor',
  decide_suggestion: 'editor',
  restore_version: 'editor',
  export: 'viewer',
  manage_acl: 'owner',
  protect_section: 'owner',
  set_direct_edit_ban: 'owner',
  delete_page: 'owner',
};

export type PageFlags = { readonly directEditBanned: boolean };

/**
 * Role x action x direct-edit-ban. Section protection is per range and is handled by the
 * update validator, not here.
 * Under the ban only the owner may edit directly; everyone else with edit rights may suggest.
 */
export const can = (role: Role | undefined, action: Action, flags: PageFlags): boolean => {
  if (role === undefined) return false;
  if (!atLeast(role, MIN_ROLE[action])) return false;
  if (action === 'edit' && flags.directEditBanned && role !== 'owner') return false;
  return true;
};

export const minRoleFor = (action: Action): Role => MIN_ROLE[action];
