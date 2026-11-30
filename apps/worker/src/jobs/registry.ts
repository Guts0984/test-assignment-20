import { createCompactionHandler } from './compaction/compaction.job';
import { createEmailDigestHandler } from './email-digest/email-digest.job';
import { createExportHandler } from './export/export.job';
import { createInvitationEmailHandler, createPasswordResetEmailHandler, createVerifyEmailHandler } from './mail-links/mail-links.job';
import { createCommentNotifyHandler, createMentionHandler, createSuggestionDecidedHandler } from './notify/notify.job';
import { createSearchIndexHandler } from './search-index/search-index.job';
import { createTrashPurgeHandler } from './trash-purge/trash-purge.job';
import type { Deps, Handler } from './types';
import { createVersionAutoHandler } from './version-auto/version-auto.job';

/** Every kind of outbox row and the function that does it. An unknown kind is a failure an admin can see. */
export const createRegistry = (d: Deps): Readonly<Record<string, Handler>> => ({
  'search-index': createSearchIndexHandler(d),
  compaction: createCompactionHandler(d),
  'version-check': createVersionAutoHandler(d),
  'mention-notify': createMentionHandler(d),
  'comment-notify': createCommentNotifyHandler(d),
  'suggestion-decided': createSuggestionDecidedHandler(d),
  'email-digest': createEmailDigestHandler(d),
  'trash-purge': createTrashPurgeHandler(d),
  'password-reset-email': createPasswordResetEmailHandler(d),
  'verify-email': createVerifyEmailHandler(d),
  'invitation-email': createInvitationEmailHandler(d),
  export: createExportHandler(d),
});
