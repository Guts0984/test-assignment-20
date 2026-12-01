# Collaborative documents

A Notion / Google Docs style editor: pages in a tree, real-time editing by many people, suggestions, comments,
version history, search, export. The sync server is written for this project (Socket.IO), on top of Yjs.

## Run

```bash
cp .env.example .env && docker compose up --build
```

Open <http://localhost:8080>. Migrations and the demo data are created on the first start; there are no other steps.

| What | Where |
| --- | --- |
| Application (the only entry point is nginx) | <http://localhost:8080> |
| Swagger / OpenAPI JSON | <http://localhost:8080/docs>, `/docs-json` |
| Mailbox (invitations, resets, digests) | <http://localhost:8025> |

Demo logins, password `DemoPass123!`: `admin@example.test` (service administrator, sees `/admin`), and
`user02@example.test` … `user12@example.test`.

Services: `postgres`, `redis`, `minio`, `mailpit`, `migrate` (runs once), `api1` `api2` `api3`, `worker`, `web`, `nginx`.

## Tests

Backing services for the server tests: `docker compose --profile test up -d postgres redis redis-chaos mailpit`, then `pnpm install`
and `pnpm --filter @docs/worker exec playwright-core install chromium` (PDF export).

| Command | What it runs |
| --- | --- |
| `pnpm typecheck`, `pnpm lint` | strict TypeScript; ESLint including the Feature-Sliced Design layer rules |
| `pnpm client:check` | regenerates the API client and fails if the committed one differs |
| `pnpm test:unit` | pure functions, property tests, client-side session and socket logic |
| `pnpm test:int` | one Nest application (or the worker) on real Postgres, Redis, BullMQ and Mailpit |
| `pnpm test:adv` | three real `api` processes and real workers, attacked and frozen (`SIGSTOP`) and killed; invariants 1–12 |
| `pnpm test:e2e` | the whole compose stack on its own ports (`-p docs-e2e`), Playwright, torn down afterwards |
| `pnpm test:stress` | `test:adv` with `STRESS_ITERATIONS=20` |
| `pnpm chaos --seed 1 --duration 600` | random clients and faults; brings up its own isolated stack and removes it (`--base URL --project NAME` targets a running one) |
| `pnpm perf` | latency budgets with 20 editors against a running stack |

`scripts/e2e.sh <command>` brings up the isolated test-profile stack, runs any command against it (for example `pnpm perf`
or `pnpm chaos`) and removes it. Tests never touch the demo database: every worker clones its own `app_test_*` database.
What was attacked is in `docs/SECURITY-TESTS.md` (with mutation checks); what the tests found is in `docs/BUGS_FOUND.md`.

Env profiles: `default` (`.env.example`), `test` (`docker-compose.test.yml`: loose limits, shared test clock, test hooks) and
`limiter` (strict values set by the limiter tests themselves).

## Decisions that differ from the assignment

The scope cuts were requested by the owner of the task to finish sooner; MinIO was forced from outside.

