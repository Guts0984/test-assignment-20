import type { ReactNode } from 'react';
import { cn } from '../lib/cn';

export const Spinner = ({ label = 'Loading' }: { label?: string }) => (
  <span role="status" aria-live="polite" className="inline-flex items-center gap-2 text-sm text-muted">
    <span className="size-4 animate-spin rounded-full border-2 border-line border-t-brand" aria-hidden />
    {label}
  </span>
);

export const Banner = ({ tone = 'info', children }: { tone?: 'info' | 'error' | 'warn' | 'ok'; children: ReactNode }) => (
  <div
    role={tone === 'error' ? 'alert' : 'status'}
    className={cn('rounded-md border px-3 py-2 text-sm', tone === 'error' && 'border-danger text-danger', tone === 'warn' && 'border-amber-600 text-amber-700', tone === 'ok' && 'border-ok text-ok', tone === 'info' && 'border-line text-muted')}
  >
    {children}
  </div>
);

export const Badge = ({ children, tone = 'neutral' }: { children: ReactNode; tone?: 'neutral' | 'warn' | 'ok' | 'danger' }) => (
  <span className={cn('inline-flex items-center rounded-full border px-2 py-0.5 text-xs', tone === 'neutral' && 'border-line text-muted', tone === 'warn' && 'border-amber-600 text-amber-700', tone === 'ok' && 'border-ok text-ok', tone === 'danger' && 'border-danger text-danger')}>
    {children}
  </span>
);

export const Avatar = ({ name, color }: { name: string; color: string }) => (
  <span title={name} aria-label={name} style={{ background: color }} className="inline-flex size-7 items-center justify-center rounded-full text-xs font-semibold text-white">
    {name.trim().slice(0, 1).toUpperCase()}
  </span>
);

export const Empty = ({ children }: { children: ReactNode }) => <p className="py-6 text-center text-sm text-muted">{children}</p>;
