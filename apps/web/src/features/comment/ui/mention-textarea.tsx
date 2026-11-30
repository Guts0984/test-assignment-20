'use client';

import { useRef, useState } from 'react';
import { matchPeople, mentionQuery, type Person } from '@/shared/lib';
import { PeopleList } from '@/shared/ui';

export type CommentDraft = { readonly text: string; readonly picked: readonly Person[] };
export const EMPTY_DRAFT: CommentDraft = { text: '', picked: [] };

type Props = { label: string; placeholder?: string; rows: number; autoFocus?: boolean; people: readonly Person[]; value: CommentDraft; onChange: (d: CommentDraft) => void };

/** A comment field where typing "@" offers people to mention. The text shows names; `toMentionTokens` turns the picked ones into ids when it is sent. */
export const MentionTextarea = ({ label, placeholder, rows, autoFocus, people, value, onChange }: Props) => {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [caret, setCaret] = useState<number>();
  const [index, setIndex] = useState(0);
  const [dismissed, setDismissed] = useState<number>();
  const q = caret === undefined ? undefined : mentionQuery(value.text.slice(0, caret));
  const start = q && caret !== undefined ? caret - q.length : undefined;
  const found = q && start !== dismissed ? matchPeople(people, q.query) : [];
  const shown = Math.min(index, Math.max(0, found.length - 1));

  const pick = (p: Person): void => {
    if (start === undefined || caret === undefined) return;
    const text = `${value.text.slice(0, start)}@${p.name} ${value.text.slice(caret)}`;
    const at = start + p.name.length + 2;
    onChange({ text, picked: [...value.picked.filter((x) => x.userId !== p.userId), p] });
    setCaret(undefined);
    setIndex(0);
    requestAnimationFrame(() => ref.current?.setSelectionRange(at, at));
  };

  return (
    <div className="flex flex-col gap-1">
      <textarea
        ref={ref}
        autoFocus={autoFocus}
        aria-label={label}
        placeholder={placeholder}
        rows={rows}
        maxLength={4000}
        value={value.text}
        className="rounded-md border border-line bg-surface p-2 text-base"
        onChange={(e) => {
          onChange({ ...value, text: e.target.value });
          setCaret(e.target.selectionStart);
        }}
        onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
        onBlur={() => setCaret(undefined)}
        onKeyDown={(e) => {
          const person = found[shown];
          if (!person || e.nativeEvent.isComposing) return;
          if (e.key === 'ArrowDown') setIndex((shown + 1) % found.length);
          else if (e.key === 'ArrowUp') setIndex((shown + found.length - 1) % found.length);
          else if (e.key === 'Enter' || e.key === 'Tab') pick(person);
          else if (e.key === 'Escape') setDismissed(start);
          else return;
          e.preventDefault();
          e.stopPropagation();
        }}
      />
      {found.length > 0 ? <PeopleList people={found} index={shown} onPick={pick} /> : null}
    </div>
  );
};