| What the assignment asks | What was delivered | Why |
| --- | --- | --- |
| Tests (and the stack) pass on Linux **and macOS** | Linux only. **There is no macOS CI job and the system was not run on macOS.** An earlier version of the server tests did pass on a macOS runner. | Dropped at the owner's request. The last macOS run had one failure (invariant 2); it was later traced to a real bug that is not specific to macOS and fixed (`docs/BUGS_FOUND.md` #20), but the fix has not been run on macOS. |
| Demo data: 5 teams, 50 users, 300 pages | 3 teams, 12 users, 42 pages from the same deterministic generator, with the same kinds of content (history, snapshots, versions, comments, suggestions in every state, protected sections, one service admin). | Reduced at the owner's request (`infra/db/src/seed/types.ts`). |
| Acceptance runs: stress loops, performance with 20 editors | **Not run.** `pnpm test:stress` and `pnpm perf` exist. The budgets (100 ms, 150 ms, 5 s) are not measured on the finished system; only takeover under 5 s is asserted by tests. | Cut at the owner's request. |
| `pnpm chaos` with 3 seeds, 10 minutes each | One run on the final version: seed 1, 60 s, 8 clients, 8 faults (each kill -9, pause, worker restart and FLUSHALL twice, all verified) and 26 forbidden edits of 7 kinds: everything passed. `pnpm chaos --seed N --duration 600` runs the full version. | Cut at the owner's request. |
| e2e | The six scenarios of the assignment plus offline, closed and duplicated tabs (11 tests); they run in the CI compose job, one at a time (workers 1: some tests stop nginx or pause an api copy, which the other tests would feel). Flake gate before the last commit: every test 10 of 10 (`--repeat-each=5` twice; the one failure of the first pass was a missing sync point, fixed and repeated 10 of 10). No e2e for the 375 px width, forms, mentions or public pages. | Cut at the owner's request. |
| MinIO for images and exports | MinIO, **built from its source** at a pinned release (`infra/docker/minio.Dockerfile`). | The official images can no longer be pulled. All storage code speaks plain S3. |

All other decisions are at the end of this file; `plan.md` has the reasons.

## Sync protocol

Everything runs over one authenticated WebSocket (Socket.IO). Every request gets an answer; messages are validated with zod on
both sides. An edit is a Yjs update (binary).

| Direction | Event | Content |
| --- | --- | --- |
| client → server | `doc:join` | `docId`, `tabId`, `lastSeq`, the author id this tab has (if any); answered with the Yjs client id registered to it, role, ban flag, lease epoch, people present and everything after `lastSeq` |
| client → server | `doc:update` | `docId`, `clientUpdateId` (uuid), `update` (or `abandoned` and only its clocks, if it is over the size limit); answered with `acked(seq)`, `rejected(code)` or `retry(after)` |
| client → server | `doc:sync` | `docId`, `fromSeq`; answered with the missing part |
| client → server | `doc:presence` | cursor as two encoded relative positions; the server adds the identity |
| server → client | `doc:updated` | one committed update with its `seq`, author and lease epoch |
| server → client | `doc:head` | the committed head, sent from a Postgres `NOTIFY` on every copy |
| server → client | `doc:presence`, `doc:left`, `doc:threads`, `doc:revoked`, `notification:new` | cursors, comment changes, access changes |

**When an ack happens.** Only after the Postgres transaction that inserted the update has committed. "Saved" in the interface
means: connected, and the outbox is empty.

**The client** (`packages/shared/src/sync-client/engine.ts`) writes every edit to IndexedDB before sending it and resends it under
the same `clientUpdateId` until it is answered. Repeats are answered from the log with the original `seq` and write nothing;
an update whose content the log already holds writes nothing either.

**Catching up.** Updates carry a gap-free `seq` per document. A client applies them strictly in order; a hole makes it ask with
`doc:sync`. On reconnect it joins with its `lastSeq` and gets one merged binary (the missing tail, or the full state if it is
too far behind), then resends its outbox. `doc:head` does not go through Redis, so a lost broadcast is still noticed.

**Rejection.** A refused update is refused whole. If its clocks are the sender's own and next in line, the server stores an empty
placeholder that keeps their position (a `server` row), so later edits of the same author, even right next to the refused text,
still find their place. An edit inside something that was refused (a block, say) is refused too, never confirmed and lost. The
answer says whether a placeholder was stored; if not (viewer, page in the trash, malformed bytes), the tab continues under a new
author id. The client rebuilds from the confirmed state plus its other unsent edits and shows the reason.

**Offline.** A page opened before can be reloaded without a network: a small service worker keeps the page shell, IndexedDB keeps
the document, its outbox and the author id. If a tab with unsent edits was closed, the next tab takes its identity over (one
holder at a time, by a browser lock) and sends them under the same ids. No token and no document text is stored anywhere else.

