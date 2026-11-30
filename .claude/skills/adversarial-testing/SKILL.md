# Adversarial testing: collaborative editor

**Goal:** find bugs. Every test must be able to fail, and a few sharp tests beat many shallow ones.

All numbers come from `ASSIGNMENT.md`:

- 20 concurrent editors, 3 `api` copies, a batch of updates sent 10 times;
- a takeover in under 5 s;
- p95 latency of 100 ms for an ack and 150 ms for fan-out;
- the 10-minute and 5-minute version rules, the 30-second mention delay, the 10-minute email digest and the 30-day trash.

Limits are read from `.env` and are never hard-coded.

## Speed and isolation (read first)

- **Small pool.**
  - Never use the seed or the dev db.
  - Each test creates only what it needs: 2–3 users, one team and one page, using `fx.team()`, `fx.user(role)`, `fx.page({ protected?, directEditBan? })` and `fx.doc(text)`.
  - Names get a unique suffix.
- **Per-worker database** is cloned from a migrated template (`CREATE DATABASE … TEMPLATE`) and dropped at teardown. Redis, BullMQ, MinIO and Mailpit are namespaced per worker (see CLAUDE.md → Testing). The test env refuses to start without `_test` and `test:`.
- **No sleeps.** Advance the shared `clock` for leases, versions, mentions, digests and trash. Poll real async effects with `waitFor(fn, { timeout })`.
- **Iterations.** Use `const N = env.STRESS_ITERATIONS`: 3 per commit and 20 in `test:stress`. Write the loop once.
- **Process-level chaos in `test:adv`.** Run the 3 `api` copies as child processes. Use `SIGSTOP`/`SIGCONT` to simulate `docker pause`, and `SIGKILL` for `kill -9`. This is fast and works on Linux and macOS. Real `docker pause` and `docker kill` belong only to the compose-level stress suite.
- **`FLUSHALL`** runs only against the dedicated `redis-chaos` instance.
- **Budget.** An int test file finishes in about 10 s or less, and an adv file in about 30 s or less. A slow test usually means a sleep, a big fixture or a missing sync point. Fix the cause.

## Harness (`apps/api/test/attacker/`, functional helpers)

- `stack({ apis: 3, workers: 1 })` boots the `api` children and worker(s) on ephemeral ports. It returns:
  - `api(i)` with `.stop()`, `.cont()`, `.kill()`, `.restart()`;
  - `worker(i)` with `.kill()` and `.restart()`;
  - `ownerOf(docId)`, read from `doc_leases`.
- `client({ ip?, auth, apiCopy? })` makes real HTTP calls. A distinct source IP comes from `localAddress: '127.0.0.N'`.
- `peer({ user, apiCopy, tab? })` is a real Socket.IO client with a real Y.Doc and the shared outbox logic.
  - Actions: `type(pos, text)`, `del(pos, n)`, `format(range, mark)`, `undo()`, `suggest(on)`, `goOffline()`, `goOnline()`, `drop()`, `reconnect()`.
  - Inspection: `text()`, `json()`, `outbox()`, `events()`, `acked()`, `rejected()`.
- `raw({ auth, apiCopy })` sends **hand-built** Yjs updates and socket frames, bypassing the client logic, with a forged `clientID`, protected ranges, oversize payloads, replays and wrong ordering.
- `burst(n, fn)` releases truly parallel calls through one start barrier.
- `settle(peers)` waits until every outbox is empty and every peer has the server's state vector. Use it as the only convergence sync point.
- `clock.advance(ms)` moves the clock shared by api and worker.
- `stubs.mail` lists the mail received per recipient.

## `assertInvariants(docId, peers)`

Run it at the end of every concurrency, chaos and sync test. It recomputes everything from Postgres:

- **Convergence.** Every peer's `json()` equals the server's document. Both equal a **full replay** of `doc_updates`, and both equal the latest snapshot plus its tail, **including authorship**.
- **Durability.** Every update a peer saw `acked` exists in `doc_updates`.
- **Log.** Seqs are `1..last_seq` with no gaps. `(client_id, client_update_id)` is unique, and no payload is stored twice.
- **Fencing.** No row has a `lease_epoch` lower than the epoch current when it was inserted. Check this through a trigger-maintained audit or the lease history table.
- **Legality.** Replaying each update against the state and ACL at its seq through the shared validator gives "allowed" for every stored update.
- **Suggestions.** Each one is in exactly one state, and every accepted suggestion's text is authored by the suggester.
- **Threads.** A thread is `open` or `resolved` only if its anchor range exists, and `detached` only if it does not.
- **Jobs.** Each outbox row is `done`, `pending` or `failed` (visible to admin). Notifications are unique per `(doc, mention, recipient)`.

## Invariant tests (each loops `N` times and ends with `assertInvariants`)

1. **One document.**
   - Setup: 20 peers spread across 3 copies type and delete in one paragraph, with random `drop()` and `reconnect()`.
   - Pass: after `settle`, everyone and the server are identical, and every acked update is present.
2. **One owner under failure.**
   - Setup: `api(owner).stop()` mid-typing. Wait until `ownerOf` changes, keep typing, then `.cont()`. The woken copy immediately tries to write through its internal path, which the test triggers with `raw`.
   - Pass: zero rows with the stale epoch, everything acked earlier is present, and the peers converge.
3. **Acked is durable.**
   - Setup: ack one update, then immediately `kill()` the owner and `FLUSHALL`.
   - Pass: the update is present everywhere after recovery, and the takeover takes under 5 s by the real clock (measure it). An unacked update stays in the peer's outbox, is resent, and is stored once.
