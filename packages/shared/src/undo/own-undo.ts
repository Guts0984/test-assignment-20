import * as Y from 'yjs';

/**
 * Undo of this tab's own edits only: the manager tracks a single transaction origin, so changes
 * applied from the network (any other origin) are never reverted, even when interleaved.
 */
export const createOwnUndo = (scope: Y.XmlFragment, origin: object, captureTimeoutMs = 0): Y.UndoManager =>
  new Y.UndoManager(scope, { trackedOrigins: new Set([origin]), captureTimeout: captureTimeoutMs });