## Document ownership

Exactly one api copy may write to a document at a time; the others forward edits to it.

- **Lease.** `doc_leases(doc_id, holder, epoch, expires_at)`, TTL 3 s (`LEASE_TTL_MS`), renewed every second. `holder` is unique per
  process start. Taking over is a single `UPDATE … WHERE expires_at < now` that increments `epoch`.
- **Forwarding.** A copy that is not the owner sends the edit straight to the holder over an authenticated internal HTTP call
  (the address is in the lease row). Redis is not involved. If the holder does not answer, the client is told to retry, and the
  first copy to ask after the lease expires takes over.
- **Why a copy that lost the lease cannot write.** (1) Every write transaction locks the lease row and checks `holder` and `epoch`.
  (2) A trigger on `doc_updates` refuses any row whose epoch is not the current one, whatever the process believes. (3) The
  owner stops accepting edits one renewal before its lease ends, and drops everything if it notices it was frozen (its timers
  resume late). None of this depends on the frozen copy's clock being right.
- **A copy frozen inside a transaction** would keep the lease row locked. Postgres ends such a session after
  `PG_IDLE_TX_TIMEOUT_MS` (1.5 s), which frees the lock and makes sure that transaction never commits.
- **Moving a document by hand** (`/admin`): the holder finishes its queue, releases the lease reserved for the target, and the
  target acquires it under a new epoch.

## How an edit is checked

Validation runs on the owner copy, on the decoded content, inside the same queue and transaction as the write
(`packages/shared/src/validation`).