4. **Replays are harmless.**
   - Setup: one batch is sent 10 times through `raw` across all 3 copies in shuffled order, including partial overlaps.
   - Pass: the document equals a single send, and the `doc_updates` count is unchanged.
5. **Server lets through only what is allowed.**
   - Setup: `raw` sends an update into a protected section, an update from a commenter, a direct update under the direct-edit ban, a mixed allowed-plus-protected update, and an update whose items use another user's `clientID`.
   - Pass: each is rejected whole with a code, and no other peer receives a byte of it (check `events()`).
6. **Revocation is immediate.**
   - Setup: `burst(revoke, user's updates)`.
   - Pass: after the revoke response, the user gets no update, cursor, comment, search hit or export, on any copy. The concurrent update is present for all peers or for none.
7. **A suggestion is decided once.**
   - Setup: `burst(accept, reject)`, then `burst(accept, edit inside the suggestion)`.
   - Pass: there is one decision, the loser gets a stable code, and all peers are identical.
8. **Undo is your own.** Two peers interleave characters in one sentence and each calls `undo()` until empty. Only that peer's text disappears.
9. **Compaction loses nothing.**
   - Setup: run compaction while updates keep arriving, and `worker.kill()` mid-compaction, then restart.
   - Pass: snapshot plus tail equals a full replay, with the same authorship.
10. **Offline merges.**
    - Setup: two peers go offline and edit the same section. The owner protects it. `clock.advance(1h)`, then both go online.
    - Pass: the allowed updates are present, the forbidden ones are `rejected` in each author's outbox, and nothing is duplicated.
11. **Comments and mentions.**
    - Comments: an anchor survives concurrent edits around it, deleting the range makes the thread `detached`, and restoring a version reattaches it.
    - Mentions: there is one notification per mention, even with replays and 3 workers. A mention removed within 30 s (by `clock`) sends nothing. A user who lost access gets nothing.
12. **Permissions** are covered by the next section.

## Permissions

- **Route sweep.** Iterate the Nest route table and the gateway handlers.
  - Without credentials, everything returns 401.
  - Admin routes return 403 for a normal user.
  - Page-scoped routes return 403 or 404 for a user without access.
  - One test replaces dozens.
- **IDOR across every channel.** User A without access to page P must fail on:
  - a page by id;
  - search, including filtering by P;
  - export, version history, a version diff and authorship;
  - comments;
  - a socket subscribe, awareness or cursor events;
  - a signed file or export link issued to someone else;
  - a public link to P's child or sibling.
- **Roles.** A commenter cannot edit. A viewer cannot comment. An editor cannot touch a protected section or decide suggestions under rules that forbid it. A non-owner cannot protect sections or ban direct edits.
- **Tokens.** A tampered token, `alg: none`, an expired token and a reused rotated refresh token are rejected, and reuse revokes the family. The socket handshake uses the same rules.
- **Mass assignment.** Fields such as `authorId`, `ownerId`, `role`, `state`, `seq`, `leaseEpoch` and `createdAt` in a body are rejected or ignored.

## Input and errors

Write one table-driven test per endpoint group and per socket event, with these inputs:

- empty, oversized or malformed JSON, a wrong content type, `__proto__` keys;
- unknown ids, and negative or huge or fractional seqs and cursors;
- a corrupt or truncated Yjs update, or an update over the size limit (413 with the shared shape);
- an invalid email or role, and a mention of a non-member;
- `tsquery` syntax and SQL in search (`'`, `&`, `|`, `:*`, `!`).

Every REST and socket error matches the shared schema, has a stable `code` and is declared in OpenAPI. There is never a 500, a stack trace, SQL or a Prisma message.

**Files and export:**

- A mismatched MIME type is rejected or stored as `application/octet-stream`.
- `../` in a file name is neutralised.
- SVG and HTML are served as attachments with `nosniff`.
- A document with an image or link pointing at `169.254.169.254`, `localhost` or a compose service name produces no request from the PDF renderer.

**XSS** (checked in Playwright): `<script>` and `javascript:` in content, names, comments and links render as text.

## Rate limiting

- **Required (always on):**
  - Updates per second per user and the update size are enforced across the 3 copies under `burst`. The update that goes over gets a stable code with `retryAfter`, and other users and documents are unaffected.
  - Login, registration and invitations match `.env` and return 429 with `Retry-After`.
- **Optional per-IP (keep it), run with the `limiter` profile:**
  - **Flood.** IP X floods login, registration, search, export or upload and gets 429, while other IPs get 2xx.
  - **Lockout abuse.** Failed logins for victim V from many IPs do not lock V out from V's own IP.
  - **Spoofing.** A forged `X-Forwarded-For` neither bypasses the limit nor blocks the victim, and a direct hit on an `api` copy ignores the header.
  - **Handshake flood.** One IP's flood of handshakes is throttled without dropping other IPs' live sockets.
  - **No collateral damage.** Under the `test` profile, the 20-editor run, `pnpm chaos` and the perf script still pass from one machine.
  - **Redis flushed.** The limiter behaves as documented and editing keeps working.

## Mutation check (once green)

Temporarily break each protection below, confirm that its test fails, then restore it. Record the result in `docs/SECURITY-TESTS.md`.

- the auth guard;
- the socket subscribe ACL check;
- one zod validator;
- the lease epoch check in the write transaction;
- the `(doc_id, client_id, client_update_id)` unique constraint;
- the protected-section check in the shared validator;
- the `clientID`-ownership check;
- the `state='open'` guard on suggestion decisions;
- the `acl_version` check;
- the mention dedup key;
- the update rate limiter and the per-IP limiter.

## Report

- `docs/SECURITY-TESTS.md` holds a table of attack | expected | result | test file, followed by the mutation results.
- `docs/BUGS_FOUND.md` gets one row per bug that a test found.
