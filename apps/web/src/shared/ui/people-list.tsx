import type { Person } from '../lib/mentions';
import { cn } from '../lib/cn';

/** People to choose from while typing. Pressing one must not move the focus out of the text. */
export const PeopleList = ({ people, index, onPick }: { people: readonly Person[]; index: number; onPick: (p: Person) => void }) => (
  <ul role="listbox" aria-label="People to mention" className="flex max-h-60 flex-col overflow-y-auto rounded-md border border-line bg-surface py-1 shadow-lg">
    {people.map((p, i) => (
      <li
        key={p.userId}
        role="option"
        aria-selected={i === index}
        onMouseDown={(e) => {
          e.preventDefault();
          onPick(p);
        }}
        className={cn('min-h-10 cursor-pointer truncate px-3 py-2 text-sm', i === index && 'bg-canvas font-medium')}
      >
        {p.name}
      </li>
    ))}
  </ul>
);
