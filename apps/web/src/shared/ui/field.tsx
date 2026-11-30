import { forwardRef, useId, type InputHTMLAttributes, type ReactNode } from 'react';
import { cn } from '../lib/cn';

export type FieldProps = InputHTMLAttributes<HTMLInputElement> & { label: string; error?: string | undefined; hint?: ReactNode };

/** A labelled input with its error shown right under it (mapped from the server's field details or the zod resolver). */
export const Field = forwardRef<HTMLInputElement, FieldProps>(({ label, error, hint, className, id, ...rest }, ref) => {
  const auto = useId();
  const inputId = id ?? auto;
  const errId = `${inputId}-err`;
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={inputId} className="text-sm font-medium">{label}</label>
      <input
        ref={ref}
        id={inputId}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errId : undefined}
        className={cn('min-h-10 rounded-md border bg-surface px-3 text-base', error ? 'border-danger' : 'border-line', className)}
        {...rest}
      />
      {hint && !error ? <p className="text-xs text-muted">{hint}</p> : null}
      {error ? <p id={errId} role="alert" className="text-sm text-danger">{error}</p> : null}
    </div>
  );
});
Field.displayName = 'Field';
