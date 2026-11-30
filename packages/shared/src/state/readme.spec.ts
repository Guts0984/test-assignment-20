import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { leaseMachine, suggestionMachine, threadMachine, updateMachine } from './machines';

const readme = readFileSync(new URL('../../../../README.md', import.meta.url), 'utf8');

describe('README state tables', () => {
  it.each([updateMachine, suggestionMachine, threadMachine, leaseMachine])('lists every transition of $name', (m) => {
    for (const t of m.transitions) expect(readme).toContain(`| \`${t.from}\` | \`${t.to}\` | ${t.trigger} |`);
  });

  it('lists no transition that does not exist', () => {
    const section = readme.slice(readme.indexOf('## State tables'), readme.indexOf('## Database'));
    const rows = section.split('\n').filter((l) => l.startsWith('| `')).length;
    expect(rows).toBe([updateMachine, suggestionMachine, threadMachine, leaseMachine].reduce((n, m) => n + m.transitions.length, 0));
  });
});
