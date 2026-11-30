# CLAUDE.md — standing rules for this repo

## Priority order (highest wins)

1. `ASSIGNMENT.md`: every requirement, no exceptions.
2. The approved `plan.md`.
3. This file.
4. Skills in `.claude/skills/` (`adversarial-testing`, `e2e-testing`).
5. Your own defaults.

If two levels conflict, follow the higher one and log the conflict in plan.md under "Deviations".

## Language

- `ASSIGNMENT.md` is the only file in Russian.
- Everything else is in English: README, plan.md, `docs/`, code, comments, commit messages, test names, error messages, error codes, UI text, seed content and the email templates.
- One exception: where `ASSIGNMENT.md` gives an exact identifier or name, use it exactly. Examples are the state names (`pending`, `sent`, `acked`, `rejected`, `open`, `accepted`, `resolved`, `detached`), `pnpm chaos`, `/docs` and the service names.
- Log this rule once as an assumption. It is not a deviation.

## Stack (the assignment decides it)

- **Database:** PostgreSQL 16 and Prisma. Use raw SQL for locks, constraints, fencing and full-text search. **Postgres is the source of truth.**
- **CRDT and editor:** Yjs with TipTap is the default (log it). The assignment also allows Automerge or ProseMirror.
- **Sync server:** written by us, on Socket.IO.
  - **Forbidden:** Hocuspocus, `y-websocket`'s server, Liveblocks, PartyKit, and any other ready-made sync or collaboration server.
  - **Allowed:** Yjs encoding helpers such as `y-protocols` (the sync and awareness message codecs). Log this as an assumption.
- **Redis 7:** the Socket.IO adapter, cursors and presence, limiter counters, and BullMQ. Losing Redis must not lose a single update.
- **`apps/api`:** NestJS with REST, `@nestjs/swagger` and Socket.IO through `@nestjs/websockets`. **Three copies** run behind nginx.
- **`apps/worker`:** a NestJS process running BullMQ processors. Several copies can run at once.
- **BullMQ jobs:** history compaction into snapshots, the search index, export, notifications and email.
- **`apps/web`:** Next.js 15 (App Router) and React 19, with an API client generated from OpenAPI, TanStack Query, React Hook Form, Tailwind and IndexedDB.
- **`packages/shared`:** zod schemas, access rules, update validation, mention parsing and state transitions.
- **Other services:** MinIO for images and exports, and Mailpit as the mailbox.
- **Tests:** Vitest and Playwright.

Defaults, used only where the assignment is silent (log each one as an assumption): pnpm workspaces, nginx, Mailpit, `nestjs-zod`, `unplugin-swc`, and PDF export through headless Chromium in the worker with network access off.

If the assignment forbids, replaces or omits a technology, do not use it. Remove its folder, env vars, compose service and tests, and note it under Deviations. Do its job with something the assignment allows, behind a small interface, and keep the same guarantees and tests. Leave no dead config, unused dependencies or empty folders.

## Paradigm

- **Classes only for NestJS constructs:** modules, controllers, gateways, providers, BullMQ processors, guards, interceptors, pipes and filters. Keep them thin: they wire dependencies and delegate to pure functions.
- **Everything else is functional:** no `class`, no `this`, no inheritance. Use pure functions and immutable data (`readonly`, `as const`, spread).
- **Side effects at the edges:** db, redis, sockets, queues, http, storage, clock, random and ids are injected as parameters or through factories (`createX(deps) => ({ ... })`). Never import a singleton inside a pure function.
- **Clock:** every time read goes through an injected `clock`. In tests, api and worker share one controllable clock. This covers lease length and renewal, the 10-minute and 5-minute version rules, the 30-second mention delay, the 10-minute email digest and the 30-day trash, so no test sleeps. Never call `Date.now()` or `new Date()` in domain code.
- **Errors:** expected failures are values (`Result<T, E>`). Throw only for programmer errors.
- **Exports:**
  - Named exports only.
  - No barrel files, except FSD public `index.ts` files.
  - Next.js route files and tool configs may use `export default` as thin wrappers. This is not a deviation.
