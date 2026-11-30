import type { ButtonHTMLAttributes } from 'react';
import { cn } from '../lib/cn';

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger';
const STYLES: Record<Variant, string> = {
  primary: 'bg-brand text-brand-ink hover:opacity-90',
  secondary: 'border border-line bg-surface hover:bg-canvas',
  ghost: 'hover:bg-canvas',
  danger: 'border border-danger text-danger hover:bg-canvas',
};

export type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; busy?: boolean };

export const Button = ({ variant = 'secondary', busy, className, disabled, children, type = 'button', ...rest }: ButtonProps) => (
  <button
    type={type}
    disabled={disabled || busy}
    aria-busy={busy || undefined}
    className={cn('inline-flex min-h-10 items-center justify-center gap-2 rounded-md px-3 text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-50', STYLES[variant], className)}
    {...rest}
  >
    {children}
  </button>
);
