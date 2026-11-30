import * as Y from 'yjs';

/** Makes `target` hold a copy of everything in `source` (used to restore a version as an ordinary new edit). */
export const replaceFragment = (target: Y.XmlFragment, source: Y.XmlFragment): void => {
  if (target.length > 0) target.delete(0, target.length);
  const copies = source.toArray().map((c) => (c as Y.XmlElement | Y.XmlText).clone());
  if (copies.length > 0) target.insert(0, copies);
};