- **TypeScript:** `strict`. No `any`, no unexplained `@ts-ignore`, and no non-null `!` assertions.
- **Input validation:** every external input is validated with zod at the boundary: HTTP, query strings, socket payloads, job payloads, IndexedDB records read back, and decoded CRDT updates.

## Frontend: Feature-Sliced Design (strict)

```
apps/web/app/           Next route files only — thin wrappers over src/pages
apps/web/pages/README.md  empty, keeps Next from treating src/pages as Pages Router
apps/web/src/
  app/        providers (Query, socket, sync engine, editor), global styles
  pages/      route-level composition (page tree, document, history, search, admin, login)
  widgets/    editor, page tree, comments sidebar, history panel, presence bar, admin tables
  features/   edit, suggest, accept/reject, comment, share, protect section, restore version, export, search
  entities/   user, team, page, document, suggestion, comment-thread, version
  shared/     ui kit, generated api client, IndexedDB wrapper, socket client, lib, config. No business logic.
```

- A layer imports only from layers below it. Slices on the same layer never import each other. Each slice is imported only through its `index.ts`.
- Lint enforces this (`steiger` or `eslint-plugin-boundaries`), and a violation fails lint.
- Components are functions with hooks. Rules live in `model/`, in `lib/` or in `packages/shared`.

### Editor-specific frontend rules

- **One local store.** IndexedDB holds each open document's Yjs state and the outbox of unacknowledged updates, each with its `clientUpdateId`. An update is written there before it is sent, so it survives a reload and is resent with the same id.
- **Honest save indicator.**
  - The indicator is derived only from server acks.
  - The update states are `pending → sent → acked | rejected`, following the shared state machine.
  - It shows "Saved" only when the outbox is empty.
- **Rejected updates** are shown to the author as rejected. Their effect is rolled back locally from the server state.
- **Undo** uses a per-tab undo manager that tracks only this tab's origin.
- **The URL is state.** The open page, the compared versions, the open comment thread and the search query live in the URL, and reload and Back restore them.
- **Mobile first.** Everything works at a 375 px width.
- **Forms** use React Hook Form with zod resolvers. Errors show next to each field and are mapped from the shared error `code`s.
- **User text** (document content, names, comments, link marks) renders as text or through the editor schema. Never use `dangerouslySetInnerHTML`. Strip `javascript:` and similar links. Links get `rel="noopener noreferrer"`.
- **Test hooks.** A test-only `window.__testHooks` exposes `docJSON()`, `outboxSize()`, `syncState()` and `leaseEpochSeen()`. It is enabled only when `NEXT_PUBLIC_TEST_HOOKS=1`, and it is never in the production build.

## Backend structure

```
apps/api/src/
  config/env.ts          zod-parsed env, the only reader of process.env
  main.ts, app.module.ts
  modules/<domain>/      auth, teams, pages, trash, acl, public-links, sync, leases,
                         presence, suggestions, comments, versions, search, export,
                         files, notifications, limits, admin
    <domain>.module|controller|gateway|service.ts   thin Nest classes
    domain/              pure logic, no framework imports
    dto/                 nestjs-zod DTOs from packages/shared schemas
    repo/                data access (Prisma + raw SQL)
    *.spec.ts            tests next to code
  common/                http+ws guards, error filter, interceptors, pipes, clock
  infra/                 prisma, redis, socket.io adapter, bullmq, storage, mail
apps/worker/src/
  config/env.ts
  jobs/<job>/            compaction, search-index, export, mention-notify, email-digest,
                         trash-purge, outbox-reconciler
    <job>.processor.ts   thin
    domain/  repo/
  infra/
```

Keep one responsibility per folder. A file stays under about 200 lines. Domain code is testable without Nest, the db or Redis.

## Repo layout

The repo contains:

- `apps/{api,worker,web}` and `packages/shared`;
- `scripts/chaos` (`pnpm chaos`), `scripts/perf` and `scripts/ci-watch.sh`;
- `infra/{nginx,db}`, `docker-compose.yml`, `.env.example` and `docs/`;
- `plan.md`, `CLAUDE.md` and `ASSIGNMENT.md`.

