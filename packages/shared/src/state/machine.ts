import { err, ok, type Result } from '../result/result';

export type Transition<S extends string, E extends string> = {
  readonly from: S;
  readonly event: E;
  readonly to: S;
  readonly trigger: string;
};

export type Machine<S extends string, E extends string> = {
  readonly name: string;
  readonly states: readonly S[];
  readonly initial: S;
  readonly transitions: readonly Transition<S, E>[];
};

export type IllegalTransition<S extends string, E extends string> = {
  readonly code: 'ILLEGAL_TRANSITION';
  readonly from: S;
  readonly event: E;
};

export const defineMachine = <S extends string, E extends string>(m: Machine<S, E>): Machine<S, E> => m;

export const step = <S extends string, E extends string>(
  m: Machine<S, E>,
  from: S,
  event: E,
): Result<S, IllegalTransition<S, E>> => {
  const t = m.transitions.find((x) => x.from === from && x.event === event);
  return t ? ok(t.to) : err({ code: 'ILLEGAL_TRANSITION', from, event });
};

export const isTerminal = <S extends string, E extends string>(m: Machine<S, E>, s: S): boolean =>
  !m.transitions.some((t) => t.from === s);

/** Markdown table for the README; generated so the docs cannot drift from the code. */
export const renderTransitionTable = <S extends string, E extends string>(m: Machine<S, E>): string => {
  const rows = m.transitions.map((t) => `| \`${t.from}\` | \`${t.to}\` | \`${t.event}\` | ${t.trigger} |`);
  return ['| From | To | Event | Trigger |', '| --- | --- | --- | --- |', ...rows].join('\n');
};