1. Size, decodability and struct count; every struct must be under a Yjs client id registered to the sender's account.
2. The update is applied to a scratch copy of the document. Every struct it brings, deleted ones included, must be of a kind that
   can stand where it was put (no plain values, embeds, sub-documents or maps). Missing dependencies, writes to any other Yjs root and unknown
   nodes, marks, attributes or links (`javascript:` and friends; images that are not an uploaded file's id) are refused.
3. The blocks and ranges it touches (inserted, deleted, formatted, attributes, moved) are compared with the sender's role, the
   protected sections and the direct-edit ban. A protection marker can only be changed by the server's own command.
4. Under the ban, every change must be a suggestion mark carrying the sender as its author; text of other people's suggestions may
   be edited. The author of a suggestion can never change, for anyone.

It cannot be smuggled past: there is one write path for all copies; the check looks at the effect on the real document and not at
what the client claims; a mixed update is refused whole; the role is read under a lock on the page row in the same transaction, so
a simultaneous revocation applies to everyone or to no one; and authors cannot be forged because client ids are bound to accounts.

**The end of a session** (logout, reset, token reuse) reaches every copy through Postgres `NOTIFY` and cuts its sockets; expired ones
are cut by a sweep every 10 s.

**Revocation.** The access change bumps `acl_version` in its transaction, and before the REST answer is sent the person's
sockets leave the document on every live copy (a copy that is frozen fences itself when it wakes up).

## Suggestions, undo and authorship

- **Suggestions** are marks in the text (`suggestionInsert`, `suggestionDelete` with the suggestion id and author) plus a row. A decision
  is one `UPDATE … WHERE state = 'open'`; the loser gets `SUGGESTION_ALREADY_DECIDED`. Accepting removes the marks and never
  re-inserts text; everything inside, including what others typed into it, is attributed to the suggester.
- **Undo** is a Yjs undo manager per tab that tracks only that tab's own edits, so nobody else's text is ever undone.
- **Authorship** comes from the log: every update row has its author, and every character's Yjs id says which update created it.
  Two things change it on purpose, both stored in `attribution_overrides`: accepting a suggestion, and restoring a version
  (restored text keeps its original authors).

## History and compaction

- `doc_updates` is the history: append-only (a trigger forbids `UPDATE`), one row per update, `seq` from a counter row in the same
  transaction. The documents use `gc: false`, so nothing needed for authorship is dropped.
- The worker folds the log up to some `seq` into `snapshots(doc_id, up_to_seq, state, authorship)` every 200 updates. It only
  ever inserts one row and never touches the log, so a crash leaves a whole snapshot or none, and edits made meanwhile are simply
  after it. Invariant 9 checks, with workers killed in the middle: every snapshot plus the rest equals a full replay, authors included.
- Versions are points (`up_to_seq`) in that history: by hand, after 10 minutes of editing or 5 of quiet. Comparing two shows who
  changed what from the rows between them. Restoring one is an ordinary new edit; comment threads are re-anchored.

## Background jobs

The `outbox` table is the queue's source of truth. A job is inserted in the same transaction as its cause; a reconciler claims due
rows (`FOR UPDATE SKIP LOCKED`, 30 s visibility) and hands them to BullMQ with the job id `outbox-<id>`.

| Job | Queued | Why a repeat is harmless |
| --- | --- | --- |
| `search-index` | page created, title changed, every committed edit (2 s later) | an older run never overwrites a newer index |
| `compaction` | every 200th update of a document | one snapshot per (document, seq) |
| `version-check` | every committed edit | one version per (document, seq); too early means it reschedules itself |
| `mention-notify` | a mention first appears in the text, due 30 s later | `UNIQUE (doc, mention, recipient)`; re-checks that it still exists and the person can read the page |
| `comment-notify`, `suggestion-decided` | comment, reply, decision | one notification per (recipient, event) |
| `email-digest` | a notification was created | one email per person, document and 10-minute window, decided under a lock; sooner means it waits |
| `export` | export requested | a ready export is not rendered again; same object key |
| `invitation-email`, `password-reset-email`, `verify-email` | invitation, reset request, registration | keyed by the token's hash. A crash between sending and recording can send one mail twice |
| `trash-purge` | always one pending, hourly | deletes what has been in the trash for 30 days |

- **Retries:** exponential back-off up to a minute; after 5 attempts the row is `failed`, visible on `/admin` with a retry button.
- **Duplicates:** one pending row per (kind, key). A request that arrives while that job is running makes it run once more.
- **A killed worker:** its claim lapses and BullMQ hands the job over (`BULLMQ_LOCK_MS`).
- **Losing Redis** loses nothing: rows that were queued are claimed again when their claim lapses.

## State tables

They are the machines in `packages/shared/src/state/machines.ts` (a unit test keeps this section equal to them).

### Update (on the client)

| From | To | Trigger |
| --- | --- | --- |
| `pending` | `sent` | Written to IndexedDB, then emitted on the socket |
| `sent` | `acked` | Server acked after the Postgres commit (or returned the original ack of a duplicate) |
| `sent` | `rejected` | Server rejected the update whole (role, protected section, ban, forged client id, invalid) |
| `sent` | `pending` | Socket dropped before an answer, or the server asked to retry (RATE_LIMITED, MISSING_DEPS, LEASE_LOST) |
| `pending` | `rejected` | An earlier update this one depends on was rejected (DEPENDS_ON_REJECTED) and it could not be rebased |

### Suggestion

| From | To | Trigger |
| --- | --- | --- |
| `open` | `accepted` | Owner or editor accepts; won the compare-and-set on state=open |
| `open` | `rejected` | Owner or editor rejects; won the compare-and-set on state=open |

### Comment thread

| From | To | Trigger |
| --- | --- | --- |
| `open` | `resolved` | A user with comment rights closes the thread |
| `resolved` | `open` | A user with comment rights reopens the thread |
| `open` | `detached` | Every item of the anchored fragment was deleted (checked on write) |
| `resolved` | `detached` | Every item of the anchored fragment was deleted (checked on write) |
| `detached` | `open` | A restored version brought the fragment back and the anchor was re-created |

### Lease of one document

| From | To | Trigger |
| --- | --- | --- |
| `unheld` | `held` | A copy needs the document and inserts or takes the free lease (epoch + 1) |
| `held` | `held` | Holder renews every ttl/3 with a matching holder and epoch |
| `held` | `expired` | expires_at passes without a renewal (holder crashed, frozen or cut off) |
| `expired` | `held` | Another copy wins UPDATE ... WHERE expires_at < now and increments the epoch |
| `held` | `draining` | Admin requested a manual move; holder sees handoff_to on its next renewal |
| `draining` | `unheld` | Holder finished its queue and released; the target then acquires |
| `draining` | `expired` | Holder died while draining |
| `held` | `unheld` | Document idle: no clients, holder releases |

## Database

Postgres is the only source of truth. Redis holds the Socket.IO adapter, cursors, limiter counters and BullMQ queues, all disposable.

| Constraint or index | What it guarantees or serves |
| --- | --- |
| `doc_updates` PK `(doc_id, seq)`, `UNIQUE (doc_id, client_id, client_update_id)` | gap-free order; a resent update is stored once |
| trigger `doc_updates_fence` | no row under an epoch that is not the current lease epoch |
| trigger `doc_updates_append_only` | history is never rewritten |
| `doc_clients` PK `(yjs_client_id)`, `UNIQUE (doc_id, user_id, tab_id)` | a Yjs client id belongs to one account and tab |
| `doc_leases` PK `doc_id`, index `expires_at` | one holder per document |
| `versions UNIQUE (doc_id, up_to_seq)`, `snapshots` PK `(doc_id, up_to_seq)` | repeated jobs create nothing |
| `suggestions` check `(state = 'open') = (decided_at IS NULL)` | a decision is complete or absent |
| `comment_threads` check `(state = 'detached') = (detached_at_seq IS NOT NULL)` | consistent thread states |
| `notifications UNIQUE (doc_id, mention_id, recipient_id) WHERE kind = 'mention'`, `UNIQUE (recipient_id, dedupe_key)` | one notification per mention and per event |
| `email_digests UNIQUE (recipient_id, doc_id, window_start)` | one email per window |
| `outbox UNIQUE (kind, dedupe_key) WHERE state = 'pending'`, index `(run_after) WHERE state = 'pending'` | no duplicate pending jobs; cheap polling |
| `search_docs.tsv` generated column, GIN index | full-text search; the access filter is in the same query |
| `pages` check not its own parent, partial indexes for live children and trash | tree and trash listing |
| `invitations UNIQUE (team_id, lower(email)) WHERE accepted_at IS NULL` | one open invitation per address |
| foreign keys everywhere, `ON DELETE CASCADE` from pages | purging a page leaves nothing behind |
| indexes on every foreign key used for listing (`page_access(user_id)`, `comments(thread_id, created_at)`, `lease_events(doc_id, at)`, …) | list screens |

## Security notes

Argon2id passwords; 15-minute access tokens that die with their session; single-use refresh tokens in an `httpOnly` cookie, reuse ends
the session; errors that do not reveal whether an account or page exists (a page you cannot read is `404`). One error body with a
stable `code` everywhere, declared in OpenAPI; nginx answers its own errors (400, 408, 413, 414, 431, 502–504) with the same body. Files and exports go through signed links that expire
and re-check access when served. The PDF renderer has no network, no JavaScript and only this page's own images.

Limits are env variables and are counted across all copies with atomic Redis scripts. nginx overwrites `X-Forwarded-For`; a direct hit
on a copy ignores it. Failed logins, sign-up and reset mails are counted per (account, requesting address) and invitations per (address, team),
so nobody can use up somebody else's logins, mails or invitations. Without Redis the
limits fall back to per-process counters (fail open, editing is never blocked).

## Known limits

- Performance was not measured on the finished system (budgets: ack 100 ms, fan-out 150 ms at p95, takeover 5 s; `pnpm perf` checks them).
- Exports and the search index contain pending suggestions as text; public pages do not.
- The code of `window.__testHooks` is part of the bundle; a normal build never installs it.
- Signed file links work for anyone who holds them, for 60 seconds.
- Mail caps count per (recipient, requesting address) and invitations per (recipient, team), so nobody can use up a victim's
  own mails. The price: an attacker with many addresses (or many teams) can still send one person many mails; each address and
  each team stays capped, and the per-address limits on registration, resets and invitations bound the total.
- Refused edits of people who may not edit at all are recorded once per page, person and 10 minutes, not per attempt.
- A confirmation link allows 5 password checks (and an address 30 an hour); then a new link must be asked for.
- Digest mails: one per page per 10 minutes and at most `LIMIT_MAILS_PER_RECIPIENT_PER_HOUR` an hour over all pages (later ones wait).
- A refresh token may be used a second time within `REFRESH_REUSE_GRACE_SEC` (two tabs refreshing at once); a third use ends the session.

## Decisions

Language and stack

- Everything is in English except `ASSIGNMENT.md` and the names it fixes.
- CRDT and editor: Yjs with TipTap. `y-prosemirror` only binds the editor; there is no ready-made sync server or provider.
- WebSocket only (no long polling), so nginx needs no sticky sessions. Node 24, pnpm 12, TypeScript 5 strict.
- Nest without decorator metadata: explicit `@Inject` tokens and zod pipes; `tsc` only type-checks. Shared raw SQL lives in `infra/db`.

Pages and access

- Pages are private to their owner. Sharing is per page (viewer < commenter < editor); team membership alone gives nothing. There is
  no inheritance: a sub-page starts with a copy of its parent's shares.
- Only the owner manages sharing, protections, the direct-edit ban and moving; the ban applies to everyone but the owner. Editors and
  the owner decide suggestions. A protected section is whole top-level blocks; allowed people must be editors.
- A public link is a 256-bit token, stored hashed, for exactly one page, read-only. It shows text; pictures need an account.
- Trash is private to the page owner; trashing a page trashes its sub-pages. Moves stay within the team.

Editing

- A rejected update is refused whole and its clock range is closed with an empty placeholder (see the protocol).
- Rate-limited updates are never rejected: the client is told to wait and nothing is lost.
- A comment covers text inside one paragraph. A thread whose text is gone is `detached` at once, on the owner copy.
- A suggestion groups edits made without a pause of more than 4 seconds. Text typed right next to a suggestion is not part of it; text
  typed inside it is.
- Restoring needs edit rights and is refused whole if it would change a section the person may not edit.
- Version points are unique per position in the history: two versions without an edit in between are one.

Accounts and limits

- Registration always answers the same and sends a link; the account is created by opening it **and** entering the password
  chosen at registration, so a link sent by somebody else's registration cannot activate an account for them. Password reset by email. Login failures never lock the account.
- `LIMIT_REGISTER_PER_HOUR` is 60 per address by default: behind Docker every browser on the host shares one address.
- The file type is decided from the bytes (PNG, JPEG, GIF, WebP); SVG is refused.
- The limiter fails open to per-process counters while Redis is away.

Operations

- The update log is kept for ever; snapshots only speed up loading.
- Copies talk to each other over internal HTTP with a shared secret; Redis only fans out to clients and Postgres `NOTIFY` repairs gaps.
- One database connection may stay idle in a transaction for 1.5 s (api) or 10 s (worker).
- MinIO is built from source. The test clock and the `/api/test/*` routes exist only with `CLOCK_MODE=controlled` and `TEST_HOOKS=1`;
  `window.__testHooks` only in builds made with `NEXT_PUBLIC_TEST_HOOKS=1`.
- Stress, chaos and performance runs are too heavy for every commit; they are run by hand and recorded in `plan.md`.
