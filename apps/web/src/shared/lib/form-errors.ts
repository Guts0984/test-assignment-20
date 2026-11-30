import type { FieldValues, Path, UseFormSetError } from 'react-hook-form';
import { failureOf } from '../api';
import { messageFor } from './messages';

/** Puts the server's per-field errors next to their fields; returns the message for anything that has no field. */
export const applyServerErrors = <T extends FieldValues>(setError: UseFormSetError<T>, e: unknown, known: readonly string[]): string | undefined => {
  const err = failureOf(e);
  let general: string | undefined = err.details?.length ? undefined : messageFor(err.code, err.message);
  for (const d of err.details ?? []) {
    if (known.includes(d.field)) setError(d.field as Path<T>, { message: d.message });
    else general = d.message;
  }
  return general;
};
