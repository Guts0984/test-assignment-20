import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { isTerminal, renderTransitionTable, step, type Machine } from './machine';
import { leaseMachine, suggestionMachine, threadMachine, updateMachine } from './machines';

const all = [updateMachine, suggestionMachine, threadMachine, leaseMachine] as unknown as readonly Machine<string, string>[];

describe('state machines', () => {
  it.each(all.map((m) => [m.name, m] as const))('%s: every transition uses declared states and is unique', (_n, m) => {
    for (const t of m.transitions) {
      expect(m.states).toContain(t.from);
      expect(m.states).toContain(t.to);
    }
    const keys = m.transitions.map((t) => `${t.from}|${t.event}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(m.states).toContain(m.initial);
  });

  it.each(all.map((m) => [m.name, m] as const))('%s: every state is reachable from the initial state', (_n, m) => {
    const seen = new Set<string>([m.initial]);
    for (let changed = true; changed; ) {
      changed = false;
      for (const t of m.transitions) if (seen.has(t.from) && !seen.has(t.to)) {
          seen.add(t.to);
          changed = true;
        }
    }
    expect([...seen].sort()).toEqual([...m.states].sort());
  });

  it('update: acked and rejected are terminal, so an ack can never be undone', () => {
    expect(isTerminal(updateMachine, 'acked')).toBe(true);
    expect(isTerminal(updateMachine, 'rejected')).toBe(true);
    expect(step(updateMachine, 'acked', 'reject').ok).toBe(false);
    expect(step(updateMachine, 'rejected', 'ack').ok).toBe(false);
  });

  it('suggestion: decided exactly once', () => {
    expect(isTerminal(suggestionMachine, 'accepted')).toBe(true);
    expect(isTerminal(suggestionMachine, 'rejected')).toBe(true);
    expect(step(suggestionMachine, 'accepted', 'reject').ok).toBe(false);
    expect(step(suggestionMachine, 'rejected', 'accept').ok).toBe(false);
  });

  it('thread: detach is reachable from open and resolved, and only reattach leaves it', () => {
    expect(step(threadMachine, 'open', 'detach')).toEqual({ ok: true, value: 'detached' });
    expect(step(threadMachine, 'resolved', 'detach')).toEqual({ ok: true, value: 'detached' });
    expect(step(threadMachine, 'detached', 'resolve').ok).toBe(false);
    expect(step(threadMachine, 'detached', 'reattach')).toEqual({ ok: true, value: 'open' });
  });

  it('lease: only an expired lease can be taken over, a healthy one cannot', () => {
    expect(step(leaseMachine, 'expired', 'takeover').ok).toBe(true);
    expect(step(leaseMachine, 'held', 'takeover').ok).toBe(false);
    expect(step(leaseMachine, 'draining', 'takeover').ok).toBe(false);
  });

  it('random event walks never leave the declared states', () => {
    for (const m of all) {
      fc.assert(
        fc.property(fc.array(fc.constantFrom(...new Set(m.transitions.map((t) => t.event))), { maxLength: 30 }), (events) => {
          let s = m.initial;
          for (const e of events) {
            const r = step(m, s, e);
            if (r.ok) s = r.value;
            expect(m.states).toContain(s);
          }
        }),
      );
    }
  });

  it('renders a markdown table with one row per transition', () => {
    const md = renderTransitionTable(suggestionMachine);
    expect(md.split('\n')).toHaveLength(2 + suggestionMachine.transitions.length);
    expect(md).toContain('| `open` | `accepted` | `accept` |');
  });
});
