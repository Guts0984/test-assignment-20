import * as Y from 'yjs';
import { newDoc } from '../doc/build';
import { FRAGMENT } from '../doc/schema';
import { readNode, baseView, readBlocks } from '../doc/model';
import { atLeast } from '../access/roles';
import { err, ok, type Result } from '../result/result';
import { checkEncoding } from './decode';
import { checkIntegrity } from './integrity';
import { analyzeEvents, protectedBlocks, type SectionGuard } from './protection';
import { checkShape } from './shape';
import { checkSuggestionRules, collectSuggestions } from './suggestions';
import { reject, type Accepted, type Rejection, type ValidationInput } from './types';

type StoreInternals = { store: { pendingStructs: unknown; pendingDs: unknown } };

const cloneForScratch = (base: Y.Doc): Y.Doc => {
  const scratch = newDoc();
  Y.applyUpdate(scratch, Y.encodeStateAsUpdate(base));
  return scratch;
};

/**
 * The single server-side gate for client edits. It decodes the update, applies it to a scratch copy
 * of the owner's document, and rejects the WHOLE update if any part of it is something its author
 * may not do: no edit right, forged client id, a protected section, a direct edit under the ban,
 * a malformed or unknown structure. The scratch copy is thrown away; the base is never touched.
 */
export const validateUpdate = (input: ValidationInput): Result<Accepted, Rejection> => {
  const { sender } = input;

  if (!atLeast(sender.role, 'editor')) {
    return reject('ROLE_FORBIDDEN', 'You do not have permission to edit this page');
  }

  const encoded = checkEncoding(input.update, sender, input.maxUpdateBytes, input.maxStructs);
  if (!encoded.ok) return encoded;

  const scratch = cloneForScratch(input.base);
  const fragment = scratch.getXmlFragment(FRAGMENT);
  const guard: SectionGuard = {
    protectedBefore: protectedBlocks(fragment, input.protections),
    protections: input.protections,
    sender,
  };
  const before = { view: baseView(fragment), suggestions: collectSuggestions(readBlocks(fragment)) };

  let analysis: ReturnType<typeof analyzeEvents> | undefined;
  fragment.observeDeep((events) => {
    analysis = analyzeEvents(events, fragment, guard);
  });

  try {
    Y.applyUpdate(scratch, input.update);
  } catch {
    return reject('INVALID_UPDATE', 'Update could not be applied');
  }

  const internals = scratch as unknown as StoreInternals;
  if (internals.store.pendingStructs !== null || internals.store.pendingDs !== null) {
    return reject('MISSING_DEPS', 'Update depends on changes the server has not received yet');
  }
  if ([...scratch.share.keys()].some((k) => k !== FRAGMENT)) {
    return reject('FOREIGN_ROOT', 'Update writes outside the document body');
  }

  const intact = checkIntegrity(scratch, fragment, input.update);
  if (!intact.ok) return intact;

  const found = analysis as ReturnType<typeof analyzeEvents> | undefined;
  if (found?.violation) return err(found.violation);

  for (const item of found?.touched.values() ?? []) {
    if (item.deleted || !(item.content instanceof Y.ContentType)) continue;
    const shape = checkShape(readNode(item.content.type as Y.XmlElement));
    if (!shape.ok) return shape;
  }

  const suggestions = checkSuggestionRules(fragment, before, sender, input.directEditBanned);
  if (!suggestions.ok) return suggestions;

  return ok({ newSuggestions: suggestions.value, touchedBlocks: found?.touched.size ?? 0 });
};
