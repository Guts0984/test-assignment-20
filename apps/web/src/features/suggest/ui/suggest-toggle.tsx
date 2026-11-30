'use client';

import { Button } from '@/shared/ui';

export const SuggestToggle = ({ on, onChange, disabled }: { on: boolean; onChange: (on: boolean) => void; disabled?: boolean }) => (
  <Button variant={on ? 'primary' : 'secondary'} aria-pressed={on} disabled={disabled} onClick={() => onChange(!on)} title="Your edits become suggestions that others can accept or reject">
    {on ? 'Suggesting' : 'Editing'}
  </Button>
);
