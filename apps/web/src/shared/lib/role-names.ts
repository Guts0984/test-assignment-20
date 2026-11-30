import type { Role } from '@docs/shared/access/roles';

/** What a role is called on the screen. */
export const ROLE_NAME: Readonly<Record<Role, string>> = { owner: 'Owner', editor: 'Can edit', commenter: 'Can comment', viewer: 'Can view' };
