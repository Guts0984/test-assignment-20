# plan.md: Collaborative document editor

Status: **Phase 0, awaiting approval.** Sources: `ASSIGNMENT.md` (priority #1, wins every conflict), `CLAUDE.md`, `.claude/skills/adversarial-testing/SKILL.md`, `.claude/skills/e2e-testing/SKILL.md`, and the lead-engineer prompt.

Legend for test tiers: **U** = `test:unit`, **I** = `test:int`, **A** = `test:adv`, **E** = `test:e2e`, **S** = `test:stress` (finish line), **P** = `scripts/perf`, **C** = `pnpm chaos`, **CI** = CI job/static check, **R** = README check script.

Path abbreviations used in the matrix:

- `sh/` = `packages/shared/src/`
- `api/` = `apps/api/src/modules/`
- `wk/` = `apps/worker/src/jobs/`
- `web/` = `apps/web/src/`
- `ti/` = `apps/api/test/int/`
- `wi/` = `apps/worker/test/int/`
- `ta/` = `apps/api/test/adv/`
- `e2e/` = `apps/web/e2e/`

---

## 1. Requirements matrix

### 1.1 Stack (ASSIGNMENT "Стек")

| ID | Requirement | Block | Test |
|---|---|---|---|
| ST-1 | Postgres 16 + Prisma; raw SQL for locks, constraints, search; Postgres is the source of truth | `apps/api/src/infra/prisma`, `*/repo/*.sql.ts`, `infra/db` | I `ti/sync-write.int.spec.ts`; A `ta/redis-loss.adv.spec.ts` |
| ST-2 | Yjs + TipTap; **own** sync server on Socket.IO; no Hocuspocus/y-websocket server/Liveblocks/PartyKit | `api/sync`, `web/app/providers/sync` | CI `scripts/check-forbidden-deps.ts` (fails if a forbidden package is in any lockfile entry); A `ta/inv01-convergence.adv.spec.ts` |
| ST-3 | Redis: Socket.IO adapter between copies, cursors/presence, limiter counters; BullMQ for compaction, search, export, notifications, mail; Redis data loss loses no update | `apps/api/src/infra/redis`, `api/presence`, `api/limits`, `wk/*` | A `ta/redis-loss.adv.spec.ts`, `ta/inv03-kill-flush.adv.spec.ts` |
| ST-4 | `apps/api`: NestJS REST + OpenAPI (`@nestjs/swagger`) + Socket.IO (`@nestjs/websockets`); three copies behind nginx in compose | `apps/api`, `infra/nginx`, `docker-compose.yml` | I `ti/errors-openapi.int.spec.ts`; CI compose smoke `scripts/smoke.ts` (asserts 3 distinct instance ids answer via nginx) |
| ST-5 | `apps/worker`: separate NestJS process with BullMQ processors, several copies possible | `apps/worker` | I `wi/mention-notify.int.spec.ts` (3 workers) |
| ST-6 | `apps/web`: Next 15 App Router, React 19, client generated from OpenAPI, TanStack Query, RHF, Tailwind, IndexedDB for local copy + unsent updates | `apps/web` | CI `client:check`; E `e2e/e2e3-offline-reload.e2e.ts` |
| ST-7 | `packages/shared`: zod schemas, access rules, update validation, mention parsing, state transitions | `packages/shared` | U `sh/**/*.spec.ts` |
| ST-8 | MinIO for images in documents and finished exports | `api/files`, `wk/export`, `apps/*/src/infra/storage` | I `ti/files.int.spec.ts`, `wi/export.int.spec.ts` |
| ST-9 | Vitest; integration on real Postgres and Redis; Playwright with several browser contexts | `packages/testkit`, `vitest.workspace.ts`, `apps/web/playwright.config.ts` | CI runs all tiers |

### 1.2 User scenarios: team participant

| ID | Requirement | Block | Test |
|---|---|---|---|
| P-1 | Register by email, log in; member of several teams | `api/auth`, `api/teams`, `web/pages/login`, `web/features/auth` | I `ti/auth.int.spec.ts`, `ti/teams.int.spec.ts`; E `e2e/app-flows.e2e.ts` |
| P-2 | Create pages, nest them, move, delete to trash for 30 days | `api/pages`, `api/trash`, `wk/trash-purge`, `web/widgets/page-tree` | I `ti/pages-tree.int.spec.ts` (cycle prevention, cross-team move ban), `ti/trash.int.spec.ts`; I `wi/trash-purge.int.spec.ts` (clock +30 d); E `e2e/app-flows.e2e.ts` |
| P-3 | Document: headings, lists, checklists, tables, code, images, `@name` mentions | `web/widgets/editor` (TipTap schema), `sh/schema/doc-schema.ts`, `api/files` | U `sh/schema/doc-schema.spec.ts`; E `e2e/app-flows.e2e.ts` (each node type round-trips through server) |
| P-4 | Co-editing: see others' cursors and selections with names, and who is in the document | `api/presence`, `web/widgets/presence-bar`, awareness codec | A `ta/sockets-attacks.adv.spec.ts` (name forged → server overwrites); E `e2e/e2e1-coedit-cursors.e2e.ts` |
| P-5 | Offline: edits stored on device and sent when the network returns; indicator honestly shows if all is saved on server | `web/shared/idb`, `web/features/edit/model/outbox`, `web/widgets/save-indicator` | U `web/features/edit/model/outbox.spec.ts`; E `e2e/e2e3-offline-reload.e2e.ts`, `e2e/e2e2-owner-stop.e2e.ts` |
| P-6 | Undo/redo **own** edits only | `web/features/edit/model/undo.ts` (per-tab `Y.UndoManager`) | U `sh/undo/own-undo.spec.ts`; A `ta/inv08-own-undo.adv.spec.ts` |
| P-7 | Suggestion mode: insert green, delete struck through, with author; owner and editors accept/reject each | `sh/suggestions`, `api/suggestions`, `web/features/suggest`, `web/features/decide-suggestion` | I `ti/suggestions.int.spec.ts`; A `ta/inv07-suggestion-race.adv.spec.ts`; E `e2e/e2e4-suggestion-accept.e2e.ts` |
| P-8 | Select fragment, comment; reply in thread; resolve thread | `api/comments`, `web/widgets/comments-sidebar` | I `ti/comments.int.spec.ts`; E `e2e/e2e6-comment-detach-restore.e2e.ts` |
| P-9 | Version history: who changed what between two versions; author of each fragment of current text; restore old version | `api/versions`, `sh/authorship`, `web/widgets/history-panel` | U `sh/authorship/authorship.spec.ts`; I `ti/versions.int.spec.ts` (diff authorship, restore = new update); E `e2e/history-diff.e2e.ts` |
| P-10 | Share page with team member (view/comment/edit) or read-only public link | `api/acl`, `api/public-links`, `web/features/share` | I `ti/acl.int.spec.ts`, `ti/public-links.int.spec.ts`; A `ta/inv12-idor.adv.spec.ts` |
| P-11 | Notifications on mentions, replies and decisions on own suggestions: in-app and by email | `api/notifications`, `wk/mention-notify`, `wk/email-digest` | I `wi/mention-notify.int.spec.ts`, `wi/email-digest.int.spec.ts` (Mailpit); E `e2e/app-flows.e2e.ts` |
| P-12 | Full-text search over accessible pages; export to Markdown and PDF | `api/search`, `wk/search-index`, `api/export`, `wk/export` | I `wi/search-index.int.spec.ts`, `wi/export.int.spec.ts`; A `ta/inv12-idor.adv.spec.ts`; E `e2e/app-flows.e2e.ts` |

### 1.3 User scenarios: page owner and service admin

| ID | Requirement | Block | Test |
|---|---|---|---|
| O-1 | Protect sections: only owner and people he allows may change; others see and comment, cannot edit | `sh/validation`, `api/protections`, `web/features/protect-section` | U `sh/validation/validate-update.spec.ts`; A `ta/inv05-smuggled-updates.adv.spec.ts`; E `e2e/e2e5-protect-while-typing.e2e.ts` |
| O-2 | Ban direct edits: all edits by others go only as suggestions | `sh/validation`, `api/pages` (`direct_edit_banned`), `web/features/suggest` (forced mode) | U `sh/validation/validate-update.spec.ts`; A `ta/inv05-smuggled-updates.adv.spec.ts` |
| AD-1 | See which `api` copy holds which document; manually move a document to another copy | `api/admin`, `api/leases` (handoff), `web/pages/admin` | I `ti/admin.int.spec.ts`; A `ta/admin-move.adv.spec.ts` (move under live typing, no loss); E `e2e/admin-page.e2e.ts` |
| AD-2 | See failed background jobs and retry them | `api/admin`, outbox `failed` state | I `wi/outbox-reconciler.int.spec.ts` (fail → admin list → retry → done); E `e2e/admin-page.e2e.ts` |

### 1.4 Rules table

| ID | Rule | Block | Test |
|---|---|---|---|
| R-1 | Exactly one `api` copy holds and writes an open doc; others forward; lease with number; a copy that lost the lease writes nothing, even after waking up | `api/leases`, `api/sync/forwarding`, fenced write SQL | I `ti/lease.int.spec.ts` (stale epoch write fails in PG); A `ta/inv02-frozen-owner.adv.spec.ts`; S `scripts/stress/compose-faults.ts` |
| R-2 | Takeover ≤ 5 s if owner disappears; clients reconnect themselves, no reload, no loss | `api/leases` (poll + takeover), `web/shared/socket` (auto reconnect) | A `ta/inv03-kill-flush.adv.spec.ts` (measures takeover); P `scripts/perf` takeover p95; E `e2e/e2e2-owner-stop.e2e.ts` |
| R-3 | Ack only after write to Postgres; "saved" indicator relies only on acks | `api/sync/write-path`, `web/widgets/save-indicator` | I `ti/sync-write.int.spec.ts` (txn blocked → no ack emitted); U `web/features/edit/model/save-state.spec.ts` |
| R-4 | Duplicate / out-of-order update (reconnect retry, two tabs, different copies) changes nothing, not stored twice | `UNIQUE(doc_id, client_id, client_update_id)`, state-vector coverage check | I `ti/sync-write.int.spec.ts`; A `ta/inv04-replay.adv.spec.ts` |
| R-5 | Server parses each update and rejects it whole if it changes what author may not: no edit right, protected section, direct edit under ban; no trust in client | `sh/validation/validate-update.ts`, `api/sync/validate` | U property tests; A `ta/inv05-smuggled-updates.adv.spec.ts` |
| R-6 | Suggestion decided once even with simultaneous clicks; decision applies to whole suggestion incl. edits; accepted becomes plain text for all | `api/suggestions` (CAS SQL + server update), decision enforcement on late edits | I `ti/suggestions.int.spec.ts`; A `ta/inv07-suggestion-race.adv.spec.ts` |
| R-7 | Undo removes only this person's edits in this tab, not others', even interleaved | `web/features/edit/model/undo.ts`, origin tracking | U `sh/undo/own-undo.spec.ts`; A `ta/inv08-own-undo.adv.spec.ts` |
| R-8 | Every fragment of current text has known author and time; accepted suggestion keeps suggestion author | `sh/authorship`, `doc_clients`, `attribution_overrides` | U `sh/authorship/authorship.spec.ts`; I `ti/versions.int.spec.ts`; E `e2e/e2e4-suggestion-accept.e2e.ts` |
| R-9 | Comments attached to fragment and move with it; fragment deleted entirely → thread marked "fragment deleted", not lost | `sh/anchors`, `api/comments` (detach on write) | U `sh/anchors/anchors.spec.ts`; A `ta/inv11-comments-mentions.adv.spec.ts`; E `e2e/e2e6-comment-detach-restore.e2e.ts` |
| R-10 | Updates stored in order; worker compacts to snapshots; auto version after 10 min of edits or 5 min of quiet; restore = new update, history not rewritten | `doc_updates`, `wk/compaction`, `wk/version-auto`, `api/versions` | U `sh/versions/version-rule.spec.ts`; I `wi/compaction.int.spec.ts`, `wi/version-auto.int.spec.ts`; A `ta/inv09-compaction.adv.spec.ts` |
| R-11 | One mention = one notification; deleted within 30 s not sent; emails for one doc batched, at most once per 10 min | `wk/mention-notify`, `wk/email-digest` | I `wi/mention-notify.int.spec.ts`, `wi/email-digest.int.spec.ts`; A `ta/inv11-comments-mentions.adv.spec.ts` |
| R-12 | Limits: updates/s per user, update size, login, registration, invitations; all values in `.env` | `api/limits`, `.env.example` | A `ta/rate-limit-required.adv.spec.ts`; U `apps/api/src/config/env.spec.ts` (every limit var parsed) |

### 1.5 State machines

| ID | Requirement | Block | Test |
|---|---|---|---|
| SM-1 | Update states `pending`, `sent`, `acked`, `rejected` | `sh/state/update-sm.ts` used by web outbox | U `sh/state/update-sm.spec.ts` (all illegal transitions refused); R table generated and checked |
| SM-2 | Suggestion states `open`, `accepted`, `rejected` | `sh/state/suggestion-sm.ts`, DB CHECK | U `sh/state/suggestion-sm.spec.ts`; I `ti/suggestions.int.spec.ts` |
| SM-3 | Thread states `open`, `resolved`, `detached` | `sh/state/thread-sm.ts`, DB CHECK | U `sh/state/thread-sm.spec.ts`; I `ti/comments.int.spec.ts` |
| SM-4 | Lease states (our choice); transition tables in README | `sh/state/lease-sm.ts` | U `sh/state/lease-sm.spec.ts`; R `scripts/check-readme.ts` compares README tables with the machines |

### 1.6 Seed and chaos

| ID | Requirement | Block | Test |
|---|---|---|---|
| SEED-1 | Seed: 3 teams, 12 users, 42 pages (reduced from 5/50/300 by the user's permission, DV-13); docs with history, comments, suggestions, protected sections, versions; logins in README | `infra/db/seed` (deterministic, batched) | I `ti/seed.int.spec.ts` (runs full seed into a throwaway `app_test_seed_*` db: counts, deterministic hash, idempotent second run, all seeded docs pass `assertInvariants`) |
| CH-1 | `pnpm chaos`: N virtual clients randomly type, delete, format, undo, suggest and accept, go offline and come back | `scripts/chaos` | C run, S |
| CH-2 | Chaos simultaneously `kill -9` and `docker pause` api copies, restarts worker, flushes Redis | `scripts/chaos/faults.ts` | C run log asserts each fault type fired ≥ 1 per minute |
| CH-3 | At the end: all clients = server = rebuild from full history; no forbidden edit in history | `scripts/chaos/verify.ts` (uses `assertInvariants` + `auditLog`) | C exit code |
| CH-4 | Same seed repeats the same scenario | seeded PRNG for client actions and fault schedule | U `scripts/chaos/plan.spec.ts` (same seed → identical action/fault plan) |

### 1.7 Invariants (every sub-point is its own row)

All adv tests run 3 `api` child processes + worker(s) and end with `assertInvariants()`. Iteration count = `STRESS_ITERATIONS`.

| ID | Invariant | Block | Test |
|---|---|---|---|
| INV-1a | 20 people type/delete in one paragraph via different copies with disconnects → all clients and server identical | sync, forwarding, catch-up | A `ta/inv01-convergence.adv.spec.ts`; S |
| INV-1b | …and the doc contains every acked update | write path, ack after commit | A `ta/inv01-convergence.adv.spec.ts` (ledger of acked ids vs log vs content) |
| INV-2a | Owner frozen mid-edit, other copy takes over, unfreeze → no write of frozen copy after lease loss is in Postgres | fenced write + DB trigger (A-39) | A `ta/inv02-frozen-owner.adv.spec.ts` (SIGSTOP/SIGCONT, then `raw` write through the woken copy's internal path); S compose `docker pause` loop |
| INV-2b | …updates it acked before are present | write path | same |
| INV-2c | …clients converged | catch-up | same |
| INV-3a | `kill -9` owner + `FLUSHALL` right after ack → update present after restart for everyone | PG truth, catch-up | A `ta/inv03-kill-flush.adv.spec.ts` (dedicated `redis-chaos`); S |
| INV-3b | Unacked update stays on client and is resent | client outbox | A same (client harness outbox); E `e2e/e2e2-owner-stop.e2e.ts` |
| INV-4a | Batch sent 10× via different copies in shuffled order → same doc as one send | dedup + SV coverage | A `ta/inv04-replay.adv.spec.ts` |
| INV-4b | …history does not grow | dedup | same (row count, max seq) |
| INV-5a | Hand-built update in protected section → rejected whole, reaches no client | validator | A `ta/inv05-smuggled-updates.adv.spec.ts` |
| INV-5b | Hand-built update from commenter → rejected whole, reaches no client | validator + role | same |
| INV-5c | Hand-built direct edit under direct-edit ban → rejected | validator | same |
| INV-5d | Update touching both allowed and protected → rejected whole | validator | same |
| INV-6a | Once "access revoked" response returned, that person's updates are rejected | ACL version under lock | A `ta/inv06-revocation.adv.spec.ts` |
| INV-6b | …receives nothing on the doc: updates | room leave on all copies | same |
| INV-6c | …no cursors | same | same |
| INV-6d | …no comments | comment events + REST | same |
| INV-6e | …no search | ACL-filtered query | same |
| INV-6f | …no export | export ACL at request + serve | same |
| INV-6g | Update arriving at the same moment → applied for all or for nobody | FOR SHARE vs FOR UPDATE on page row | same (loop) |
| INV-7a | Simultaneous accept + reject of one suggestion → one decision, same for all | CAS SQL in fenced txn | A `ta/inv07-suggestion-race.adv.spec.ts` |
| INV-7b | Accept concurrent with editing suggestion text → same result for all | decision enforcement | same |
| INV-8 | Two type interleaved in one sentence; each undoes own → only own text gone, other's stays, converge | per-tab UndoManager | A `ta/inv08-own-undo.adv.spec.ts`; U `sh/undo/own-undo.spec.ts` |
| INV-9a | Compaction concurrent with new updates → snapshot + tail = full replay | `wk/compaction` | A `ta/inv09-compaction.adv.spec.ts` |
| INV-9b | …same authorship | snapshot stores authorship | same |
| INV-9c | `kill -9` worker mid-compaction → still equal | single-row insert, idempotent | same (SIGKILL child worker at a hook point) |
| INV-10a | Two devices offline 1 h editing the same section while owner protects it → allowed edits present for all | validator + client rebase | A `ta/inv10-offline-merge.adv.spec.ts` (clock +1 h, real Yjs clients) |
| INV-10b | …forbidden rejected and visible to author as rejected | outbox `rejected` list | same + E `e2e/e2e5-protect-while-typing.e2e.ts` |
| INV-10c | …nothing duplicated | dedup + rebase | same |
| INV-11a | Thread stays anchored under concurrent edits around | relative positions | A `ta/inv11-comments-mentions.adv.spec.ts` |
| INV-11b | Fragment deleted → thread `detached` | detach on write | same |
| INV-11c | Version restore returns fragment and anchor | restore re-anchoring | same + E `e2e/e2e6-comment-detach-restore.e2e.ts` |
| INV-11d | One mention = one notification under repeats and several `worker` copies | `UNIQUE(doc_id, mention_id, recipient_id)` | A same (3 workers, replayed update, re-enqueue after FLUSHALL) |
| INV-11e | Mention deleted within 30 s → no notification | run-time existence check | A same (controlled clock) |
| INV-11f | Recipient who lost access gets no notification for the page | run-time ACL check | A same |
| INV-12a | Foreign page unreadable by id | `AccessGuard` on every route | A `ta/inv12-idor.adv.spec.ts` (iterates route table) |
| INV-12b | …nor via search | ACL in SQL | same |
| INV-12c | …nor via export | same | same |
| INV-12d | …nor via version history | same | same |
| INV-12e | …nor via comments | same | same |
| INV-12f | …nor via socket subscription | `doc:join` guard | same + `ta/sockets-attacks.adv.spec.ts` |
| INV-12g | Public link does not open nested or sibling pages | token bound to one page id | same |
| INV-12h | Invalid input → clear error with code, same format on every endpoint, described in OpenAPI | `sh/errors`, global filter, swagger decorators | I `ti/errors-openapi.int.spec.ts` (every operation declares `ErrorResponse` for 4xx); A `ta/input-fuzz.adv.spec.ts` |
| INV-12i | Never "Internal server error" | filter maps all to codes; fuzz asserts no 500 | A `ta/input-fuzz.adv.spec.ts` |
| INV-T | Times (lease, renewal, 10/5 min versions, 30 s mention, 10 min digest, 30 d trash) substituted in tests | injected `clock`, `POST /api/test/clock` propagated to all api copies and workers (A-33, test mode only) | I `wi/*` use controlled clock; U `apps/api/src/common/clock/clock.spec.ts` |

### 1.8 Deliverables

| ID | Requirement | Block | Test |
|---|---|---|---|
| D-1 | Repo: `apps/api`, `apps/worker`, `apps/web`, `packages/shared` | scaffold | CI install |
| D-2 | `cp .env.example .env && docker compose up --build` | compose | CI compose job; `scripts/smoke.ts` |
| D-3 | Compose services: `postgres`, `redis`, `api` ×3, `nginx`, `worker`, `web`, `minio`, mailbox | `docker-compose.yml` (+ one-shot `migrate`, `minio-init`) | `scripts/smoke.ts` (asserts each service healthy, 3 api instance ids) |
| D-4 | Migrations and seed automatic, no manual steps | `migrate` one-shot service | CI compose job from empty volumes |
| D-5 | Checked on Linux and macOS (Docker Desktop), first run on empty machine; tests pass on both | multi-arch images, no host mounts | CI `test-linux`, `test-macos`, `compose-linux`, `compose-macos` (DV-1, A-12) |
| D-6 | Swagger at `/docs` | `apps/api/src/main.ts` | `scripts/smoke.ts` GET `/docs` via nginx |
| D-7 | Generated client matches schema, checked in CI | `pnpm client:gen` → `web/shared/api/generated` | CI `client:check` (`git diff --exit-code`) |
| D-8 | Web works on phone (375 px) | responsive layout | E Playwright project `mobile-375` runs E2E-1 and E2E-3; `e2e/mobile-375.e2e.ts` (no horizontal scroll, tree/comments/history reachable) |
| D-9 | Offline edits survive tab reload and are sent when network returns | IndexedDB outbox | E `e2e/e2e3-offline-reload.e2e.ts` |
| D-10 | Forms with errors at fields | RHF + zod + shared error codes | E `e2e/forms.e2e.ts`; U `web/shared/lib/map-error.spec.ts` |
| D-11 | Perf: ack p95 < 100 ms (20 editors, clients on different copies) | write path, group commit | P `scripts/perf` |
| D-12 | Perf: fan-out p95 < 150 ms | adapter | P `scripts/perf` |
| D-13 | Perf: after owner loss, doc accepts edits again < 5 s | lease TTL/poll | P `scripts/perf`; A `ta/inv03-kill-flush.adv.spec.ts` |
| D-14a | Admin page: which copy holds which docs | `web/pages/admin`, `api/admin` | E `e2e/admin-page.e2e.ts` |
| D-14b | Admin page: ownership transitions | `lease_events` | same |
| D-14c | Admin page: rejected updates | `rejected_updates` | same |
| D-14d | Admin page: failed jobs (+ retry) | outbox `failed` | same |
| D-15 | URL state: open page, version, search from URL; reload and Back | Next routes + search params | E `e2e/url-state.e2e.ts` |

### 1.9 E2E scenarios (each passes `--repeat-each=10`, zero retries)

| ID | Scenario | Test |
|---|---|---|
| E2E-1 | Two people + second device of one edit one paragraph → texts converge, cursors visible with names | `e2e/e2e1-coedit-cursors.e2e.ts` |
| E2E-2 | Stop the `api` copy holding the doc during typing → "not saved" → another copy takes over → all saved, nothing lost | `e2e/e2e2-owner-stop.e2e.ts`, serial, two cases (DV-2): `docker kill` of the holder and `docker pause` of the holder. "unsaved" is asserted while the fault holds, then `ownerOf` changes, then "saved", then `settleAll` |
| E2E-3 | Edit offline → reload tab → network back → update on server exactly once | `e2e/e2e3-offline-reload.e2e.ts` |
| E2E-4 | Suggestion mode → second person edits suggestion text → owner accepts → plain text for all, author = suggestion author | `e2e/e2e4-suggestion-accept.e2e.ts` |
| E2E-5 | Owner protects section while another types in it → second's updates rejected, section read-only for him | `e2e/e2e5-protect-while-typing.e2e.ts` |
| E2E-6 | Comment on fragment → fragment deleted → thread `detached` → restore version → thread back | `e2e/e2e6-comment-detach-restore.e2e.ts` |

### 1.10 README sections (checked by `scripts/check-readme.ts` in CI: headings present, state tables equal to generated tables)

| ID | Section | Test |
|---|---|---|
| RM-1 | Run and tests (+ demo logins) | R |
| RM-2 | Sync protocol: client messages, server messages, when ack, how reconnecting client catches up | R + reviewed against `sh/protocol` |
| RM-3 | Document ownership: lease, renewal, takeover, why a copy without lease cannot write | R |
| RM-4 | How the server validates update content and why it cannot be smuggled | R |
| RM-5 | Suggestions, own undo and authorship on top of CRDT | R |
| RM-6 | Update history storage and why compaction loses nothing | R |
| RM-7 | Background jobs: when queued, retries, dedup, recovery after Redis loss | R |
| RM-8 | State tables: update, suggestion, thread, lease | R (generated-table equality) |
| RM-9 | DB indexes and constraints | R (lists match `\d` of migrated db: `scripts/check-readme.ts --db`) |
| RM-10 | Decisions made (= all Assumptions below) | R (every `A-n` id present) |

### 1.11 Acceptance checks (all 17)

| # | Check | How it is run | Result recorded in |
|---|---|---|---|
| AC-1 | `cp .env.example .env && docker compose up --build`, Linux and macOS, empty machine | CI `compose-linux` (fresh runner = empty machine) and `compose-macos` (fresh `macos-15-intel` + Colima, DV-1); locally `scripts/acceptance/ac01-clean-up.ts` on a scratch project after removing its images and volumes | §10 table |
| AC-2 | Typecheck, lint, generated client unchanged, tests, CI; on Linux and macOS | CI on every commit: `static`, `test-linux`, `test-macos`, `build`, `compose-linux`, `compose-macos` | CI history |
| AC-3 | 20 people one paragraph via different copies with disconnects (loop) | A `inv01` + S with `STRESS_ITERATIONS=20` | §10 |
| AC-4 | `docker pause` owner mid-edits, takeover, `unpause` (loop) | A `inv02` (SIGSTOP) + S `scripts/stress/compose-faults.ts --pause-loop` | §10 |
| AC-5 | `kill -9` owner + `FLUSHALL` right after ack | A `inv03` + S `compose-faults.ts --kill-flush-loop` (takeover time measured) | §10 |
| AC-6 | Batch 10× via different copies shuffled | A `inv04` | §10 |
| AC-7 | Hand-built updates: protected, commenter, ban, mixed | A `inv05` | §10 |
| AC-8 | Revocation concurrent with that person's edits (loop) | A `inv06` | §10 |
| AC-9 | Concurrent accept+reject; accept + edit of its text | A `inv07` | §10 |
| AC-10 | Two type interleaved, undo own | A `inv08` | §10 |
| AC-11 | Compaction with edits; `kill -9` worker mid-compaction | A `inv09` | §10 |
| AC-12 | Two devices 1 h offline, section protected meanwhile | A `inv10` | §10 |
| AC-13 | Comment anchoring/detach/reattach; mentions with repeats and 3 workers | A `inv11` | §10 |
| AC-14 | `pnpm chaos`: ASSIGNMENT asks 3 seeds × 10 min; reduced to 1 seed × 2 min by the user's explicit permission (DV-13) | S `test:stress` → `pnpm chaos --seed 1 --duration 120` | §10 |
| AC-15 | Foreign page by id, search, export, versions, comments, socket → refused | A `inv12` | §10 |
| AC-16 | Perf with 20 editors on different copies; reload and Back; page, version, search from URL | P `scripts/perf` + E `e2e/url-state.e2e.ts` | §10 + README |
| AC-17 | README matches behaviour | R `scripts/check-readme.ts` + manual review against tests listed per section | §10 |

---

## 2. Deviations

Rule applied everywhere: **ASSIGNMENT.md > plan.md > CLAUDE.md > skills > defaults.** Each row below names the losing source.

| # | Conflict | Resolution (higher source wins) |
|---|---|---|
| DV-1 | ASSIGNMENT: compose is "checked on Linux and on macOS (Docker Desktop)… tests also pass on both systems". CLAUDE.md runs only `test:unit` and `test:int` on macOS and leaves compose-on-macOS to a local check (impossible here: only a Linux machine is available). | Assignment wins. **`test-macos`** (`macos-latest`): `test:unit`, `test:int` and `test:adv` on brew Postgres 16, Redis 7, nginx, MinIO and Mailpit, with `lo0` aliases 127.0.0.2–20. **`compose-macos`** (`macos-15-intel`, which supports nested virtualization): Colima + Docker CLI, then `cp .env.example .env && docker compose up --build --wait` from an empty Docker state, `scripts/smoke.ts`, and `test:e2e`. Docker Desktop itself cannot be licensed or installed on hosted runners, so Colima stands in (same Docker engine and compose v2). See A-12. |
| DV-2 | e2e skill, scenario 2: "the owning copy is **paused**". ASSIGNMENT e2e #2: the copy that holds the document is **stopped** during typing. | Assignment wins, and the skill's variant is kept too. `e2e2-owner-stop.e2e.ts` has two cases: `docker kill` (stopped, matching the assignment) and `docker pause` (the skill's deterministic "unsaved while paused" assertion). Both must show "not saved" → takeover → "saved" → nothing lost. |
| DV-3 | CLAUDE.md: "If Redis is down, [forward via] a Postgres-routed write path". | Non-owner copies resolve the owner's internal address **from the Postgres lease row** and POST over the internal network with a shared secret. The owner applies the same fence. Fan-out repair uses Postgres `LISTEN/NOTIFY`. Same guarantees, tested by `ta/redis-loss.adv.spec.ts`. |
| DV-4 | CLAUDE.md fixes `UNIQUE(doc_id, mention_id, recipient_id)` on notifications. The assignment also requires reply and suggestion-decision notifications. | Keep that partial unique index for mentions, and add `UNIQUE(recipient_id, dedupe_key)` for every kind. |
| DV-5 | CLAUDE.md says "accepting … never re-inserts the text, so the suggester stays the author". The assignment says the accepted suggestion keeps the suggestion **author**, even when someone else edited its text (e2e #4). | Accept removes marks only (no re-insert). In the same transaction it writes `attribution_overrides` that assign every item of the suggestion, including other people's edits inside it, to the suggestion author. |
| DV-6 | The CLAUDE.md layout lists `scripts/chaos` and `scripts/perf` only. The skill puts the stack harness in `apps/api/test/attacker/`, but the worker int tests need the same isolated pool. | The harness (`stack`, `client`, `peer`, `raw`, `burst`, `settle`, `clock`, `stubs.mail`, `fx`, `assertInvariants`) lives in `apps/api/test/attacker/`, as the skill says. Only the pool plumbing (env guard, template DBs, Redis/MinIO/Mailpit namespacing, leftover check) lives in dev-only `packages/testkit`, so the worker tests and e2e fixtures reuse it. Also added: `scripts/stress`, `scripts/acceptance`, `scripts/smoke.ts`, `scripts/check-*.ts` and `infra/env/`. |
| DV-7 | e2e skill: test stacks run with `LIMIT_PROFILE=test`. ASSIGNMENT: limits — "all values in `.env`". | Assignment wins. Every limit variable is in `.env` / `.env.example`, and apps contain **no hard-coded presets**. `LIMIT_PROFILE` only selects an overlay env file `infra/env/limits.<profile>.env` (the same variable names, test values), which the compose `env_file` list loads after `.env`. Without `LIMIT_PROFILE`, only `.env` applies. |
| DV-10 | adversarial-testing skill and plan §8.1: IP-limiter tests run behind real nginx. nginx is not installed on every dev machine or on GitHub macOS runners. | Adv tests exercise the api's own trusted-proxy and client-IP logic directly (the skill's stack note allows this): the test client connects from `127.0.0.1` (a trusted peer) or from an untrusted loopback alias such as `127.0.0.2` and sets `X-Forwarded-For`, so "nginx overwrites the header" is modelled by a trusted peer and "direct hit" by an untrusted one. Real nginx behaviour (it overwrites XFF with `$remote_addr`, body limits, websocket upgrade) is verified in the compose-level tests of commits 9–10. |
| DV-11 | CLAUDE.md defaults: `unplugin-swc` and decorator metadata for DI/DTOs. | Nest 11 with explicit `@Inject(token)` for providers and explicit zod pipes/`@ApiBody` per route, so no `emitDecoratorMetadata` is needed. Vitest, tsx and tsup (all esbuild) run the code, and `tsc` only typechecks. Same guarantees, fewer moving parts. |
| DV-14 | ASSIGNMENT: tests (and the stack) must pass on macOS as well as Linux; CLAUDE.md CI job 3 (macOS runner). | The user explicitly told me to drop the macOS tests. There is no macOS CI job. Everything runs on Linux in CI; the compose stack has no OS-specific parts, but macOS was not verified after block 7. This is stated in the README. |
| DV-15 | Finish line: stress, perf, full chaos, acceptance table. | Cut at the user's request to finish as soon as possible; README lists exactly what was not run. |
| DV-13 | ASSIGNMENT acceptance check 14 and CLAUDE.md test:stress: `pnpm chaos` with three seeds, 10 minutes each. | The user explicitly allowed cutting this to the minimum to finish sooner (they also named the seed requirement). The finish-line run is one seed for 2 minutes; the script still accepts any `--seed` and `--duration`, so the full run is one command. The data seed is reduced as well, to 3 teams, 12 users and 42 pages (same generator, deterministic, same feature coverage). |
| DV-12 | ASSIGNMENT: MinIO for images and exports. The official `minio/minio` image is no longer published (Docker Hub denies the pull, `quay.io/minio/minio` answers 401). | All storage code speaks plain S3 (`@aws-sdk/client-s3`, path-style, endpoint from `S3_ENDPOINT`), so it works against MinIO or any S3-compatible server. Tests use an in-memory double behind the same `Storage` interface. The compose service builds MinIO from its own source at a pinned release (`infra/docker/minio.Dockerfile`). |
| DV-8 | CLAUDE.md fixture names `makeTeam()/makeUser()/makePage()/makeDoc()` vs the skill's `fx.team()/fx.user(role)/fx.page({protected?, directEditBan?})/fx.doc(text)`. | CLAUDE.md gives them as examples of behaviour, and the skill gives the API. One set of functions, exported as `fx.*`. Behaviour is the same (unique suffix, through repo/API, 2–3 users per test). |
| DV-9 | CLAUDE.md puts data access in each api module's `repo/`; the worker and tests need the same fence, outbox and search statements. | Shared raw-SQL statements live in the workspace package `infra/db` (`@docs/db`), with the Prisma schema, migrations and seed, and are tested once there. Module repos in api and worker call them. |

---

## 3. Assumptions (each one is copied to README → "Decisions")

| # | Topic | Decision |
|---|---|---|
| A-1 | Language | English everywhere except identifiers that ASSIGNMENT.md fixes (`pending`, `sent`, `acked`, `rejected`, `open`, `accepted`, `resolved`, `detached`, `pnpm chaos`, `/docs`, service names). |
| A-2 | CRDT and editor | **Yjs + TipTap** (ProseMirror) through `y-prosemirror` (an editor binding, not a server). `y-protocols` is used **only** for the awareness codec. `Y.Doc({ gc: false })` everywhere, so deleted items stay for authorship, anchors and versions. No `y-websocket`, `y-indexeddb`, Hocuspocus or other provider. |
| A-3 | Protected sections | Every top-level block has a stable `bid` attribute. Protecting a section sets attribute `sid=<sectionId>` on each selected top-level block (an attribute change, so text items and authorship are untouched). It also inserts `protected_sections` and `protected_section_editors` rows. Both happen **in one fenced transaction** handled by the owner copy, from an owner-only `protect` command that carries the Yjs update. A non-allowed author may not, inside a section: change an item whose top-level ancestor has `sid` X, delete such a block, change any `sid` attribute (owner only), or insert a top-level block whose two neighbours both carry `sid` X. `sid` has `keepOnSplit: true`, so allowed editors can split blocks. Comments live in Postgres, so anyone with comment rights can comment inside protected sections. |
| A-4 | Direct-edit ban | `pages.direct_edit_banned`. It applies to everyone except the page owner. Under the ban, an editor's update may only (a) insert text that carries a `suggestion_insert` mark, (b) add or remove a `suggestion_delete` mark, or (c) delete items that belong to an open `suggestion_insert`. Anything else is rejected whole. |
| A-5 | Rejected update rollback on the client | The server allocates Yjs `clientID`s. A rejection of entry *k* also rejects every later entry with the same `clientID` (clock-dependent) as `DEPENDS_ON_REJECTED`; none of them is stored. Each outbox entry also keeps the ProseMirror steps that produced it. On rejection the client: (1) marks *k* `rejected` and keeps it in the "Rejected changes" panel (reason and excerpt); (2) loads server state into a fresh `Y.Doc` with a newly registered `clientID`; (3) rebases the later entries' steps (mapped through the inverse of the rejected steps, then onto server state, as in `prosemirror-collab`) to produce new `pending` entries with new ids; (4) marks steps that no longer apply `rejected` with `REBASE_CONFLICT`. Rebased entries replace the old ones, which were never stored, so nothing is duplicated. |
| A-6 | Missing dependencies | An update whose structs depend on unknown items (it arrived out of order) is answered `retry` (`MISSING_DEPS`) without being stored. The client resends in outbox order. If the missing item lies in a rejected range, the answer is `rejected` (`DEPENDS_ON_REJECTED`). |
| A-7 | Lease TTL and renewal | `LEASE_TTL_MS=3000` and `LEASE_RENEW_MS=1000` (ttl/3). The owner stops accepting at `lastRenewOk + TTL − RENEW`. A non-owner copy with waiting clients polls every `LEASE_POLL_MS=500` and immediately after a forward timeout (`FORWARD_TIMEOUT_MS=800`). Worst case: TTL 3 s + poll 0.5 s + load ≈ 0.3 s ≈ 3.8 s, under 5 s. The DB comparisons use the injected clock's `$now` parameter. Correctness never depends on clocks, because the epoch fence lives in Postgres. |
| A-8 | Update log retention | The log is **kept forever** and never rewritten or pruned. Snapshots exist only to speed up loading. Restore, audit, chaos verification and "full-history rebuild" all need the whole log. Storage cost is noted in the README. |
| A-9 | Authorship | `doc_clients(yjs_client_id UNIQUE, doc_id, user_id, tab_id)`. The server allocates the `clientID` on `doc:join` (random uint32, retried on conflict). Every struct in an update must belong to a `clientID` registered to the **sending user** (the user, not the tab, so the same user's other tab can flush an orphaned IndexedDB outbox). Time = `created_at` of the log row that introduced the item. `attribution_overrides(doc_id, client_id, clock_from, clock_to, author_id, at)` is written only by the server (accepted suggestions, version restore). Snapshots store the computed authorship map. |
| A-10 | Forwarding without Redis | Primary path: Socket.IO adapter `serverSideEmit` with ack to the owner. Fallback when Redis is unavailable or times out: an internal HTTP POST to `doc_leases.holder_addr` (internal network only, `INTERNAL_SECRET` header). Fan-out fallback: `pg_notify('doc_committed', {docId, seq})`, so every copy with local subscribers pulls missing seqs from Postgres. Clients also detect seq gaps and request `doc:sync`. Presence is best-effort and disposable. |
| A-11 | Limiter on Redis failure | **Fail-open to a per-process in-memory limiter** with the same limits, so the effective cap is at most 3× during the outage. Login and registration never hang (Redis op timeout 100 ms). Editing is never blocked by limiter failure. Losing Redis only resets counters. |
| A-12 | macOS | Per DV-1: `test-macos` (unit + int + adv on brew services) and `compose-macos` (`macos-15-intel` + Colima: compose up from empty state, smoke, e2e) run on every commit once the stack exists. Docker Desktop itself is not available on hosted runners; Colima runs the same engine and compose v2. Also: only multi-arch images (amd64 + arm64), no host-path bind mounts, LF line endings enforced (`.gitattributes`), `platform` never pinned, and no Linux-only shell in scripts (Node scripts, not GNU tool flags). If `macos-15-intel` stops offering nested virtualization, that is reported as a blocker rather than silently dropped. |
| A-13 | PDF renderer | Headless Chromium (`playwright-core` + the bundled Chromium in the worker image). The context is `offline: true`, `page.route('**/*', abort)` except `data:`, and JavaScript is disabled. HTML comes from our own escaping serializer of the PM JSON. Images are fetched by the worker **from our MinIO by object key only** and inlined as `data:` URIs. |
| A-14 | Transport | Socket.IO **websocket-only** (no long-polling), so nginx needs no sticky sessions. Binary payloads are `Uint8Array`. |
| A-15 | Access model | Pages are private to the owner by default. Sharing is explicit per page (viewer < commenter < editor). There is **no inheritance**: a child page copies its parent's ACL at creation time. Team membership alone grants no page access (team roles `owner` and `member`; the team owner manages invitations). Only the page owner manages the ACL, protections and the ban. Editors and the owner decide suggestions. |
| A-16 | Public links | One random 32-byte token per page, read-only, revocable. It resolves to exactly that page id. It never lists children or the tree, and its image links are signed per token. |
| A-17 | Pages and trash | Trashing a page trashes its subtree. A trashed page is restorable for 30 days by its owner. Purge is a daily job on the injected clock. Moves are within the same team only. Cycles are refused with a recursive CTE under lock. |
| A-18 | Accounts | Registration by email + password (min 10 chars), with **no email verification** (the assignment does not ask for it). argon2id. Access JWT 15 min in memory. Rotating opaque refresh token in an `httpOnly; SameSite=Strict; Path=/api/auth` cookie, with family revocation on reuse. A minimal password reset by email exists so that a victim of login abuse can recover and so that its per-IP limit can be tested. |
| A-19 | Lockout-safe login | Failed-login counters are keyed by **(account, IP)** and by **IP**, with no account-wide hard lock. An attacker therefore only locks itself out. Distributed guessing is slowed by argon2 cost and per-IP limits. Responses are generic and timing-equalized (a dummy hash is computed for unknown users). |
| A-20 | Real client IP | nginx overwrites `X-Forwarded-For` with `$remote_addr`. The api trusts XFF only when the TCP peer is in `TRUSTED_PROXY_CIDRS`; a direct hit uses the socket address. IPv4-mapped IPv6 is normalized. Editing, sync and realtime are **never** IP-limited, except a generous per-IP handshake limit. |
| A-21 | Update batching | The client merges local Yjs updates for ≤ 50 ms into one outbox entry (≤ 64 KB). While offline, entries are coalesced per 5 s window. The owner copy group-commits updates arriving in the same tick per document. |
| A-22 | Rate-limited updates | They are **not** rejected. The server answers `retry` (`RATE_LIMITED`, `retryAfterMs`), the entry goes back to `pending`, and nothing is lost. |
| A-23 | Suggestions in CRDT | Marks `suggestion_insert{sid, author}` and `suggestion_delete{sid, author}` (inclusive), plus a `suggestions` row created server-side when a new `sid` first appears in a validated update. Accept: remove insert marks, delete suggestion_delete text. Reject: delete inserted text, remove delete marks. A late edit that re-introduces a decided `sid` is immediately normalized by a server follow-up update in the same transaction (the "decision enforcement" update), so everyone sees the same result. |
| A-24 | Comments | Threads are anchored by encoded Yjs relative positions (start assoc ≥ 0, end assoc < 0) and stored in Postgres. The owner copy detaches on write when the anchor range collapses (all anchored items deleted). Restore re-anchors: in version V the anchor resolves to absolute positions; after restore the content equals V, so new relative positions are created at the same positions and the thread goes `detached → open`. |
| A-25 | Version rule | A version is created when (now − first unversioned edit ≥ 10 min) **or** (now − last edit ≥ 5 min and there are unversioned edits). It is evaluated by a `version-check` outbox job rescheduled to the earliest due time. `UNIQUE(doc_id, up_to_seq)`. Manual versions are also allowed. |
| A-26 | Restore authorship | Restore is a normal new update by the restorer, plus `attribution_overrides` that map re-inserted items to their original authors and times from V. |
| A-27 | Mentions | Inline atom node `mention{mid, userId, label}`; `mid` is regenerated on paste. Comment mentions use the token `@{userId}`. Recipients must have access when the job runs. In-app delivery goes to socket room `user:<id>`, plus a REST list. |
| A-28 | Email digest | The first notification for (recipient, doc) is emailed at its due time. Later ones are collected until `last_window_start + 10 min`. `email_digests UNIQUE(recipient_id, doc_id, window_start)`, with a `pending → sending → sent` CAS. A crash between SMTP send and marking `sent` can resend once (SMTP is not transactional). Documented. |
| A-29 | Images | png, jpeg, gif or webp only (magic-byte sniffed; no SVG), ≤ `UPLOAD_MAX_BYTES`. Stored in MinIO. Served through api with a page ACL check and `nosniff`. |
| A-30 | Service admin | `users.is_service_admin`, set for emails in `SERVICE_ADMIN_EMAILS` (seed: `admin@example.test`). |
| A-31 | Manual move | The admin sets `doc_leases.handoff_to`. The holder sees it on its next renew, drains its queue, releases (`expires_at = now`), and the target acquires. If the holder is dead, the target acquires after expiry. |
| A-32 | Revocation fan-out | Commit (`acl_version++`) → `pg_notify('acl_changed')` and an adapter broadcast → **wait for acks from every live copy** (`api_instances.heartbeat_at` fresher than TTL; timeout = TTL) → respond. A copy that wakes from a freeze with a heartbeat gap > TTL **disconnects all its sockets and drops all leases before processing anything else** (self-fence on a timer that runs first after wake). Every broadcast carries `aclv`. A copy receiving a higher `aclv` re-checks its local sockets before delivering. |
| A-33 | Shared test clock and test routes | Only when `TEST_HOOKS=1` (never in the default profile or the production web build): `POST /api/test/clock {advanceMs \| setMs}` on any copy stores the offset in `test_clock` and sends `pg_notify('test_clock')`. Every api copy and worker applies it and acks. The call returns only after all live instances acked, so one call moves the clock everywhere (the skill's `clock.advance`). `GET /api/test/doc/:id` returns the server doc JSON for `settleAll`. Compose fault tests use real time. |
| A-34 | Compose `api` ×3 and copy pinning | One service `api` with `deploy.replicas: 3`. nginx 1.27 `upstream … server api:3000 resolve` with `resolver 127.0.0.11`. Instance id = container hostname. Chaos, e2e and perf locate containers with `docker compose ps -q api`. **Pinning** (the skill forbids relying on random balancing): when `NGINX_TEST_ROUTES=1`, the nginx template adds `/__copy/{1,2,3}/` routes to `${COMPOSE_PROJECT_NAME}-api-{1,2,3}`. The default profile has no such route. |
| A-35 | Seed and demo logins | `user01@example.test` … `user50@example.test` and `admin@example.test`, all with password `DemoPass123!` (documented). Fixed PRNG seed. Runs only on an empty DB. `SEED_SIZE=full` in compose. Perf uses the full seed in the separate `app_perf` database. |
| A-36 | Forbidden-package check | CI script fails if `@hocuspocus/*`, `y-websocket`, `@liveblocks/*`, `partykit`, `y-webrtc` or `@y-sweet/*` appears in the lockfile. |
| A-37 | Heavy runs | `test:stress`, chaos 3×10 min and full-seed perf are too heavy for every commit. They run at the finish line, and numbers go to §10 and the README. |
| A-38 | Node | Not fixed by the assignment: use the installed Node 24 and pnpm 12 locally, in CI and in Docker images (pinned in `engines` and `packageManager`). TypeScript 5 strict. FSD boundaries are enforced with `eslint-plugin-boundaries`. |
| A-39 | DB-level fence (defence in depth) | Besides the `FOR UPDATE` lease check in the write transaction, a `BEFORE INSERT` trigger on `doc_updates` raises `LEASE_FENCE` if `NEW.lease_epoch <> doc_leases.epoch`. `lease_events` records each epoch's start seq, so `assertInvariants` can prove no row carries an epoch lower than the one current at its insert. |
| A-40 | Web test hooks | `window.__testHooks` (only with `NEXT_PUBLIC_TEST_HOOKS=1`, tree-shaken from the production build; a CI check greps the production bundle): `docJSON()`, `outboxSize()`, `syncState()`, `leaseEpochSeen()`, `setSelection(from, to)`, `authorAt(pos)`, `rejected()`. Save indicator: `data-testid="save-state"` with `data-state` ∈ `saved \| unsaved \| offline`, plus a separate rejected-changes badge. |
| A-41 | e2e stack helpers | `stack.pause/unpause/kill/start(copy)` through `execFile('docker', …)`, each awaiting `docker inspect` state. Specs that pause or kill share one stack in `mode: 'serial'` files, with an `afterEach` that restores every copy to running. |
| A-42 | Scaffold scope | Commit 1 ships the Postgres and Redis parts of the isolated pool (guard, template DB, per-worker clones, stale cleanup, Redis prefix cleanup, leftover check). The MinIO bucket and Mailpit helpers land with the first block that needs them (api core for files, worker for mail), so no unused dependency or untested helper is committed. `pnpm build` has no real targets until api/worker/web have builds (commit 4+); the CI `build` job is wired and runs `pnpm -r --if-present build`. The web env module lives at `apps/web/src/shared/config/env.ts` (FSD `shared`), not `src/config/`. Local Node 24 / pnpm 12 (A-38). The template DB is dropped at teardown, so no `app_test_*` database survives a run. |
| A-43 | Block 2 scope and doc model | REST request/response zod schemas are written with the endpoints that use them (api core, commit 4); commit 2 ships the error contract, the socket protocol schemas and the shared rules. Documents are Yjs `XmlFragment` `default` in y-prosemirror layout. Top-level blocks carry `bid`; protected blocks carry `sid`; suggested blocks carry `sg`/`sga`; marks are `suggestionInsert`/`suggestionDelete` `{sid, author}`. Images carry a `fileId`, never a URL. Comment anchors cover one text node (a selection across blocks is clamped to its first text node by the UI). Unknown root types, node types, attributes and marks are rejected as `FOREIGN_ROOT` / `INVALID_DOCUMENT_SHAPE`. |
| A-44 | Block 3 schema decisions | Ids are `gen_random_uuid()` (Postgres 16 has no uuidv7). `seq`, `epoch`, `acl_version`, `next_seq` and Yjs client ids are `int4` (server-allocated client ids are `1..2^31-1`, enforced by CHECK), so no BigInt handling anywhere. Emails are stored lower-case (CHECK) instead of `citext`. Search uses the `simple` dictionary (language-agnostic) with a generated `tsvector` and a GIN index. Timestamps have no DB defaults: every write passes the injected clock. Prisma declares columns and keys; a second hand-written migration adds foreign keys, checks, partial indexes, the fence trigger and the append-only trigger. Tests build the template database by applying the migration SQL files directly; compose uses `prisma migrate deploy`, and CI runs that path on a fresh database. `doc_updates` is append-only (UPDATE trigger); deletes happen only through page purge cascades. A released lease with a handoff target is reserved for it for a grace period. The `test_clock` table moves to the sync block with the test routes (A-33). Seed: user #1 is `admin@example.test` (service admin), the others are `user02..user50@example.test`, all with password `DemoPass123!`; the public demo link token is `demo-public-link-token`. |
| A-45 | Block 4 API decisions | All routes live under `/api` (Swagger at `/docs`, JSON at `/docs-json`). Routes are protected by default and opt out with `@Public()`. Registration answers `EMAIL_TAKEN` with a field error (unavoidable without email verification) and is limited per IP; login, password reset and invitation acceptance never reveal whether an account exists. Access tokens are HS256 JWTs (15 min) that also check the session family is not revoked, so logout, password reset and refresh-reuse kill them immediately. Refresh tokens rotate, live in an `httpOnly; SameSite=Strict; Path=/api/auth` cookie, and a reused token revokes its whole family; two parallel refreshes with one token leave exactly one winner. Login failures are counted per (account, IP) and per IP, never per account alone. Bodies must be `application/json` (415 otherwise), strict zod objects reject unknown fields, malformed ids are 400, and a page the caller cannot read is 404, never 403. Trash is private to the page owner. A child page starts with a copy of its parent's shares. Public links carry a 256-bit token whose hash is stored, open exactly one page read-only, and die when revoked or trashed. Invitation and password-reset emails are queued in the outbox with the raw token in the payload (short-lived, consumed once) for the worker to send. |
| A-46 | Block 5 sync decisions | **Forwarding** (replaces the Redis-first idea in A-10): a copy that does not own a document sends the edit straight to the lease holder over an authenticated internal HTTP call, using the address stored in the lease row. It never depends on Redis and never waits on unrelated copies; the Redis adapter carries fan-out to clients only. **Gap repair** without Redis: every commit sends a Postgres `NOTIFY`; each copy tells its own clients the committed head (`doc:head`), and a client that is behind asks `doc:sync`. **Rejections**: a rejected update stores a content-free placeholder (filler) for its clock range, appended to the log as a `server` row and broadcast, so the same client's later independent edits still integrate while edits anchored inside the rejected text vanish identically on the server and every replica; a client rebuilds from server state + filler + its remaining unsent updates (supersedes the rebase idea in A-5). Placeholders are never written for bytes that failed to decode, for oversize updates, or for forged client ids. **Ownership**: a host stops accepting writes one renewal early (`ttl - renew`), re-checks the lease row under lock in every write transaction, and a database trigger refuses any row whose epoch is not the current one. A copy that was frozen for longer than a lease (timer gap) drops every document and disconnects all clients. Each process start gets a unique holder id. **Sockets**: websocket only, handshake authenticates the token, applies a per-IP handshake limit and refuses foreign browser origins; every message is zod-validated, requires room membership, and the handler always answers; the session is re-proven every 30 s. **Revocation** cuts the user's sockets on this copy, then calls every live copy (heartbeat within 2 x TTL) and waits; a copy that was frozen fences itself on resume. **Presence** carries a server-stamped identity and an encoded cursor, relayed through the adapter; the member list is bounded to 400 ms and falls back to this copy's sockets, so a slow or frozen copy can never fail a join. The adapter's Redis channels carry the key prefix. **Catch-up** is one binary payload (merged tail or full state) with the head sequence number, because Socket.IO refuses messages with many binary attachments. **Duplicates** are answered from the log on the receiving copy, before the rate budget, forwarding or the owner's queue. **Roles** are read in a second statement after the page lock is taken, so a write that waited out a revocation sees the new role (READ COMMITTED snapshots are per statement). Each api copy holds at most `PG_POOL_MAX` (default 10) database connections. |
| A-47 | Block 6 decisions | Owner-side **commands** (protect, unprotect, decide, restore) run on the copy that owns the document, inside its write queue and lease-locked transaction, as ordinary `server` updates written under a per-user client id (authorship stays exact) and validated like any other edit (section protection still applies; the ban is not applied to commands). Requests on other copies are forwarded over the internal channel. **Protect**: owner only, sets `sid` on whole top-level blocks, records the section and the people allowed (they must be editors). **Suggestions**: decision compare-and-set on `state = 'open'` after an early check; accepting removes the marks (text is never re-inserted) and records an authorship override so the whole accepted text, including characters others typed inside it, belongs to the suggester; a suggestion id that already has a row can never reappear in the text. **Comments**: anchored by relative positions (sent by the client as base64), one thread per selection within one text node; a thread is detached on the owner copy right after any commit that deletes text and its anchored characters are all gone; clients are told with `doc:threads` and refetch. **Versions**: manual versions on demand (one per point in history); restore replaces the document with a copy of the version as a normal update (history untouched), block ids kept, authors and times re-attached through overrides, section ids kept only when the owner restores a section that is still active, and every thread is re-anchored in the restored text. **Change summaries** between two versions come from the log (typed text from the updates, removed text read back from the document, in document order). Restore needs edit rights. |

---
| A-48 | Block 7 decisions | **Worker**: the outbox is the truth. One reconciler tick claims due rows (`SKIP LOCKED`, visibility timeout), queues each as BullMQ job `outbox-<id>` and runs handlers through the same `executeJob` the tests call directly on a manual clock. A row only becomes `done` when its handler returns; handlers are idempotent; a failure backs off `min(60 s, 2^(n-1) s)` and after `OUTBOX_MAX_ATTEMPTS` becomes `failed` (visible to admins, retryable). A job whose worker was `kill -9`-ed is handed over after about `BULLMQ_LOCK_MS` + `BULLMQ_STALLED_MS` (30 s + 15 s by default). **Time rules** (versions after 10 min of edits or 5 min quiet, 30 s mention delay, 10-min email window, 30-day trash) are computed from the injected clock; jobs that are early re-schedule themselves. **Shared test clock**: `CLOCK_MODE=controlled` plus `TEST_HOOKS=1` expose `POST /api/test/clock/advance`, which writes `test_clock` and `NOTIFY`s every api copy and worker (only registered when both flags are set; absent from OpenAPI). **Notifications**: one row per (recipient, doc, mention) via `UNIQUE`; the job re-checks that the mention is still in the text and the person can still read the page; each new notification queues one email-digest job per (person, document); a digest sends at most one email per 10-minute window (`UNIQUE (recipient_id, doc_id, window_start)`) and is held back, not dropped, when the window is still open. **Files**: images only (PNG, JPEG, GIF, WebP), type decided from the bytes, size cap `UPLOAD_MAX_BYTES`, SVG refused; image blocks carry the uploaded file's id, never a URL (shape validation requires a UUID). **Downloads** (images and exports) go through HMAC-signed links that name one object and one user and expire after `SIGNED_LINK_TTL_SEC`; access is checked when a link is issued and again when it is served; responses are `attachment` (exports) or a safe image type, `nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`. **PDF**: headless Chromium in the worker, JavaScript off, offline, every non-`data:` request aborted; images are read from storage by file id and inlined. **Search** is `tsvector` + GIN filtered by ACL in the same query; titles and text are re-indexed by an outbox job (created in the same transaction as a page create, a title change and every committed edit). **Admin** (service admins only): leases, lease transitions (a handoff records the release and the acquire), live instances, rejected updates, failed jobs with retry, and a manual move of a document to another live copy (the holder drains its queue, releases to the reserved target; the fence still decides who writes). |

## 4. Architecture

### 4.1 Stack

Postgres 16 (Prisma for schema and migrations; raw SQL for fence, CAS, outbox, search), Redis 7 (`@socket.io/redis-adapter`, presence, limiter Lua scripts, BullMQ), NestJS 10 api ×3 (REST, Swagger, Socket.IO gateway), NestJS worker (BullMQ processors, outbox reconciler), Next.js 15 / React 19 / TipTap / Yjs / TanStack Query / RHF / Tailwind / `idb`, MinIO, Mailpit, nginx 1.27, Vitest, fast-check, Playwright.

### 4.2 Folder tree

```
.github/workflows/ci.yml          CI: static, test-linux, test-macos, build, compose-linux (+e2e), compose-macos (+e2e)
apps/
  api/
    src/config/env.ts             zod env, the only process.env reader
    src/common/                   guards (http+ws), error filter, zod pipe, clock, ids, request ip
    src/infra/                    prisma, redis, socket.io adapter, bullmq, storage, mail, pg-notify
    src/modules/auth/             register, login, refresh rotation, reset, sessions
    src/modules/teams/            teams, membership, invitations
    src/modules/pages/            tree CRUD, move, direct-edit ban flag
    src/modules/trash/            trash/restore listing
    src/modules/acl/              page shares, acl_version bump, revocation fan-out
    src/modules/public-links/     token links, read-only page view
    src/modules/sync/             socket gateway, join/catch-up, write path, validation adapter
    src/modules/leases/           acquire/renew/takeover/handoff, self-fence, instance heartbeat
    src/modules/forwarding/       adapter forward + internal HTTP fallback
    src/modules/presence/         awareness relay (server-stamped identity)
    src/modules/protections/      protect/unprotect commands
    src/modules/suggestions/      decide (CAS + server update), list
    src/modules/comments/         threads, replies, resolve, detach/reattach
    src/modules/versions/         list, diff, authorship view, restore
    src/modules/search/           ACL-filtered tsvector query
    src/modules/export/           request export, signed download
    src/modules/files/            image upload/serve, signed links
    src/modules/notifications/    list/read, user room delivery
    src/modules/limits/           required + per-IP limiters, Redis Lua, local fallback
    src/modules/admin/            leases, transitions, rejected updates, failed jobs, retry, move
    src/modules/test-hooks/       /api/test/clock, /api/test/doc/:id (only registered when TEST_HOOKS=1)
    test/int/                     int tests (one Nest app + real PG/Redis)
    test/adv/                     adversarial invariant + attack suites (3 api + worker)
    test/attacker/                skill harness: stack({apis,workers}) with api(i).stop/cont/kill/restart, worker(i).kill/restart, ownerOf;
                                  client({ip,auth,apiCopy}); peer({user,apiCopy,tab}) real Socket.IO + Y.Doc + shared outbox logic;
                                  raw({auth,apiCopy}) hand-built Yjs/socket frames; burst(n,fn); settle(peers); clock.advance;
                                  stubs.mail (Mailpit by recipient); fx.team/user/page/doc; assertInvariants; flood, timed
  worker/
    src/config/env.ts
    src/infra/                    prisma, bullmq, storage, mail, chromium
    src/jobs/outbox-reconciler/   claim + enqueue, visibility timeout, dead-letter
    src/jobs/compaction/          snapshot + authorship map
    src/jobs/version-auto/        10/5-minute rule
    src/jobs/search-index/        text extraction → tsvector
    src/jobs/export/              markdown + pdf → MinIO
    src/jobs/mention-notify/      30 s delayed, existence + ACL check
    src/jobs/notify/              reply + suggestion-decision notifications
    src/jobs/email-digest/        10-minute windows, SMTP
    src/jobs/trash-purge/         30-day purge
    test/int/
  web/
    app/                          Next route files (thin)
    pages/README.md               keeps Next off src/pages
    src/app/                      providers: query, socket, sync engine, editor, styles
    src/pages/                    login, register, tree, document, history, search, admin, public
    src/widgets/                  editor, page-tree, comments-sidebar, history-panel, presence-bar, save-indicator, admin-tables, rejected-panel
    src/features/                 auth, edit (outbox/rebase/undo), suggest, decide-suggestion, comment, share, protect-section, restore-version, export, search, upload-image
    src/entities/                 user, team, page, document, suggestion, comment-thread, version, notification
    src/shared/                   ui kit, api/generated, idb, socket, lib, config (env.ts)
    e2e/                          Playwright specs + fixtures (compose project docs-e2e)
packages/
  shared/src/
    errors/                       ErrorResponse schema + codes
    schemas/                      REST + socket payload zod schemas
    schema/                       ProseMirror/TipTap node+mark spec shared by web & server
    access/                       role × action × protected × ban rules
    validation/                   decode update, touched-range analysis, verdict
    authorship/                   item→author map, overrides, merge
    anchors/                      relative-position helpers, detach/reattach
    suggestions/                  decision ops (pure Yjs transforms)
    mentions/                     parse mentions from doc + comment text
    versions/                     version rule
    state/                        update, suggestion, thread, lease machines
    protocol/                     socket event names + payload schemas
    limits/                       limit names bound to env keys
  testkit/                        pool plumbing only: env guard (_test / test:), template DBs, redis/bullmq/minio/mailpit namespacing, leftover check
infra/
  env/                            limits.test.env, limits.limiter.env overlays (same variable names as .env, DV-7)
  nginx/                          nginx.conf template (XFF overwrite, body limits, ws upgrade, test-only /__copy/N/ routes)
  db/                             prisma schema, migrations (incl. raw SQL), seed
scripts/
  ci-watch.sh                     background CI watcher
  chaos/                          pnpm chaos: seeded clients + faults + verify
  perf/                           20-editor latency + takeover p95
  stress/                         compose-level pause/kill loops; test:stress runner
  acceptance/                     AC-1..17 runner, writes results
  smoke.ts                        through-nginx smoke
  check-readme.ts, check-forbidden-deps.ts, client-check.sh
docs/                             BUGS_FOUND.md, SECURITY-TESTS.md, PERF.md
docker-compose.yml, .env.example, plan.md, README.md, CLAUDE.md, ASSIGNMENT.md
```

### 4.3 Data flow

```
browser ──https──▶ nginx ──/api, /socket.io (ws)──▶ api#1 | api#2 | api#3  (random per connection)
                   └──/──▶ web (Next)               │        │        │
api copies ◀──Redis adapter (rooms, serverSideEmit, presence)──▶ each other
api copy (lease holder for doc D) ──fenced txn──▶ Postgres (doc_updates, outbox, …)
Postgres ──NOTIFY doc_committed / acl_changed──▶ all api copies (gap repair, revocation)
worker(s) ◀── outbox reconciler (SKIP LOCKED) ──▶ BullMQ (Redis) ──▶ processors
processors ──▶ Postgres (snapshots, search, notifications) / MinIO (exports) / Mailpit (SMTP)
api ──▶ MinIO (images); downloads via api with ACL re-check
```

### 4.4 Sequences

**Edit:**
```
C (on api#2)        api#2 (non-owner)          api#1 (owner, epoch e)         Postgres
outbox.put(k,pending)
emit doc:update{k}──▶ size+rate check, zod
                     forward(serverSideEmit)──▶ enqueue per-doc queue
                                                 decode; registered clientIDs?
                                                 apply to shadow doc → verdict
                                                 BEGIN
                                                 lease FOR UPDATE (holder,epoch=e)──▶
                                                 page FOR SHARE (role, aclv, ban)──▶
                                                 dup? → return original seq
                                                 seq=counter+1; INSERT update; outbox rows;
                                                 detach threads; COMMIT──────────────▶
                                                 apply to live doc
                     ◀──────────── ack{seq} ─────
C ◀── ack{seq} ──    (state acked; outbox.delete)
                                                 broadcast doc:update{seq,aclv,epoch} via adapter
other clients on api#1..3 ◀── apply in seq order (gap → doc:sync)
```
On reject: `ack{rejected, code}` plus a `rejected_updates` row. Nothing is broadcast.

**Takeover after owner freeze:**
```
api#1 frozen (holds epoch e). Clients on api#2 forward → timeout 800 ms.
api#2: UPDATE doc_leases SET holder=me, epoch=e+1 … WHERE expires_at<$now → (after ≤ TTL) RETURNING e+1
api#2: load snapshot + tail from PG, build doc, subscribe; lease_events row; broadcast lease:changed{e+1}
clients on api#1 are stuck → socket heartbeat fails → reconnect via nginx to api#2/#3 → doc:join(lastSeq) → catch-up → resend outbox
api#1 wakes: self-fence timer (heartbeat gap > TTL) → disconnect sockets, drop leases.
Any in-flight write of api#1: lease FOR UPDATE sees epoch e+1 ≠ e → ROLLBACK (LEASE_LOST), no ack.
```

**Reconnecting client catch-up:**
```
C → doc:join{docId, tabId, lastSeq, stateVector}
S: ACL check; register (or reuse) yjs clientID; reply:
   if lastSeq ≥ latest snapshot.up_to_seq: tail updates (seq > lastSeq) from PG
   else: Y.encodeStateAsUpdate(serverDoc, sv) + headSeq
C: apply; then resend outbox entries in order (same clientUpdateIds) → dup acks return original seq
```

**Revocation:**
```
Owner → DELETE /pages/:id/shares/:user
api: BEGIN; UPDATE pages SET acl_version=acl_version+1 (row X-lock); DELETE page_access; outbox(notify); COMMIT
api: pg_notify + adapter: socketsLeave(user:U ∩ doc:D), disconnect U's doc sockets, drop U's presence
api: wait for acks from all live copies (≤ TTL) → 200 "revoked"
concurrent update by U: its txn either took FOR SHARE before the X-lock (committed + broadcast to all, U included, before response) or after (sees no role → rejected for all)
```

**Suggestion decision:**
```
Editor → POST /docs/:id/suggestions/:sid/decision{accept|reject}
api (any copy) → forward to owner → owner per-doc queue:
 BEGIN; lease fence; ACL (decider is owner/editor);
 UPDATE suggestions SET state=$s … WHERE id=$sid AND state='open' RETURNING  → 0 rows ⇒ 409 SUGGESTION_ALREADY_DECIDED{state}
 build server update (format removal / deletes) with decider's server clientID; INSERT doc_updates;
 INSERT attribution_overrides (accept); outbox(notify suggestion author); COMMIT
 broadcast update + suggestion:decided
Later update that re-adds decided sid → same txn appends normalization update.
```

---

## 5. Data model

### 5.1 Tables (all ids are uuid v7 unless noted; times are `timestamptz`)

| Table | Columns (abridged) | Constraints and indexes |
|---|---|---|
| users | id, email citext, name, password_hash, is_service_admin, created_at | UNIQUE(email) |
| refresh_tokens | id, user_id, family_id, token_hash, expires_at, used_at, revoked_at | UNIQUE(token_hash); idx(family_id) |
| password_resets | id, user_id, token_hash, expires_at, used_at | UNIQUE(token_hash) |
| teams | id, name, created_by | — |
| team_members | team_id, user_id, role | PK(team_id,user_id); CHECK role IN ('owner','member'); idx(user_id) |
| invitations | id, team_id, email, token_hash, invited_by, accepted_at, expires_at | UNIQUE(token_hash); UNIQUE(team_id,email) WHERE accepted_at IS NULL |
| pages | id, team_id, parent_id, owner_id, title, position, trashed_at, trashed_root_id, direct_edit_banned, acl_version bigint, created_at | CHECK(parent_id <> id); FK parent ON DELETE CASCADE; idx(team_id,parent_id) WHERE trashed_at IS NULL; idx(trashed_at) WHERE trashed_at IS NOT NULL |
| page_access | page_id, user_id, role, granted_by | PK(page_id,user_id); CHECK role IN ('viewer','commenter','editor'); idx(user_id) |
| page_access_log | page_id, user_id, role (nullable = revoked), acl_version | PK(page_id, acl_version, user_id) (audit replay) |
| public_links | token_hash, page_id, created_by, revoked_at | PK(token_hash); idx(page_id) |
| doc_counters | doc_id PK, next_seq bigint | CHECK(next_seq ≥ 1) |
| doc_updates | doc_id, seq, client_id uuid, client_update_id uuid, author_id, yjs_client_id bigint, lease_epoch, acl_version, kind, payload bytea, created_at | PK(doc_id,seq); UNIQUE(doc_id,client_id,client_update_id); CHECK(seq>0); CHECK(octet_length(payload) ≤ 4194304); CHECK kind IN ('client','server') |
| doc_clients | yjs_client_id bigint, doc_id, user_id, tab_id, created_at | UNIQUE(yjs_client_id); idx(doc_id,user_id); CHECK(yjs_client_id BETWEEN 1 AND 4294967295) |
| doc_leases | doc_id PK, holder text, holder_addr text, epoch bigint, expires_at, handoff_to text | CHECK(epoch ≥ 0); idx(expires_at) |
| lease_events | id, doc_id, from_holder, to_holder, epoch, reason, at | idx(doc_id, at desc) |
| api_instances | id text PK, addr, started_at, heartbeat_at | idx(heartbeat_at) |
| rejected_updates | id, doc_id, client_id, client_update_id, author_id, code, details jsonb, at | UNIQUE(doc_id,client_id,client_update_id); idx(at desc) |
| snapshots | doc_id, up_to_seq, state bytea, authorship bytea, created_at | PK(doc_id,up_to_seq) |
| versions | id, doc_id, up_to_seq, kind, label, created_by, created_at | UNIQUE(doc_id,up_to_seq); CHECK kind IN ('auto','manual','restore') |
| attribution_overrides | doc_id, client_id bigint, clock_from, clock_to, author_id, at, source_seq | PK(doc_id,client_id,clock_from); CHECK(clock_to > clock_from) |
| protected_sections | id (=sid), doc_id, created_by, from_seq, to_seq nullable | idx(doc_id) WHERE to_seq IS NULL |
| protected_section_editors | section_id, user_id | PK(section_id,user_id) |
| suggestions | id (=sid), doc_id, author_id, state, decided_by, decided_at, decided_seq, created_seq | CHECK state IN ('open','accepted','rejected'); CHECK((state='open') = (decided_at IS NULL)); idx(doc_id,state) |
| comment_threads | id, doc_id, state, anchor_start bytea, anchor_end bytea, quote, created_by, resolved_by, detached_at_seq | CHECK state IN ('open','resolved','detached'); idx(doc_id,state) |
| comments | id, thread_id, author_id, body, created_at | idx(thread_id,created_at) |
| mentions_seen | doc_id, mention_id, recipient_id, first_seq | PK(doc_id,mention_id,recipient_id) |
| notifications | id, recipient_id, doc_id, kind, mention_id, dedupe_key, payload jsonb, read_at, emailed_at, created_at | UNIQUE(recipient_id,dedupe_key); UNIQUE(doc_id,mention_id,recipient_id) WHERE kind='mention'; CHECK kind IN ('mention','reply','suggestion_decided'); idx(recipient_id,created_at desc) |
| email_digests | id, recipient_id, doc_id, window_start, state, sent_at | UNIQUE(recipient_id,doc_id,window_start); CHECK state IN ('pending','sending','sent') |
| outbox | id bigserial, kind, dedupe_key, payload jsonb, state, run_after, claimed_until, attempts, last_error, created_at | CHECK state IN ('pending','done','failed') (the skill's job invariant; "in flight" = `pending` with `claimed_until > now`); CHECK(attempts ≥ 0); UNIQUE(kind,dedupe_key) WHERE state='pending'; idx(run_after) WHERE state='pending'; idx(state) WHERE state='failed' |
| test_clock | id smallint PK CHECK(id=1), offset_ms bigint | exists only in test-mode migrations applied by testkit (A-33) |
| search_docs | doc_id PK, team_id, title, body_text, tsv tsvector, indexed_seq | GIN(tsv); CHECK(indexed_seq ≥ 0) |
| files | id, page_id, object_key, mime, size, uploaded_by | UNIQUE(object_key); CHECK mime IN (png, jpeg, gif, webp) |
| exports | id, page_id, requested_by, format, state, file_key, error | CHECK format IN ('md','pdf'); CHECK state IN ('pending','ready','failed') |

`outbox.id` is a bigserial: gaps are harmless because it is only an identity, not an order. `seq` never uses a sequence.

### 5.2 Raw SQL

**Fenced write** (one transaction per group commit; `$me`, `$epoch` and `$now` come from the owner):
```sql
SELECT holder, epoch FROM doc_leases WHERE doc_id = $1 FOR UPDATE;
-- in code: holder = $me AND epoch = $epoch, else ROLLBACK → LEASE_LOST (no ack, drop doc)
SELECT p.acl_version, p.owner_id, p.direct_edit_banned, p.trashed_at, pa.role
  FROM pages p LEFT JOIN page_access pa ON pa.page_id = p.id AND pa.user_id = $author
 WHERE p.id = $1 FOR SHARE OF p;
-- in code: aclv equals cached → verdict stands; else recompute verdict with fresh role / protections
```

**DB-level fence trigger** (A-39; the second line of defence if code forgets the check):
```sql
CREATE FUNCTION doc_updates_fence() RETURNS trigger AS $$
BEGIN
  IF NEW.lease_epoch IS DISTINCT FROM (SELECT epoch FROM doc_leases WHERE doc_id = NEW.doc_id) THEN
    RAISE EXCEPTION 'LEASE_FENCE' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER doc_updates_fence BEFORE INSERT ON doc_updates
  FOR EACH ROW EXECUTE FUNCTION doc_updates_fence();
```

**Idempotent insert:**
```sql
SELECT seq FROM doc_updates WHERE doc_id=$1 AND client_id=$2 AND client_update_id=$3;  -- hit → ack original seq
UPDATE doc_counters SET next_seq = next_seq + 1 WHERE doc_id = $1 RETURNING next_seq - 1 AS seq;
INSERT INTO doc_updates (doc_id, seq, client_id, client_update_id, author_id, yjs_client_id,
                         lease_epoch, acl_version, kind, payload, created_at)
VALUES ($1,$seq,$2,$3,$4,$5,$epoch,$aclv,'client',$6,$now)
ON CONFLICT (doc_id, client_id, client_update_id) DO NOTHING RETURNING seq;
```
An update whose structs and delete set the shadow doc already fully covers (`Y.diffUpdate` against the state vector is empty, and the delete set is already applied) writes nothing and acks with `{seq: head, duplicate: true}`.

**Lease acquire / takeover / renew / release:**
```sql
INSERT INTO doc_leases (doc_id, holder, holder_addr, epoch, expires_at)
VALUES ($1, $me, $addr, 1, $now + $ttl)
ON CONFLICT (doc_id) DO UPDATE
   SET holder = $me, holder_addr = $addr, epoch = doc_leases.epoch + 1,
       expires_at = $now + $ttl, handoff_to = NULL
 WHERE doc_leases.expires_at < $now
    OR (doc_leases.handoff_to = $me AND doc_leases.holder IS NULL)
RETURNING epoch;
-- renew
UPDATE doc_leases SET expires_at = $now + $ttl
 WHERE doc_id = $1 AND holder = $me AND epoch = $epoch RETURNING handoff_to;
-- release (handoff / idle)
UPDATE doc_leases SET holder = NULL, expires_at = $now
 WHERE doc_id = $1 AND holder = $me AND epoch = $epoch;
```

**Suggestion decision:**
```sql
UPDATE suggestions SET state = $2, decided_by = $3, decided_at = $now, decided_seq = $seq
 WHERE id = $1 AND doc_id = $doc AND state = 'open'
RETURNING id;   -- 0 rows → SELECT state → 409 SUGGESTION_ALREADY_DECIDED
```

**ACL change** (revocation or role change):
```sql
UPDATE pages SET acl_version = acl_version + 1 WHERE id = $1 RETURNING acl_version;
DELETE FROM page_access WHERE page_id = $1 AND user_id = $2;   -- or upsert role
INSERT INTO page_access_log (page_id, user_id, role, acl_version) VALUES ($1, $2, NULL, $v);
```

**Outbox claim** (reconciler, every `OUTBOX_POLL_MS`, any number of workers):
```sql
WITH c AS (
  SELECT id FROM outbox
   WHERE state = 'pending' AND run_after <= $now
     AND (claimed_until IS NULL OR claimed_until < $now)
   ORDER BY run_after, id LIMIT $batch
   FOR UPDATE SKIP LOCKED)
UPDATE outbox o SET claimed_until = $now + $visibility, attempts = o.attempts + 1
  FROM c WHERE o.id = c.id
RETURNING o.id, o.kind, o.payload, o.attempts;
-- then queue.add(kind, payload, { jobId: String(id) })
-- done:   UPDATE outbox SET state='done' WHERE id=$1 AND state='pending'
-- failed: attempts ≥ max → state='failed', last_error; admin retry → state='pending', attempts=0, claimed_until=NULL
```
Because a claim expires after `visibility`, a row whose BullMQ job vanished in a `FLUSHALL` is re-claimed and re-enqueued with the same `jobId`. Handlers are idempotent through DB constraints.

**Search** (ACL in the same query):
```sql
SELECT s.doc_id, ts_headline('simple', s.body_text, q) AS snippet, ts_rank(s.tsv, q) AS rank
  FROM search_docs s
  JOIN pages p ON p.id = s.doc_id AND p.trashed_at IS NULL
  LEFT JOIN page_access pa ON pa.page_id = p.id AND pa.user_id = $user
 , websearch_to_tsquery('simple', $q) q
 WHERE s.tsv @@ q AND (p.owner_id = $user OR pa.user_id IS NOT NULL)
 ORDER BY rank DESC LIMIT $limit OFFSET $offset;
```

**Move-cycle check:** a recursive CTE walks the ancestors of the new parent under `FOR UPDATE` of the team's page rows touched, and refuses with `PAGE_MOVE_CYCLE` if the page appears.

---

## 6. Environment

Profiles: **default** (`.env.example`, compose), **test** (loose limits; acceptance never trips them), **limiter** (strict; `ta/rate-limit-*.adv.spec.ts`). "—" = same as default. Sensitive variables have no default; `.env.example` holds safe placeholders.

| Variable | Purpose | Sens. | Default | Used by | test | limiter |
|---|---|---|---|---|---|---|
| NODE_ENV | runtime mode | n | production | api, worker, web | test | test |
| LOG_LEVEL | pino level | n | info | api, worker | warn | warn |
| HTTP_PORT | host port for nginx | n | 8080 | compose | 18080 | — |
| POSTGRES_USER | db user | n | app | compose | — | — |
| POSTGRES_PASSWORD | db password | **y** | — | compose | placeholder | — |
| POSTGRES_DB | db name | n | app | compose | app_test_* (per worker) | — |
| DATABASE_URL | Prisma/pg url | **y** | — | api, worker, seed | template-derived | — |
| TEST_DATABASE_ADMIN_URL | url used to create/drop test DBs | **y** | — | testkit | required | — |
| REDIS_URL | Redis | n | redis://redis:6379 | api, worker | redis://localhost:6379 | — |
| REDIS_CHAOS_URL | dedicated Redis for FLUSHALL tests | n | — (unset) | testkit | redis://localhost:6380 | — |
| REDIS_KEY_PREFIX | key namespace | n | app: | api, worker | test:<run>:<w>: | — |
| BULLMQ_PREFIX | queue namespace | n | bull | worker, api | test:<run>:<w>:bull | — |
| REDIS_OP_TIMEOUT_MS | limiter op timeout before fallback | n | 100 | api | — | — |
| S3_ENDPOINT | MinIO url | n | http://minio:9000 | api, worker | http://localhost:9000 | — |
| S3_REGION | region | n | us-east-1 | api, worker | — | — |
| S3_BUCKET | bucket | n | docs | api, worker, minio-init | test-<run> | — |
| S3_ACCESS_KEY | MinIO key (= MINIO_ROOT_USER in compose) | **y** | — | api, worker, minio | placeholder | — |
| S3_SECRET_KEY | MinIO secret | **y** | — | api, worker, minio | placeholder | — |
| SMTP_HOST | Mailpit host | n | mailpit | worker, api | localhost | — |
| SMTP_PORT | SMTP port | n | 1025 | worker, api | 1025 | — |
| MAILPIT_API_URL | Mailpit API for tests | n | http://localhost:8025 | testkit, e2e | — | — |
| MAIL_FROM | sender | n | docs@example.test | worker, api | — | — |
| PORT | api listen port | n | 3000 | api | 0 (ephemeral) | — |
| INTERNAL_PORT | internal forward port | n | 3001 | api | 0 | — |
| INTERNAL_SECRET | auth for internal forward | **y** | — | api | random | — |
| INSTANCE_ID | copy id | n | hostname | api | api-1..3 | — |
| PUBLIC_APP_URL | links in emails | n | http://localhost:8080 | api, worker | — | — |
| CORS_ORIGINS | CORS + socket origin allowlist (csv) | n | http://localhost:8080 | api | http://localhost:18080 | — |
| TRUSTED_PROXY_CIDRS | peers whose XFF is trusted | n | 172.16.0.0/12,10.0.0.0/8 | api | 127.0.0.1/32 | — |
| BODY_LIMIT_BYTES | JSON body cap | n | 1048576 | api, nginx | — | — |
| UPLOAD_MAX_BYTES | image cap | n | 10485760 | api, nginx | — | 65536 |
| JWT_ACCESS_SECRET | access JWT HMAC key | **y** | — | api | random | — |
| ACCESS_TOKEN_TTL_SEC | access TTL | n | 900 | api | — | 30 |
| REFRESH_TOKEN_TTL_SEC | refresh TTL | n | 2592000 | api | — | — |
| FILE_URL_SECRET | signed-link HMAC key | **y** | — | api | random | — |
| FILE_URL_TTL_SEC | signed link TTL | n | 300 | api | — | 5 |
| ARGON2_MEMORY_KIB | hash cost | n | 19456 | api, seed | 4096 | 4096 |
| SERVICE_ADMIN_EMAILS | admins (csv) | n | admin@example.test | api, seed | per test | — |
| LEASE_TTL_MS | lease length | n | 3000 | api | — | — |
| LEASE_RENEW_MS | renewal interval (ttl/3) | n | 1000 | api | — | — |
| LEASE_POLL_MS | takeover poll | n | 500 | api | 200 | — |
| FORWARD_TIMEOUT_MS | forward ack timeout | n | 800 | api | 500 | — |
| INSTANCE_HEARTBEAT_MS | api_instances heartbeat | n | 1000 | api | — | — |
| LIMIT_UPDATES_PER_SEC | per-user update rate | n | 30 | api | 1000 | 5 |
| LIMIT_UPDATES_BURST | bucket size | n | 60 | api | 5000 | 5 |
| LIMIT_UPDATE_MAX_BYTES | update size | n | 262144 | api, web | 1048576 | 2048 |
| LIMIT_LOGIN_PER_ACCOUNT_IP | failed logins / window per (account, IP) | n | 5 | api | 1000 | 3 |
| LIMIT_LOGIN_WINDOW_SEC | login window | n | 900 | api | — | 10 |
| LIMIT_REGISTER_PER_HOUR | registrations per IP | n | 10 | api | 10000 | 3 |
| LIMIT_INVITES_PER_HOUR | invitations per user | n | 50 | api | 10000 | 3 |
| IP_LIMIT_LOGIN_PER_MIN | per-IP login attempts | n | 30 | api | 100000 | 10 |
| IP_LIMIT_PASSWORD_RESET_PER_HOUR | per-IP reset requests | n | 5 | api | 10000 | 3 |
| IP_LIMIT_UPLOAD_PER_MIN | per-IP uploads | n | 30 | api | 10000 | 3 |
| IP_LIMIT_SEARCH_PER_MIN | per-IP searches | n | 120 | api | 100000 | 5 |
| IP_LIMIT_EXPORT_PER_HOUR | per-IP exports | n | 30 | api | 10000 | 3 |
| IP_LIMIT_WS_HANDSHAKE_PER_MIN | per-IP socket handshakes | n | 600 | api | 100000 | 10 |
| LIMITER_FAIL_MODE | `local` fallback (A-11) | n | local | api | — | — |
| LIMIT_PROFILE | selects the `infra/env/limits.<profile>.env` overlay in compose (DV-7); not read by the apps | n | (unset → `.env` only) | compose, e2e, stress | test | limiter |
| NGINX_TEST_ROUTES | enables `/__copy/N/` pinning routes (A-34) | n | 0 | nginx | 1 | 1 |
| COMPOSE_PROJECT_NAME | names the replica containers for pinning | n | (directory name) | nginx, e2e, stress, perf | docs-e2e / docs-stress | — |
| CLOCK_MODE | system / controlled | n | system | api, worker | controlled | controlled |
| TEST_HOOKS | expose /__test routes | n | 0 | api, worker | 1 | 1 |
| MIGRATE_ON_START | migrate in `migrate` service | n | 1 | migrate | 0 | 0 |
| SEED_SIZE | none / small / full | n | full | migrate | none | none |
| OUTBOX_POLL_MS | reconciler interval | n | 500 | worker | 100 | — |
| OUTBOX_VISIBILITY_MS | claim timeout | n | 30000 | worker | 2000 | — |
| OUTBOX_MAX_ATTEMPTS | before `failed` | n | 5 | worker | 3 | — |
| WORKER_CONCURRENCY | per processor | n | 4 | worker | — | — |
| COMPACTION_EVERY_N_UPDATES | trigger | n | 200 | api | 20 | — |
| VERSION_ACTIVE_MS | 10-min rule | n | 600000 | worker | — (clock) | — |
| VERSION_IDLE_MS | 5-min rule | n | 300000 | worker | — | — |
| MENTION_DELAY_MS | 30 s rule | n | 30000 | api | — | — |
| DIGEST_WINDOW_MS | 10-min email window | n | 600000 | worker | — | — |
| TRASH_RETENTION_DAYS | 30 d | n | 30 | worker, api | — | — |
| PDF_TIMEOUT_MS | render timeout | n | 20000 | worker | — | — |
| CHROMIUM_PATH | browser binary | n | (playwright default) | worker | — | — |
| API_INTERNAL_URL | Next server → api | n | http://nginx/api | web | — | — |
| NEXT_PUBLIC_API_URL | browser api base | n | /api | web | — | — |
| NEXT_PUBLIC_WS_PATH | socket path | n | /socket.io | web | — | — |
| NEXT_PUBLIC_TEST_HOOKS | `window.__testHooks` | n | 0 | web | 1 (e2e build) | — |
| NEXT_PUBLIC_MAX_UPDATE_BYTES | client mirror of size limit | n | 262144 | web | 1048576 | — |
| STRESS_ITERATIONS | loop count | n | 3 | testkit | 3 (stress: 20) | — |
| TEST_RUN_ID | namespace | n | generated | testkit | — | — |
| CHAOS_SEED | PRNG seed | n | 1 | chaos | — | — |
| CHAOS_CLIENTS | virtual clients | n | 20 | chaos | — | — |
| CHAOS_DURATION_SEC | run length | n | 600 | chaos | 60 | — |
| CHAOS_COMPOSE_PROJECT | target project | n | docs-stress | chaos, stress | — | — |
| CHAOS_BASE_URL | nginx url | n | http://localhost:18081 | chaos | — | — |
| PERF_EDITORS | concurrent editors | n | 20 | perf | — | — |
| PERF_DURATION_SEC | run length | n | 60 | perf | — | — |
| PERF_BUDGET_ACK_MS | p95 budget | n | 100 | perf | — | — |
| PERF_BUDGET_FANOUT_MS | p95 budget | n | 150 | perf | — | — |
| PERF_BUDGET_TAKEOVER_MS | budget | n | 5000 | perf | — | — |
| PERF_COMPOSE_PROJECT | perf stack | n | docs-perf | perf | — | — |

Each app parses only its own subset in `src/config/env.ts`. The chaos and perf scripts have `scripts/{chaos,perf}/src/config/env.ts`. Web validates server and `NEXT_PUBLIC_*` variables separately.

---

## 7. Threat model

**Assets:** document content and history, authorship integrity, ACL/protection state, accounts and sessions, exported files and images, notification and email channel, service availability for other users.

**Attackers:** an anonymous internet client; a logged-in user without access to a page; a commenter or viewer trying to write; an editor bypassing protections or the ban; a revoked user; a public-link holder; a malicious client speaking raw Socket.IO and Yjs; a stale or frozen api copy (fault, not malice); one IP flooding.

| # | Abuse case | Mitigation | Test |
|---|---|---|---|
| T-1 | Per-IP flood on login/register/search/export/upload/handshake starves others | Redis atomic per-IP counters behind nginx real IP | A `ta/rate-limit-ip.adv.spec.ts` (attacker 127.0.0.2 floods; 127.0.0.3/4 get 2xx with p95 < 200 ms; `Retry-After` correct) |
| T-2 | Lockout abuse: fail victim's logins from another IP | (account, IP) keying, no account-wide lock | same file: victim from a fresh IP logs in |
| T-3 | XFF / X-Real-IP / Forwarded spoofing to evade or frame | nginx overwrites XFF; api trusts it only from trusted peers; direct hit ignores headers | same file: rotating spoofed headers do not reset the counter; spoofing a victim IP does not fill its bucket |
| T-4 | Limiter races / window edges / key growth / IPv6 | Lua INCR+PEXPIRE atomic; TTL on every key; IPv4-mapped normalized | same file |
| T-5 | Redis down during auth | fail-open to local limiter, 100 ms timeout | same file + `ta/redis-loss.adv.spec.ts` |
| T-6 | Required limits bypassed across 3 copies (updates/s, size, login, register, invites) | shared Redis counters; size checked before decode at socket layer and nginx | A `ta/rate-limit-required.adv.spec.ts` (flood through nginx; total allowed ≤ limit) |
| T-7 | Token attacks: tampered, `alg:none`, wrong secret, expired, other user's, refresh reuse, replay after logout | jose verify with fixed alg; refresh family revocation | A `ta/auth-attacks.adv.spec.ts` |
| T-8 | Account enumeration via login/register/reset responses and timing | generic errors, dummy hash | same |
| T-9 | Missing auth on any route | global guard + `@Public()` allowlist | A `ta/inv12-idor.adv.spec.ts` iterates the OpenAPI route table → 401 |
| T-10 | Mass assignment (`role`, `ownerId`, `isServiceAdmin`) | strict zod (`.strict()`) | A `ta/input-fuzz.adv.spec.ts` |
| T-11 | Smuggled update into protected section | server validator on decoded content | A `ta/inv05-smuggled-updates.adv.spec.ts` |
| T-12 | Commenter/viewer writes via raw socket | role check in fenced txn | same |
| T-13 | Direct edit under ban (fake suggestion mark, deleting others' text, removing someone else's suggestion mark) | ban rules A-4 | same |
| T-14 | Forged `clientID` (claim another user's id to steal authorship) | server-allocated ids bound to user | same + `ta/sockets-attacks.adv.spec.ts` |
| T-15 | Client-set `sid` attribute, attribution marks, `suggestion` mark with someone else's author | validator: owner-only `sid`; mark author must equal sender for new sids | same |
| T-16 | Oversized, corrupt, truncated or deeply nested Yjs payload; decode bomb | size cap before decode; decode in try → `INVALID_UPDATE`; struct-count cap | same + `ta/input-fuzz.adv.spec.ts` (random bytes fuzz, never crashes the owner) |
| T-17 | Stale lease holder writes after wake | epoch fence in PG; self-fence | A `ta/inv02-frozen-owner.adv.spec.ts`; I `ti/lease.int.spec.ts` |
| T-18 | Forged internal forward (direct POST to internal port) | internal port bound to compose network; `INTERNAL_SECRET`; owner re-validates everything | A `ta/sockets-attacks.adv.spec.ts` (no secret → 401; with secret still validated) |
| T-19 | IDOR via REST (page, tree, versions, comments, suggestions, shares, files, exports, notifications) | `AccessGuard` per resource → page → ACL | A `ta/inv12-idor.adv.spec.ts` |
| T-20 | IDOR via sockets (join, sync, awareness, decide, other user's room) | `doc:join` ACL; rooms server-assigned; events need joined room | A `ta/sockets-attacks.adv.spec.ts` |
| T-21 | IDOR via search, export, history, comments | ACL in SQL; export ACL at issue and serve | A `ta/inv12-idor.adv.spec.ts` |
| T-22 | Public link escalation to children, siblings, history, comments, writes | token → single page id, read-only routes only | same |
| T-23 | Signed-link leak/replay after revocation | short TTL + ACL check at serve | A `ta/files-ssrf-xss.adv.spec.ts` |
| T-24 | SSRF through PDF export (image `src` to http://169.254.169.254, file://, minio admin) | offline context, route abort, only object keys from our bucket | I `wi/export.int.spec.ts` + A `ta/files-ssrf-xss.adv.spec.ts` (local canary HTTP server must receive 0 requests) |
| T-25 | Malicious upload (SVG/HTML disguised, polyglot, huge) | magic-byte sniff, allowlist, size cap, `nosniff`, attachment | A `ta/files-ssrf-xss.adv.spec.ts` |
| T-26 | Stored XSS: `javascript:` links, HTML in titles/comments/mention labels, export HTML | schema-only rendering, link sanitizer, escaping serializer, CSP | U `sh/schema/link-sanitize.spec.ts`; A `ta/files-ssrf-xss.adv.spec.ts` (exported md/pdf HTML escaped); E `e2e/app-flows.e2e.ts` (payload renders as text, no dialog) |
| T-27 | Revoked user keeps receiving traffic | A-32 fan-out and self-fence | A `ta/inv06-revocation.adv.spec.ts` |
| T-28 | Socket message flood / huge awareness state | per-socket event rate, awareness size cap | A `ta/sockets-attacks.adv.spec.ts` |
| T-29 | Slowloris / many connections | nginx timeouts, limit_conn | A `ta/rate-limit-ip.adv.spec.ts` (other clients stay responsive) |
| T-30 | CORS / origin on handshake | allowlist | A `ta/sockets-attacks.adv.spec.ts`, `ta/input-fuzz.adv.spec.ts` |
| T-31 | Error leakage (stack, SQL, Prisma) | global filter | A `ta/input-fuzz.adv.spec.ts` |
| T-32 | `tsquery` syntax / SQL in search (`'`, `&`, `\|`, `:*`, `!`) | `websearch_to_tsquery`, parameterized | A `ta/input-fuzz.adv.spec.ts` |
| T-33 | Mention of a non-member / user without page access | mention notify checks access; comment-token mention of a non-member → `MENTION_TARGET_INVALID` | A `ta/input-fuzz.adv.spec.ts`, `ta/inv11-comments-mentions.adv.spec.ts` |
| T-34 | File name `../`, MIME mismatch | object keys are server-generated ids; original name only in `Content-Disposition` (RFC 5987-encoded); mismatch → 415 | A `ta/files-ssrf-xss.adv.spec.ts` |
| T-35 | Handshake flood from one IP drops others' live sockets | per-IP handshake limiter applies only to new handshakes | A `ta/rate-limit-ip.adv.spec.ts` (existing peers on other IPs keep receiving updates) |
| T-36 | Woken stale owner writes through the internal forward path | owner re-checks the lease; DB fence trigger | A `ta/inv02-frozen-owner.adv.spec.ts` (`raw` fires an internal write at the woken copy) |
| T-37 | Mass assignment of `authorId`, `ownerId`, `role`, `state`, `seq`, `leaseEpoch`, `createdAt` | strict zod; server-derived fields | A `ta/input-fuzz.adv.spec.ts` |
| T-38 | Role matrix abuse: viewer comments, editor decides under forbidding rules, non-owner protects/bans | shared access rules on every route and socket event | A `ta/inv12-idor.adv.spec.ts` (role sweep) |
| T-39 | Limits collateral damage: the 20-editor run, chaos and perf from one machine under the `test` profile | edits never IP-limited (A-20) | A `ta/rate-limit-ip.adv.spec.ts` (20 peers from 127.0.0.1 under the test profile, zero 429s); C; P |

---

## 8. Test plan

### 8.1 Tiers

| Script | Scope | Budget |
|---|---|---|
| `test:unit` | shared pure functions (fast-check property tests: validator, access matrix, state machines, authorship, anchors, own-undo, suggestion ops), api/worker `domain/`, web `model/` | < 30 s |
| `test:int` | one Nest app (api or worker) + real PG, Redis, MinIO, Mailpit; controlled clock; **≈ 10 s per file** | < 3 min |
| `test:adv` | `apps/api/test/attacker` stack: 3 api child processes (ephemeral ports) + 1–3 workers + real nginx for IP tests; `SIGSTOP`/`SIGCONT` = `docker pause`, `SIGKILL` = `kill -9`; real malicious HTTP, Socket.IO and Yjs clients; invariants 1–12; **≈ 30 s per file** | < 5 min |
| `test:e2e` | Playwright against compose project `docs-e2e` (tmpfs PG, `NEXT_PUBLIC_TEST_HOOKS=1`, `LIMIT_PROFILE=test`, `NGINX_TEST_ROUTES=1`), several contexts; real `docker pause`/`kill` in E2E-2 | < 8 min |
| `test:stress` | adv with `STRESS_ITERATIONS=20`, `scripts/stress/compose-faults.ts` (pause loop, kill+flush loop on `docs-stress`), `pnpm chaos` seeds 1/2/3 × 600 s | finish line |

### 8.2 Isolated test data pool

- `packages/testkit/src/env.ts` refuses to run unless the DB name matches `^app_test_` and the Redis prefix starts with `test:`.
- `globalSetup`: drop `app_test_*` databases older than 1 h (crash leftovers); migrate `app_test_template` once per run.
- Each Vitest worker: `CREATE DATABASE app_test_<runId>_<worker> TEMPLATE app_test_template`. `globalTeardown` drops all of this run's databases.
- Fixtures (DV-8): `fx.team()`, `fx.user(role)`, `fx.page({ protected?, directEditBan? })`, `fx.doc(text)`, with unique suffixes. Each test creates only its 2–3 users, one team and one page. E2E fixtures create data through the API and log in through the API into `storageState`; only the login/registration specs use the login UI.
- Redis prefix and BullMQ prefix `test:<runId>:<worker>:`, deleted by `SCAN`+`UNLINK` at teardown. FLUSHALL tests use `REDIS_CHAOS_URL` (a dedicated instance on port 6380; CI runs a second service).
- MinIO bucket `test-<runId>-<worker>`, emptied and removed at teardown. Mailpit is queried by unique recipient and never wiped.
- e2e and stress: `docker compose -p docs-e2e` / `-p docs-stress` with PG on tmpfs, `down -v --remove-orphans` in `finally`.
- `scripts/check-leftovers.ts` runs after every test command (a `posttest:*` hook and the final CI step). It fails if any `app_test_*` database, `test:*` key, `test-*` bucket or `docs-e2e` / `docs-stress` project remains.

### 8.3 `assertInvariants(docId, peers)` (`apps/api/test/attacker`, as specified by the skill)

It runs after `settle(peers)`, the only convergence sync point (every outbox empty or entries `rejected`, and every peer holds the server's state vector), and recomputes everything from Postgres:

1. **Convergence:** every peer's `json()` = server doc = full replay of `doc_updates` = latest snapshot + tail, **including authorship**.
2. **Durability:** every update a peer saw `acked` exists in `doc_updates`.
3. **Log:** seqs `1..last_seq` without gaps; `(client_id, client_update_id)` unique; no payload stored twice (hash).
4. **Fencing:** no row has a `lease_epoch` lower than the epoch current at its insert (`lease_events` start seqs + the A-39 trigger).
5. **Legality:** `auditLog(doc)` replays each stored update through the shared validator against the state and ACL/protections at its seq → all allowed.
6. **Suggestions:** each in exactly one state; every accepted suggestion's text is authored by the suggester; no text carries a decided suggestion's mark.
7. **Threads:** `open`/`resolved` only if the anchor range exists; `detached` only if it does not.
8. **Jobs:** each outbox row is `done`, `pending` or `failed` (visible to admin); notifications unique per `(doc, mention, recipient)`.

E2E uses the browser counterpart `settleAll(pages)`: outboxes empty and every `__testHooks.docJSON()` deep-equals `GET /api/test/doc/:id`.

### 8.4 Concrete attack and invariant scenarios

The scenarios are in §1.7 (INV rows) and §7 (T rows). Highlights:

- **inv01:** 20 sim clients round-robin over 3 copies. Each does 30 random insert/delete ops at random positions of one paragraph. Every 5 ops a random client drops its socket for 0–300 ms (polled, no sleeps: reconnect is awaited by event). Repeat `STRESS_ITERATIONS`.
- **inv02:** `api(ownerOf(doc)).stop()` (SIGSTOP) while 5 peers type, wait until `ownerOf` changes, keep typing, `.cont()`. Immediately `raw` fires a write at the woken copy's internal path. Assert zero rows with the stale epoch after the takeover, that the woken copy answered `LEASE_LOST`, that everything acked earlier is present, and that peers converge.
- **inv03:** On ack of update *u*, `SIGKILL` the owner and `FLUSHALL` the chaos Redis. Assert *u* is present after takeover for every client and that takeover is < 5 s. Also: an unacked entry in a sim client outbox is resent once.
- **inv04:** Record 50 updates from 3 peers. `raw` sends the batch 10× across all 3 copies in shuffled order, **including partial overlaps** (sub-ranges and merged updates). Assert the doc equals the single-send doc and that the `doc_updates` count and head seq are unchanged.
- **inv05:** `raw` builds Yjs updates by hand: (a) text inside an `sid` block; (b) a commenter's insert; (c) a plain insert under the ban; (d) one update touching an allowed and a protected block; (e) `sid` attribute removal by an editor; (f) items under another user's `clientID`; (g) a corrupt payload. Assert each is rejected whole with a code, no row exists, `rejected_updates` has a row, and **no other peer receives a byte of it** (`events()` on a peer per copy), while later legitimate updates still arrive.
- **inv06:** Loop: the victim streams updates; the owner revokes. Record the response time T. Assert there is no seq authored by the victim with commit after T, that the victim's sockets received nothing after T (updates, awareness, comment events), that search and export return 404/403, and that every client agrees on whether a borderline update exists.
- **inv07:** N parallel accept/reject requests through different copies. Assert exactly one 200 and the rest `409 SUGGESTION_ALREADY_DECIDED` with the same state, and identical docs everywhere. Then accept racing with an edit inside the suggestion: identical docs, and no mark left.
- **inv08:** Two sims alternate character inserts in one sentence, then each undoes. Each sees only the other's text remain. Converged.
- **inv09:** Writers keep going while compaction jobs run. `SIGKILL` the worker at an injected hook point (before the snapshot insert), restart it, and compact again. Snapshot + tail equals the full replay, and the authorship map is equal.
- **inv10:** Two sims go offline (sockets closed, outbox accumulates via clock +1 h). The owner protects the section. The sims reconnect. The allowed (outside-section) edits are present, the in-section ones are `rejected` in the author's outbox with `SECTION_PROTECTED`, and there are no duplicate texts.
- **inv11:** A thread survives 200 concurrent edits around it, goes `detached` on full deletion, and returns to `open` with the same quote after restore. A mention update is replayed 5× with 3 workers, a re-enqueue after FLUSHALL gives 1 notification, a mention deleted at +29 s gives 0, and a recipient revoked at +10 s gives 0.
- **inv12 (route sweep):** iterate the Nest route table and the gateway handlers. Unauthenticated → 401. Admin routes for a normal user → 403. Page-scoped routes for an outsider → 403/404 with the same body shape. IDOR on every channel: page by id; search incl. filtering by P; export, version history, version diff and authorship; comments; socket subscribe, awareness and cursor events; signed file/export link issued to someone else; public link to P's child or sibling → 404. Role matrix: commenter cannot edit, viewer cannot comment, editor cannot touch protected sections, non-owner cannot protect or ban.
- **Input (table-driven per endpoint group and socket event):** empty/oversized/malformed JSON, wrong content type, `__proto__`; unknown ids; negative/huge/fractional seqs and cursors; corrupt/truncated/oversize Yjs (413, shared shape); invalid email/role; mention of a non-member; tsquery and SQL in search. Every error matches the shared schema and is declared in OpenAPI; never a 500.

### 8.5 E2E flake gate

- `playwright.config.ts`: `retries: 0`, `fullyParallel: true`, `forbidOnly: true`, `trace`/`video: 'retain-on-failure'`, `actionTimeout: 5_000`, `expect.timeout: 5_000`. Projects: `desktop` and `mobile-375`.
- Forbidden: `waitForTimeout`/`setTimeout`, `retries > 0`, `fixme`/`skip`, `networkidle`, coordinate clicks, `nth()`/CSS chains, `fill()` on contenteditable, shared users/pages, assertions on vanishing toasts, reading state before a sync point. A lint rule (`no-restricted-syntax` / `no-restricted-properties` in `apps/web/e2e`) fails on the first four.
- Sync points only (skill table): `outboxSize()===0` plus `save-state[data-state=saved]`; `settleAll`; named `remote-cursor` visible; `expect.poll(ownerOf) !== old`; `setOffline` plus `data-state=offline`; job effects polled (thread state, Mailpit by recipient); time rules via `POST /api/test/clock`.
- Transient states are asserted only while their cause is held (unsaved while paused/killed; outbox > 0 while offline).
- Gate before committing a new or changed spec: `pnpm test:e2e --grep "<spec>" --repeat-each=10 --workers=4` → 10/10, with the result written in the commit body.
- A flake is diagnosed with `npx playwright show-trace`. It is fixed by adding the missing sync point, or by fixing the app (with a row in `docs/BUGS_FOUND.md`).
- CI runs the whole suite once per commit on Linux and macOS and uploads traces on failure.

### 8.6 Mutation checks (results in `docs/SECURITY-TESTS.md`)

Disable each item, confirm that its named test fails, restore, and record the outcome:

Skill list (all mandatory):

1. The auth guard
2. The socket subscribe ACL check
3. One zod validator
4. The lease epoch check in the write transaction (and, separately, the A-39 trigger)
5. The `(doc_id, client_id, client_update_id)` unique constraint (and the dedup SELECT)
6. The protected-section check in the shared validator
7. The `clientID`-ownership check
8. The `state='open'` guard on suggestion decisions
9. The `acl_version` check
10. The mention dedup key
11. The update rate limiter
12. The per-IP limiter

Additional items:

13. The XFF trusted-proxy check
14. The PDF route-abort
15. The mention existence check at run time

---

## 9. Commit plan (each commit CI-green, with its own tests)

1. **chore: scaffold.** pnpm workspace; strict TS; ESLint (with FSD boundaries config); `packages/shared` and `packages/testkit` skeletons; per-app `env.ts` + `.env.example`; compose with postgres, redis, redis-chaos (profile `test`), minio, mailpit; testkit template DB, namespacing, teardown and the leftover check; `scripts/ci-watch.sh`, `check-forbidden-deps.ts`; CI workflow (`static`, `test-linux`, `test-macos`, `build`; the compose jobs are added in commit 9 once a stack exists). Tests: env parsing, testkit guard refuses non-test db.
2. **feat(shared):** error schema and codes, REST/socket zod schemas, doc schema, access rules, update validation, mention parsing, authorship, anchors, suggestion ops, version rule, the 4 state machines, README table generator. Property tests.
3. **feat(db):** Prisma schema + raw-SQL migrations (checks, partial uniques, GIN, counters); repo SQL for fence, dedup, lease, CAS, ACL, outbox claim, search; deterministic seed (small/full) + `migrate` one-shot. Int tests for each SQL statement and the seed.
4. **feat(api-core):** auth (argon2, JWT, refresh rotation, reset), teams + invitations, page tree/move/trash, ACL + revocation transaction, public links, files, global error filter, Swagger `/docs`, required limits + per-IP limits + trusted proxy, generated-client pipeline + `client:check`. Int + adv (auth, limiter with real nginx, IDOR REST part, fuzz).
5. **feat(sync):** Socket.IO gateway + Redis adapter, `doc:join` catch-up, client-id registration, write path (group commit, ack after commit, dedup), leases (acquire/renew/takeover/self-fence/heartbeat), forwarding (adapter + internal HTTP fallback + NOTIFY repair), server-side validation, presence, revocation fan-out, test clock hooks. Adv inv01–06, sockets-attacks, redis-loss.
6. **feat(collab):** protections command, ban rules, suggestions (decide CAS + server update + enforcement + overrides), comments (anchors, detach on write), versions (list/diff/authorship/restore with re-anchoring), own-undo support in sim client. Adv inv05 (complete), inv07, inv08, inv10, inv11 (comment part).
7. **feat(worker):** outbox reconciler, compaction, version-auto, search index, export md/pdf (offline Chromium), mention-notify (30 s), notify, email digest, trash purge; admin endpoints (leases, transitions, rejected, failed jobs, retry, manual move). Int tests + adv inv09, inv11 (mentions), files-ssrf-xss, admin-move.
8. **feat(web):** FSD app; editor (TipTap + y-prosemirror), IndexedDB outbox + rebase, honest indicator, presence, suggestions, comments, history/diff/restore, share, protect, search, export, notifications, admin page, 375 px, URL state, forms with field errors, test hooks. Unit tests for web `model/`; CI client check.
9. **feat(compose):** full compose (nginx, `api` ×3, worker, web, migrate, minio-init), Dockerfiles (multi-arch), auto migrate + seed, `infra/env` overlays, nginx test routes, `scripts/smoke.ts`, `pnpm chaos`; CI `compose-linux` and `compose-macos` (Colima on `macos-15-intel`) jobs: `cp .env.example .env && docker compose up --build --wait` from empty state, then smoke.
10. **test(e2e+stress+perf):** 6 e2e scenarios + mobile, url-state, forms, admin, app-flows (all through the flake gate); `test:stress` with `scripts/stress/compose-faults.ts`; `scripts/perf` with p95 results in `docs/PERF.md`; CI e2e job.
11. **docs:** README (all sections, generated state tables, decisions = §3), `docs/SECURITY-TESTS.md` with mutation results, `docs/BUGS_FOUND.md`, `scripts/check-readme.ts` in CI, `scripts/acceptance/` run of AC-1..17 with results in §10.

---

## 10. Progress checklist

- [x] 1 scaffold (on main, CI green run 46427656098)
- [x] 2 shared (on main, CI green run 46429595476)
- [x] 3 db + seed (on main, CI green)
- [x] 4 api core (on main, CI green)
- [x] 5a sync core (on main, CI green)
- [x] 5b sync adversarial suite (on main, CI green on Linux and macOS)
- [x] 6 collaboration features (on main, CI green)
- [x] 7 worker + admin (on main, CI green on Linux and macOS)
- [x] 8 web (on main, CI green)
- [x] 9 full compose + chaos (on main, CI green incl. compose smoke)
- [x] 10 e2e + chaos (stress and perf not run, DV-15)
- [x] 11 README

### Acceptance results (filled at the finish line)

| AC | Result | Evidence |
|---|---|---|
| 1–17 | automated tests of invariants 1–12 per commit; chaos, stress and perf (14, 16) not run on the final version (DV-15); macOS (1, 2) not run (DV-14) | `docs/SECURITY-TESTS.md`, README |

### Measured performance (filled by `scripts/perf`)

| Metric | Budget | p95 |
|---|---|---|
| ack | < 100 ms | — |
| fan-out | < 150 ms | — |
| takeover | < 5 s | — |
