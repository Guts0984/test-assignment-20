import pg from 'pg';
import { parseArgs } from './args';
import { faultsFor, healAll } from './faults';
import { act, attack, decideSome, setup } from './scenario';
import { verify } from './verify';
import { lcg } from './rng';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const say = (m: string): void => void process.stdout.write(`${new Date().toISOString().slice(11, 19)} ${m}\n`);

const main = async (): Promise<number> => {
  const args = parseArgs(process.argv.slice(2), process.env);
  const rng = lcg(args.seed);
  const faultRng = lcg(args.seed * 7919);
  const pool = new pg.Pool({ connectionString: args.databaseUrl, max: 3 });
  say(`chaos seed=${args.seed} duration=${args.durationSec}s clients=${args.clients} base=${args.base}`);
  await healAll(args.project);
  const scene = await setup(args.base, pool, args.clients);
  const faults = faultsFor(args.project);
  const end = Date.now() + args.durationSec * 1000;
  let running = true;
  let faultCount = 0;

  const faultLoop = (async () => {
    await sleep(3000);
    while (running) {
      const f = faults[faultRng.int(faults.length)];
      if (f) {
        say(`fault: ${f.name}`);
        await f.apply().catch((e: unknown) => say(`  (fault failed: ${String(e).slice(0, 80)})`));
        faultCount += 1;
        await sleep(2000 + faultRng.int(4000));
        await f.heal().catch(() => undefined);
      }
      await sleep(2000 + faultRng.int(5000));
    }
  })();

  let n = 0;
  while (Date.now() < end) {
    const i = rng.int(scene.peers.length);
    const peer = scene.peers[i];
    if (peer) act(peer, rng, scene.users[i % scene.users.length]?.id ?? '');
    if (rng.chance(0.04)) await decideSome(scene.owner, scene.world.pageId, rng).catch(() => undefined);
    if (rng.chance(0.03)) await attack(scene, args.base, n++);
    await sleep(40 + rng.int(60));
  }
  running = false;
  await faultLoop;
  say(`faults injected: ${faultCount}; healing everything and verifying`);
  await healAll(args.project);
  await sleep(4000);
  const verdict = await verify(scene, pool);
  verdict.lines.forEach(say);
  scene.peers.forEach((p) => p.close());
  await pool.end();
  say(verdict.ok ? 'CHAOS PASSED' : 'CHAOS FAILED');
  return verdict.ok ? 0 : 1;
};

main().then((code) => process.exit(code), (e: unknown) => {
  process.stderr.write(`chaos crashed: ${e instanceof Error ? e.stack : String(e)}\n`);
  process.exit(2);
});