`packages/shared` holds every rule that more than one app needs, with no IO and no framework code:

- the zod schemas, including the single error schema and the socket payloads;
- rule constants and the env-backed limit names;
- the access rules (role × action × protected-section × direct-edit ban);
- **update validation**: given a document state and a decoded update, which ranges and blocks it touches, and whether the author may touch them;
- mention parsing;
- the state machines for updates, suggestions, comment threads and leases.

## Data rules

- **Postgres is the only truth.**
  - Redis holds disposable state only: the adapter, presence and cursors, limiter counters and BullMQ queues.
  - `FLUSHALL` must lose no update, ack, suggestion decision, comment, ACL change or pending job.
- **The update log.** Store updates in `doc_updates(doc_id, seq, client_id, client_update_id, author_id, yjs_client_id, lease_epoch, payload bytea, created_at)`.
  - `UNIQUE (doc_id, seq)` and `UNIQUE (doc_id, client_id, client_update_id)`.
  - `seq` comes from a per-document counter row updated in the same transaction. Never use a `SEQUENCE`, because it leaves gaps.
  - A repeated `(client_id, client_update_id)` returns the original ack and writes nothing.
  - An update that the stored state vector already fully covers writes nothing.
- **Ack after commit only.** The client gets `acked(seq)` only after the transaction commits.
- **Lease with a fencing token.**
  - Store the lease in `doc_leases(doc_id, holder, epoch, expires_at)`.
  - **Take over:** `UPDATE doc_leases SET holder=$me, epoch=epoch+1, expires_at=$now+ttl WHERE doc_id=$1 AND expires_at < $now RETURNING epoch`.
  - **Every write transaction:** first lock the lease row (`SELECT ... FOR UPDATE`) and check `holder=$me AND epoch=$myEpoch`, then insert.
  - A copy that was paused and wakes up carries an old epoch. Its write fails inside Postgres, whatever its own clock says.
  - Renewal runs at `ttl/3`. A copy that fails to renew stops accepting updates for that document before `expires_at`.
  - Non-owner copies forward updates to the owner through the Redis adapter. If Redis is down, they fall back to a Postgres-routed write path with the same fence.
  - Takeover must be possible in under 5 seconds.
- **Authorship is server-bound.**
  - A Yjs `clientID` is registered to `(user, tab)` in `doc_clients(doc_id, yjs_client_id UNIQUE, user_id, tab_id)`.
  - An update that contains items under a `clientID` not registered to the sender is rejected. Otherwise authorship could be forged.
  - Use `gc: false` (or keep the delete set) so that authorship survives compaction.
- **Update validation runs on the server, on the decoded content.**
  - Apply the update to a scratch copy of the owner's in-memory document. Compute the touched blocks and ranges (inserts, deletes, formatting and attribute changes) and check them against the role, the protected sections and the direct-edit ban.
  - Do this check in the write transaction, together with an `acl_version` check.
  - Any violation rejects the whole update. Later updates from that client that depend on it are rejected too. The client rebuilds from server state and keeps its allowed local intents in the outbox.
  - Document this in the README.
- **Revocation.**
  - The ACL change bumps `acl_version` in the same transaction.
  - Before the REST response returns, the gateway makes the user's sockets leave the document room on all three copies (adapter `socketsLeave` or `disconnectSockets`).
  - Every write checks `acl_version` under lock, so a concurrent update is applied for everyone or for no one.
- **Suggestions.**
  - Suggestions are CRDT marks or attributes carrying `suggestion_id` and author, plus a row `suggestions(id, doc_id, author_id, state)`.
  - Decide with `UPDATE suggestions SET state=$s WHERE id=$1 AND state='open' RETURNING`. The losing request gets a stable conflict code.
  - Accepting removes the suggestion mark. It never re-inserts the text, so the suggester stays the author. Edits made to the suggested text belong to the suggestion.
