'use client';

import { useEffect, useRef, type ReactNode } from 'react';
import { Button } from './button';

/** A modal built on <dialog>: focus is trapped and Escape closes it by the platform. Full width on phones. */
export const Dialog = ({ open, title, onClose, children }: { open: boolean; title: string; onClose: () => void; children: ReactNode }) => {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) el.showModal();
    if (!open && el.open) el.close();
  }, [open]);
  return (
    <dialog ref={ref} onClose={onClose} aria-label={title} className="m-auto w-[min(32rem,calc(100vw-1.5rem))] rounded-lg border border-line bg-surface p-0 text-ink backdrop:bg-black/40">
      {open ? (
        <div className="flex max-h-[85dvh] flex-col gap-3 overflow-y-auto p-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-lg font-semibold">{title}</h2>
            <Button variant="ghost" aria-label="Close" onClick={onClose}>✕</Button>
          </div>
          {children}
        </div>
      ) : null}
    </dialog>
  );
};
