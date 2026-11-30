import * as Y from 'yjs';
import { err, ok, type Result } from '../result/result';
import type { Rejection, Sender } from './types';

const bad = (code: Rejection['code'], message: string) => err<Rejection>({ code, message });

/**
 * Cheap checks that need no document: size, well-formed encoding, and that every struct in the
 * update is written under a Yjs client id the server registered to the sender. A client cannot
 * author content under someone else's id.
 */
export const checkEncoding = (
  update: Uint8Array,
  sender: Sender,
  maxBytes: number,
  maxStructs: number,
): Result<null, Rejection> => {
  let decoded: ReturnType<typeof Y.decodeUpdate>;
  try {
    decoded = Y.decodeUpdate(update);
  } catch {
    return bad('INVALID_UPDATE', 'Update is not a valid Yjs update');
  }
  for (const s of decoded.structs) {
    if (!sender.allowedClientIds.has(s.id.client)) {
      return bad('CLIENT_ID_FORBIDDEN', 'Update contains content written under a client id not registered to the sender');
    }
  }
  if (update.byteLength > maxBytes) return bad('UPDATE_TOO_LARGE', `Update is larger than ${maxBytes} bytes`);
  if (decoded.structs.length > maxStructs) return bad('UPDATE_TOO_LARGE', 'Update contains too many structures');
  return ok(null);
};