- **Comments.**
  - A thread is anchored with Yjs relative positions.
  - It moves to `detached` when its whole range is deleted, through a job or on write.
  - It is re-attached when a restored version brings the range back.
- **History and versions.**
  - The worker compacts the update log into `snapshots(doc_id, up_to_seq, state bytea)`. The log is never rewritten.
  - A version is created after 10 minutes of edits or 5 minutes of quiet, on the injected clock.
  - Restoring a version writes a new update.
  - Invariant: snapshot plus tail equals a full replay, including authorship.
- **Transactional outbox.**
  - Jobs are written to `outbox` in the same transaction as the change: compaction, search index, export, mention notification and email digest.
  - The reconciler enqueues pending rows. The BullMQ `jobId` is the outbox id. After Redis loss it re-enqueues, and there are no duplicates.
- **Mentions.**
  - A mention creates an outbox row with `run_after = now + 30s`. At run time the job checks that the mention still exists and that the recipient still has access.
  - `UNIQUE (doc_id, mention_id, recipient_id)` on notifications.
  - Email digests use `UNIQUE (recipient_id, doc_id, window_start)`, with at most one per 10 minutes.
- **Search** uses `tsvector` with a GIN index, filtered by ACL in the same query.
- **Trash** keeps pages for 30 days, on the injected clock. A purge job deletes them.
- Any state change Prisma cannot make safe uses raw SQL with explicit locks or constraints. Every state change is idempotent.
- **Seed.**
  - The seed is deterministic, with a fixed random seed: 3 teams, 12 users, 42 pages (reduced from 5/50/300 by the user's explicit permission, plan.md DV-13), history, comments, suggestions, protected sections and versions.
  - It runs only when the db is empty and is fast (`COPY` or batched inserts).
  - **Tests never use the seed** (see Testing).

## Environment

- `.env.example` lists every variable with a comment and a safe placeholder, and it is committed. `.env` is gitignored.
- `cp .env.example .env && docker compose up --build` works with no other steps.
- Each app has its own `src/config/env.ts`:
  - It parses `process.env` with zod (`safeParse`), prints a readable error and exits on failure.
  - Only non-sensitive variables get defaults. Secrets are required.
  - It exports one frozen, typed `env` object.
  - For web, server-only and `NEXT_PUBLIC_*` variables are validated separately.
- Nothing else reads `process.env`.
- Every limit is an env variable:
  - updates per second per user, update size, login, registration and invitations;
  - lease TTL and renewal;
  - the optional per-IP limits.
- Document the env profiles: `default`, `test` (loose limits, so acceptance scenarios never trip them) and `limiter` (strict, for the limiter tests).

## Security baseline

- Passwords use argon2id. Access tokens are short-lived, with rotating refresh tokens and family revocation on reuse. The socket handshake checks the same rules and the origin.
- Errors:
  - Generic auth errors, so accounts cannot be enumerated.
  - One shared error schema with a stable `code`, declared on every endpoint in OpenAPI.
  - Never a bare 500, a stack trace, SQL or a Prisma message.
- Requests: parameterized SQL only, body-size and content-type limits at nginx and in the api, helmet headers, and a CORS allowlist from env.
- **Files and exports.**
  - They are served only through short-lived signed links, with access checked both when the link is issued and when it is served.
  - They are sent with `Content-Disposition: attachment` (or a safe image type) and `nosniff`.
  - The PDF renderer has the network off. It loads images only from our MinIO and never from arbitrary URLs, which prevents SSRF.
- **Required rate limits** (all in `.env`): updates per second per user, update size, login, registration and invitations. They are counted across all three copies with atomic Redis operations.
- **Optional hardening (keep it):** per-IP limits on login, registration, password reset, upload, search, export and socket handshakes. The rules:
  - Key on the real client IP. Only nginx's `X-Forwarded-For` is trusted, and a direct hit on an `api` copy ignores the header.
  - Key on the account too where relevant, designed so that an attacker cannot lock a victim out.
  - Never throttle editing, sync or realtime by IP in a way that would trip acceptance: 20 editors, chaos clients and the perf script all come from one machine.
  - Document fail-open or fail-closed behaviour when Redis is down. Losing Redis only resets the counters.
- Never log secrets, tokens, passwords, signed links or document text.

## Testing

Tests exist to find bugs, and a test that cannot fail is worthless. Follow `.claude/skills/adversarial-testing/SKILL.md` for server tests and `.claude/skills/e2e-testing/SKILL.md` for Playwright.

### Tiers (separate scripts, separate budgets)

| Script | What | Runs | Budget |
| --- | --- | --- | --- |
| `pnpm test:unit` | pure functions in `packages/shared` and `domain/`, property tests | every commit | < 30 s |
| `pnpm test:int` | one Nest app + real Postgres + Redis + BullMQ | every commit | < 3 min |
| `pnpm test:adv` | 3 `api` child processes + worker(s) on ephemeral ports; real malicious clients; invariants 1–12 | every commit | < 5 min |
| `pnpm test:e2e` | Playwright against the compose stack (`-p docs-e2e`) | every commit once web exists | < 8 min |
| `pnpm test:stress` | same invariant tests with `STRESS_ITERATIONS=20`, `pnpm chaos` × 1 seed × 2 min (reduced by the user's explicit permission, see plan.md DV-13), compose-level `docker pause`/`kill -9` | finish line, manual | — |

Iteration counts come from `STRESS_ITERATIONS`. The default is 3 for every-commit runs and 20 for stress. The same test code runs in both.

### Test data pool: small, isolated, self-cleaning

- **Never the seed, never the dev db.** `test/env.ts` refuses to start unless the database name ends in `_test` and the Redis key prefix starts with `test:`.
- **Database per Vitest worker.**
  - `globalSetup` migrates one `app_test_template` database once.
  - Each worker gets `CREATE DATABASE app_test_<runId>_<worker> TEMPLATE app_test_template` (milliseconds).
  - `globalTeardown` drops them all. A crashed run is cleaned up by the next run, which drops any `app_test_*` older than one hour.
- **Tiny fixtures.** `makeTeam()`, `makeUser()`, `makePage()` and `makeDoc(text)` go through repo functions or the API. Each test creates only the 2–3 users and 1–2 pages it needs. Names carry a unique suffix, so tests run in parallel.
- **Redis.** Each worker gets its own key prefix and BullMQ prefix (`test:<runId>:<worker>:`), and teardown deletes that prefix. Tests that need `FLUSHALL` run against a dedicated `redis-chaos` instance on its own port, never the shared one.
- **MinIO** uses bucket `test-<runId>`, removed at teardown. **Mailpit** is queried by unique recipient and never wiped globally.
- **e2e and stress** use their own compose project (`-p docs-e2e`, `-p docs-stress`) with Postgres on `tmpfs`, and they are torn down with `down -v` after the run.
- **Perf** is the only consumer of the full seed, in a separate `app_perf` database.

### Rules

- No `.skip` or `.only`, and no sleeps. Poll with a timeout, or advance the injected clock.
- Every concurrency, chaos and sync test ends with `assertInvariants()` (defined in the skill).
- Mutation check: disable a protection, confirm its test fails, then restore. The list is in the skill.
- When a test finds a bug: keep the test, fix the code, and add a row to `docs/BUGS_FOUND.md`.

## CI

`.github/workflows/ci.yml` exists from the first commit. It runs on `push` to `dev` and `main`, with `concurrency: { group: ci-${{ github.ref }}, cancel-in-progress: true }`.

Jobs:

1. **Install and static checks.** A frozen lockfile install, then typecheck, lint (including the FSD boundaries), then regenerate the OpenAPI client and run `git diff --exit-code`.
2. **Unit and integration tests** on `ubuntu-latest`, with Postgres 16 and Redis 7 as services: `test:unit`, `test:int` and `test:adv`.
3. **macOS** on `macos-latest`, with `brew services` Postgres 16 and Redis 7: `test:unit` and `test:int`.
   - GitHub macOS runners have no Docker. Log this as an assumption.
   - Compose-on-macOS is verified locally and recorded in plan.md.
4. **Build.**
5. **Compose**, once the stack exists: `docker compose up --build --wait`, a smoke test through nginx, then `test:e2e` with traces uploaded on failure.

The full-seed performance run and `test:stress` are too heavy for every commit. They run at the finish line, and their numbers are recorded in plan.md and the README. Log this as an assumption.

## Git and the CI loop

- Work on branch `dev`. `main` only ever receives commits that are green in CI, by fast-forward. Never force-push `main`.
- Commit only complete blocks from the commit plan. Use Conventional Commits whose body lists what the block contains and what its tests prove.
- Before every commit, run typecheck, lint, unit, int, adv and build locally. The tree contains only that block.
- Never commit `.env`, secrets, `node_modules`, seed dumps or test artifacts.
- At the start of Phase 1, check `git remote -v` and `gh auth status`. A missing remote or missing auth is a true blocker: stop and say so.

### `scripts/ci-watch.sh` (create in commit 1)

```bash
#!/usr/bin/env bash
# usage: scripts/ci-watch.sh <sha>   exit 0 = green, 1 = red, 2 = no run found
set -euo pipefail
sha="$1"; id=""
for _ in $(seq 1 60); do
  id=$(gh run list --commit "$sha" --workflow ci.yml --json databaseId -q '.[0].databaseId' 2>/dev/null || true)
  [ -n "$id" ] && break; sleep 5
done
[ -n "$id" ] || { echo "CI: no run for $sha"; exit 2; }
if gh run watch "$id" --exit-status --interval 20 >/dev/null 2>&1; then
  echo "CI GREEN $sha run=$id"; exit 0
fi
echo "CI RED $sha run=$id"; gh run view "$id" --log-failed | tail -n 300; exit 1
```

### Loop after each commit (do not wait for CI in the foreground)

1. Run `git push origin dev`.
2. Start `scripts/ci-watch.sh $(git rev-parse HEAD)` with the Bash tool's `run_in_background: true`. Move on to the next block right away. You will be notified when it exits.
3. **Green:** `git push origin <sha>:main`. That is a fast-forward only. If it is rejected, `main` has diverged: stop and report.
4. **Red:**
   1. Read the failed log.
   2. Run `git stash push --include-untracked` to park the next block's work in progress.
   3. Fix the problem and rerun the local checks.
   4. Run `git commit --fixup=<red sha>`, then `GIT_SEQUENCE_EDITOR=: git rebase -i --autosquash origin/main`.
   5. Run `git push --force-with-lease origin dev`, then `git stash pop`.
   6. Start the background watcher again on the new HEAD.

   Each block still lands as one clean commit.
5. Keep at most one unverified commit. You may build the next block in the working tree while CI runs. If it is ready before the notification arrives, that is the only time you wait.
6. Never mark a block done in plan.md until its commit is on `main`.

## Working rules

- Run it. Never claim something works without executing it and reading the output.
- After the plan is approved, do not ask questions. Decide, log the decision in plan.md "Assumptions", and continue. Stop only for a true blocker.
- Do not stop after a commit. Update the plan.md checklist and continue until the finish line.
- Do not skip, stub or leave TODOs for any requirement. No `console.log`, commented-out code or dead files.
- plan.md is the memory of this job: keep it current.
- Every decision logged in "Assumptions" ends up in the README's decisions section.
- The README contains every section the assignment lists, and it matches actual behaviour:
  - how to run and test, and the demo logins;
  - the sync protocol: what the client sends, what the server sends, when an ack happens, and how a reconnecting client catches up;
  - document ownership: the lease, renewal, takeover, and why a copy that lost the lease cannot write;
  - how the server validates update content, and why an update cannot be smuggled past it;
  - suggestions, own-undo and authorship on top of the CRDT;
  - update-history storage, and why compaction loses nothing;
  - the background jobs: when each is queued, retries, dedup, and recovery after Redis loss;
  - the state tables for updates, suggestions, comment threads and leases (from, to, trigger);
  - db indexes and constraints;
  - the decisions made.
