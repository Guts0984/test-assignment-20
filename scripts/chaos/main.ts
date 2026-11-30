import pg from 'pg';
import { parseArgs } from './args';
import { attack, type Attack } from './attacks';
import { applyFault, healAll, healFault } from './faults';
import { act, decideSome, setup } from './scenario';
import { ATTACK_KINDS, buildSchedule, FAULT_KINDS } from './schedule';
import { verify } from './verify';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, Math.max(0, ms)));
const say = (m: string): void => void process.stdout.write(`${new Date().toISOString().slice(11, 19)} ${m}\n`);

const main = async (): Promise<number> => {
  const args = parseArgs(process.argv.slice(2), process.env);
  const schedule = buildSchedule(args.seed, args.durationSec, args.clients);
  const pool = new pg.Pool({ connectionString: args.databaseUrl, max: 3 });
  say(`chaos seed=${args.seed} duration=${args.durationSec}s clients=${args.clients} base=${args.base} schedule=${schedule.hash} (${schedule.steps.length} steps, ${schedule.faults.length} faults)`);
  await healAll(args.project);
  const scene = await setup(args.base, pool, args.clients, schedule);
  const start = Date.now();
  const applied = new Map<string, number>(FAULT_KINDS.map((k) => [k, 0]));
  const errors: string[] = [];
  const attacks: Attack[] = [];
  const running: Promise<void>[] = [];
  const done: Record<string, number> = {};
  let decided = 0;

  const faults = (async () => {
    for (const f of schedule.faults) {
      await sleep(start + f.at - Date.now());
      say(`fault: ${f.kind} (${f.service})`);
      try {
        await applyFault(args.project, f);
        applied.set(f.kind, (applied.get(f.kind) ?? 0) + 1);
        await sleep(f.holdMs);
        await healFault(args.project, f);
      } catch (e) {
        errors.push(`${f.kind} ${f.service}: ${e instanceof Error ? e.message.slice(0, 160) : String(e)}`);
        await healAll(args.project);
      }
    }
  })();

  for (const { at, client, action } of schedule.steps) {
    await sleep(start + at - Date.now());
    done[action.kind] = (done[action.kind] ?? 0) + 1;
    if (action.kind === 'attack') running.push(attack(scene, action.attack, action.marker).then((a) => void attacks.push(a)));
    // a fault may interrupt the request: then nothing was decided, which is fine
    else if (action.kind === 'decide') running.push(decideSome(scene.world.owner.client, scene.world.pageId, action.accept).then((n) => void (decided += n), () => undefined));
    else act(scene, client, action);
  }
  await faults;
  await healAll(args.project);
  await Promise.all(running);
  say('faults are over; every attack once more on the healthy system, then the checks');
  for (const [i, kind] of ATTACK_KINDS.entries()) attacks.push(await attack(scene, kind, `FORBIDDENEND${i}X`));

  const verdict = await verify(scene, pool, attacks);
  const out = [...verdict.lines, ...FAULT_KINDS.map((k) => `${(applied.get(k) ?? 0) > 0 ? 'PASS' : 'FAIL'}  fault "${k}" took effect ${applied.get(k)} times`), ...errors.map((e) => `FAIL  fault failed: ${e}`)];
  if (decided === 0) out.push('FAIL  no suggestion was ever decided');
  say(`actions: ${JSON.stringify(done)}; suggestions decided: ${decided}`);
  out.forEach(say);
  scene.peers.forEach((p) => p.close());
  await pool.end();
  const ok = verdict.ok && out.every((l) => l.startsWith('PASS'));
  say(ok ? 'CHAOS PASSED' : 'CHAOS FAILED');
  return ok ? 0 : 1;
};

main().then((code) => process.exit(code), (e: unknown) => {
  process.stderr.write(`chaos crashed: ${e instanceof Error ? e.stack : String(e)}\n`);
  process.exit(2);
});
