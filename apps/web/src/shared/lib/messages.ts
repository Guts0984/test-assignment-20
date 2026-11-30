import type { ErrorCode } from '@docs/shared/errors/codes';

/** Human text for every stable error code; forms show it next to the field or at the top. */
const TEXT: Readonly<Partial<Record<ErrorCode, string>>> = {
  VALIDATION_FAILED: 'Please check the highlighted fields.',
  MALFORMED_BODY: 'The request could not be read.',
  UNAUTHENTICATED: 'Please sign in again.',
  FORBIDDEN: 'You do not have permission to do this.',
  NOT_FOUND: 'We could not find that.',
  CONFLICT: 'That conflicts with the current state. Reload and try again.',
  PAYLOAD_TOO_LARGE: 'That is too large.',
  UNSUPPORTED_MEDIA_TYPE: 'That file type is not supported.',
  RATE_LIMITED: 'Too many attempts. Please wait a moment and try again.',
  INTERNAL: 'Something went wrong. Try again.',
  INVALID_CREDENTIALS: 'Email or password is incorrect.',
  TOKEN_INVALID: 'This link is no longer valid.',
  TOKEN_EXPIRED: 'This link has expired.',
  EMAIL_TAKEN: 'An account with this email already exists.',
  SUGGESTION_ALREADY_DECIDED: 'Someone already decided this suggestion.',
  PAGE_MOVE_CYCLE: 'A page cannot be moved into itself.',
  PAGE_MOVE_CROSS_TEAM: 'Pages cannot be moved to another team.',
  SHARE_TARGET_NOT_MEMBER: 'Only members of the team can be given access.',
  LEASE_LOST: 'The document is moving to another server. Retrying…',
  SECTION_PROTECTED: 'That section is protected.',
  ROLE_FORBIDDEN: 'Your role does not allow that edit.',
  DIRECT_EDIT_BANNED: 'Direct edits are turned off. Use suggestions.',
  ACCESS_REVOKED: 'Your access to this page was removed.',
  UPDATE_TOO_LARGE: 'That change is too large to save.',
  DEPENDS_ON_REJECTED: 'It continued a change that was not accepted.',
  INVALID_UPDATE: 'That change could not be read.',
  INVALID_DOCUMENT_SHAPE: 'That kind of content is not supported.',
  MENTION_TARGET_INVALID: 'That person cannot be mentioned here.',
  RESTORE_EXPIRED: 'This page can no longer be restored.',
};

export const messageFor = (code: string, fallback?: string): string => TEXT[code as ErrorCode] ?? fallback ?? 'Something went wrong. Try again.';
