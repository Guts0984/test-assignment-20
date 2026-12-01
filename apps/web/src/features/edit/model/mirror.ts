import * as Y from 'yjs';
import { newDoc } from '@docs/shared/doc/build';
import { FRAGMENT } from '@docs/shared/doc/schema';

const MIRROR = 'mirror';

/**
 * A read-only copy of the live document for people who cannot edit. The editor writes a few things on its own when it
 * starts (an empty first paragraph, normalised attributes); on the live document those would be sent to the server and
 * refused for a viewer. Updates flow one way: live -> copy.
 */
export const mirrorDoc = (live: Y.Doc): { doc: Y.Doc; stop: () => void } => {
  const copy = newDoc();
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(live), MIRROR);
  copy.getXmlFragment(FRAGMENT);
  const onUpdate = (update: Uint8Array): void => Y.applyUpdate(copy, update, MIRROR);
  live.on('update', onUpdate);
  return { doc: copy, stop: () => live.off('update', onUpdate) };
};
