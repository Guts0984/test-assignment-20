import { createHash } from 'node:crypto';
import { lcg, type Rng } from './rng';

export const FAULT_KINDS = ['kill -9', 'pause', 'restart worker', 'redis FLUSHALL'] as const;
export const ATTACK_KINDS = ['viewer', 'commenter', 'protected section', 'mixed update', 'direct edit under ban', 'forged client id', 'revoked user'] as const;
export type FaultKind = (typeof FAULT_KINDS)[number];
export type AttackKind = (typeof ATTACK_KINDS)[number];

export type Action =
  | { readonly kind: 'type'; readonly pos: number; readonly text: string }
  | { readonly kind: 'delete'; readonly pos: number; readonly count: number }
  | { readonly kind: 'format'; readonly pos: number; readonly count: number }
  | { readonly kind: 'undo' }
  | { readonly kind: 'suggest'; readonly pos: number; readonly sid: string }
  | { readonly kind: 'offline'; readonly forMs: number }
  | { readonly kind: 'drop' }
  | { readonly kind: 'decide'; readonly accept: boolean }
  | { readonly kind: 'attack'; readonly attack: AttackKind; readonly marker: string };

export type Step = { readonly at: number; readonly client: number; readonly action: Action };
export type Fault = { readonly at: number; readonly kind: FaultKind; readonly service: string; readonly holdMs: number };
export type Schedule = { readonly steps: readonly Step[]; readonly faults: readonly Fault[]; readonly tabIds: readonly string[]; readonly hash: string };

const LETTERS = 'abcdefghijklmnopqrstuvwxyz';

const editing = (rng: Rng): Action => {
  const roll = rng.next();
  if (roll < 0.38) return { kind: 'type', pos: rng.int(60), text: LETTERS[rng.int(26)] ?? 'x' };
  if (roll < 0.52) return { kind: 'delete', pos: rng.int(60), count: 1 + rng.int(3) };
  if (roll < 0.62) return { kind: 'format', pos: rng.int(40), count: 1 + rng.int(5) };
  if (roll < 0.72) return { kind: 'undo' };
  if (roll < 0.84) return { kind: 'suggest', pos: rng.int(60), sid: rng.uuid() };
  if (roll < 0.9) return { kind: 'decide', accept: rng.chance(0.6) };
  if (roll < 0.96) return { kind: 'offline', forMs: 500 + rng.int(2500) };
  return { kind: 'drop' };
};

const faultsOf = (rng: Rng, durationMs: number): Fault[] => {
  const out: Fault[] = [];
  let round: FaultKind[] = [];
  for (let at = 3000; at < durationMs - 6000; ) {
    if (round.length === 0) round = rng.shuffle(FAULT_KINDS); // every kind comes up before any repeats
    const kind = round.shift() as FaultKind;
    const holdMs = kind === 'kill -9' || kind === 'pause' ? 4000 + rng.int(3000) : 0;
    const service = kind === 'kill -9' || kind === 'pause' ? `api${1 + rng.int(3)}` : kind === 'restart worker' ? 'worker' : 'redis';
    out.push({ at, kind, service, holdMs });
    at += holdMs + 2500 + rng.int(2500);
  }
  return out;
};

/** Everything that will happen, computed before anything does. It depends on the seed, the duration and the number of clients only. */
export const buildSchedule = (seed: number, durationSec: number, clients: number): Schedule => {
  const rng = lcg(seed);
  const durationMs = durationSec * 1000;
  const steps: Step[] = [];
  for (let at = 0; at < durationMs; at += 40 + rng.int(60)) steps.push({ at, client: rng.int(clients), action: editing(rng) });
  let attacks: AttackKind[] = [];
  for (let at = 2000; at < durationMs; at += 2500 + rng.int(1500)) {
    if (attacks.length === 0) attacks = rng.shuffle(ATTACK_KINDS.filter((k) => k !== 'revoked user')); // that one needs a user of its own: it runs once, at the end
    steps.push({ at, client: 0, action: { kind: 'attack', attack: attacks.shift() as AttackKind, marker: `FORBIDDEN${rng.int(1e9)}X` } });
  }
  const plan = { steps: steps.sort((a, b) => a.at - b.at), faults: faultsOf(lcg(seed * 7919 + 1), durationMs), tabIds: Array.from({ length: clients + 1 }, () => rng.uuid()) };
  return { ...plan, hash: createHash('sha256').update(JSON.stringify(plan)).digest('hex').slice(0, 16) };
};
