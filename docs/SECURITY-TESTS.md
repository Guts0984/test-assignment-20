# Security and adversarial tests

Every test boots the real API (and real Postgres and Redis) and attacks it with real HTTP from distinct
source addresses. Rows are added as each block lands. "Mutation" rows record a protection that was
switched off to prove its test fails, and then restored.

## Attack table

| Attack | Expected | Result | Test file | Status |
| --- | --- | --- | --- | --- |
| One IP floods login | 429 + `Retry-After`; other IPs keep getting 200, p95 < 1.5 s | as expected | `apps/api/test/adv/rate-limits.adv.spec.ts` | pass |
| 50 logins released at once, limit 10 | exactly 10 pass (atomic) | 10 / 40 | same | pass |
| Two api copies, one Redis | one shared budget | 10 total across copies | same | pass |
| Retry-After honesty | next request passes after the advertised wait | as expected | same | pass |
| Lockout abuse: fail a victim's login from many IPs | each attacker locks only itself; victim logs in from own and new IPs | as expected | same | pass |
| Spoofed `X-Forwarded-For`, `X-Real-IP`, `Forwarded` from an untrusted peer | header ignored, counter not reset, victim not framed | as expected | same | pass |
| Trusted proxy with prepended fake hops | right-most untrusted hop is the client | as expected | same + `common/client-ip.spec.ts` | pass |
| Registration / invitation / reset floods | limited per IP / per user, Retry-After set | as expected | same | pass |
| Flood from thousands of forged addresses | every limiter key has a TTL | all keys expire | same | pass |
| Redis wiped / dead / slow | counters reset or in-process fallback, no hang | as expected | same + `test/int/limiter.int.spec.ts` | pass |
| Tampered / `alg:none` / foreign-secret / wrong-aud / no-sid / not-yet-valid / expired access token | 401 | as expected | `apps/api/test/int/auth.int.spec.ts` | pass |
| Refresh token reuse, parallel refresh | whole session family revoked, exactly one winner | as expected | same | pass |
| Access token replay after logout / password reset | 401 | as expected | same | pass |
| Unknown account vs wrong password | identical body, comparable timing | as expected | same | pass |
| Parallel registration of one email | exactly one account | 1 / 9 | same | pass |
| Mass assignment (`isServiceAdmin`, `ownerId`, `role`, `__proto__`) | 400 `VALIDATION_FAILED` | as expected | `auth.int.spec.ts`, `domain.int.spec.ts` | pass |
| Page of another team / private page by id, list, content | 404, never 403 | as expected | `apps/api/test/int/domain.int.spec.ts` | pass |
| Viewer / commenter / editor acting above their role | 403 | as expected | same | pass |
| Move into own subtree, cross-team move | 409 | as expected | same | pass |
| Public link used for a child, sibling, write, revoked or trashed page | 404 / 401 | as expected | same | pass |
| Invitation: wrong user, reuse, expiry | 404 | as expected | same | pass |
| Missing / garbage token on every route in the OpenAPI document | 401 in the shared error shape | all routes | `apps/api/test/int/openapi-and-errors.int.spec.ts` | pass |
| Hostile bodies and path params on every route (proto pollution, deep nesting, SQL, null bytes, huge strings, truncated JSON) | never 5xx, shared error body, no stack / SQL / paths | all routes | same | pass |
| Oversize body, wrong content type, malformed JSON | 413 / 415 / 400 with stable codes | as expected | `auth.int.spec.ts` | pass |
| Disallowed CORS origin | no `Access-Control-Allow-Origin` | as expected | same | pass |
| Socket handshake without / with garbage token, from a foreign browser origin | refused with a stable code | as expected | `apps/api/test/int/sync.int.spec.ts` | pass |
| Join, update, sync or presence on a document the socket never joined or cannot read | `NOT_FOUND` / `FORBIDDEN`, existence not revealed | as expected | same | pass |
| Malformed socket messages (wrong types, negative or fractional seq, non-bytes) | `VALIDATION_FAILED`, handler always answers | as expected | same | pass |
| Commenter's edit sent by hand | rejected whole, no client content reaches anyone | as expected | same | pass |
| Content written under another user's Yjs client id | `CLIENT_ID_FORBIDDEN`, nothing stored | as expected | same | pass |
| Corrupt / empty / junk update bytes | rejected, document keeps working | as expected | same | pass |
| Same update sent 12 times through two copies | stored once, same seq for every sender | as expected | same | pass |
| Update flood from one user | `retry RATE_LIMITED` with hint, another user unaffected | as expected | same | pass |
| Oversize update | `UPDATE_TOO_LARGE` before decoding | as expected | same | pass |
| Rejected update followed by an independent edit of the same client | the gap is filled, the edit lands | as expected | same | pass |
| Stale owner (lease taken over) writes with its old epoch | `retry LEASE_LOST`, nothing in Postgres | as expected | `apps/api/test/int/sync-ownership.int.spec.ts` | pass |
| Revocation while connected on two copies | both sockets cut before the response returns; no later update, cursor or sync | as expected | same | pass |
| Revocation without cutting the socket | `ACCESS_REVOKED` from the write transaction | as expected | same | pass |
| Direct edit under the ban, suggestion under the ban | rejected / accepted, suggestion row created | as expected | same | pass |
| Forged name or user id in a presence message | server-stamped identity wins | as expected | same | pass |
| Presence flood, oversized cursor | throttled / `VALIDATION_FAILED` | as expected | same | pass |
| **Inv 7** 12 simultaneous accept/reject through 3 copies; accept racing an edit of the suggestion's own text | exactly one decision, 409 for the rest, identical text on every client; a late edit is refused and shown to its author | as expected | `apps/api/test/adv/inv07-suggestion-race.adv.spec.ts`, `apps/api/test/int/collab.int.spec.ts` | pass |
| Re-sending text under a decided suggestion's id | refused (`SUGGESTION_ALREADY_DECIDED`), the suggestion stays decided | found and fixed (BUGS_FOUND #13) | `apps/api/test/int/collab.int.spec.ts` | pass |
| **Inv 8** two people type interleaved in one sentence, each undoes their own | only that person's text disappears, everyone converges | as expected | `apps/api/test/adv/inv08-own-undo.adv.spec.ts` | pass |
| **Inv 10** two devices edit offline while the owner protects their block | allowed edits land everywhere, forbidden ones rejected and listed for their author, nothing doubled | as expected | `apps/api/test/adv/inv10-offline-merge.adv.spec.ts`, `packages/shared/src/sync-client/engine.spec.ts` | pass |
| **Inv 11 (comments)** thread under 5 people typing around it; fragment deleted; version restored | stays on the text on every client, `detached` after deletion, `open` and anchored again after restore | as expected | `apps/api/test/adv/inv11-comments.adv.spec.ts`, `apps/api/test/int/collab.int.spec.ts` | pass |
| Protect / unprotect / allowed editors / restore by a person who may not touch a protected block | owner only; refused for others | as expected | `apps/api/test/int/collab.int.spec.ts` | pass |
| Viewer or commenter deciding, restoring, versioning; stranger reading threads, versions, authorship | 403 / 404 | as expected | same | pass |
| Mentions in comments of people who cannot read the page | no notification job for them; one job per comment | as expected | same | pass |
| **Inv 1** 20 people typing/deleting in one paragraph through 3 real api processes with random connection drops | everyone and the server identical; every acked edit present; log contiguous; one lease epoch per owner | as expected (looped `STRESS_ITERATIONS` times) | `apps/api/test/adv/inv01-convergence.adv.spec.ts` | pass |
| **Inv 2** owner frozen with `SIGSTOP` mid-typing, then resumed | another copy owns the document in < 5 s, edits continue, the woken copy cannot acknowledge anything, all converge | takeover well under budget | `apps/api/test/adv/inv02-frozen-owner.adv.spec.ts` | pass |
| **Inv 3** `kill -9` of the owner + `FLUSHALL` (dedicated chaos Redis) right after an ack | the acked edit is in Postgres, the unacked one is resent, document back in < 5 s; works with no Redis at all | as expected | `apps/api/test/adv/inv03-kill-flush.adv.spec.ts` | pass |
| **Inv 4** a batch replayed 10x through 3 copies in shuffled order, plus merged partial overlaps under new ids | history does not grow, document unchanged | as expected | `apps/api/test/adv/inv04-replay.adv.spec.ts` | pass |
| **Inv 5** hand-built updates: protected section, commenter, mixed, unprotect, delete protected block, forged client id, junk bytes, foreign root, `javascript:` link; direct edit / suggestion forgery under the ban | rejected whole, nothing stored, nothing reaches observers on any copy | as expected | `apps/api/test/adv/inv05-smuggled-updates.adv.spec.ts` | pass |
| **Inv 6** revocation while the person types on two devices | after the response nothing is delivered to them and no row of theirs is written under the revoking ACL version; the others agree | as expected, after fixing a real race (BUGS_FOUND #10) | `apps/api/test/adv/inv06-revocation.adv.spec.ts`, `infra/db/test/int/domain-sql.int.spec.ts` | pass |
| Join / rejoin while a copy is frozen or slow | never fails because of it | presence bounded to 400 ms (BUGS_FOUND #12) | all adversarial files run back to back | pass |
| Update smuggling (packages/shared validator: protected section, commenter, ban, forged client id, foreign root, bad shape, corrupt bytes) | whole update rejected | as expected | `packages/shared/src/validation/validate-update.spec.ts` | pass |
| Stale lease holder writes after wake-up, racing a takeover | nothing lands; the database trigger refuses a wrong epoch | as expected | `infra/db/test/int/lease-and-log.int.spec.ts` | pass |

## Mutation checks

| Protection switched off | Tests that failed | Restored |
| --- | --- | --- |
| Auth guard (`AuthGuard` allows everything) | 14 (route sweep, auth, tokens) | yes |
| Per-IP login limiter | 8 of 16 in `rate-limits.adv.spec.ts` | yes |
| Per-(account, IP) login lockout | 1 | yes |
| Trusted-proxy check (believe `X-Forwarded-For` from anyone) | 2 | yes |
| Lease check in the application off (trigger on) | none: the database trigger refuses the stale epoch (defence in depth) | yes |
| Lease check in the application AND the database trigger off | 1 (stale owner write lands) | yes |
| ACL check inside the write transaction off | 1 | yes |
| Client-id ownership check off | 1 | yes |
| Duplicate lookup off (only the unique constraint left) | 1 | yes |
| Revocation: read the role in the same statement as the page lock (stale snapshot) | 1 deterministic int test (and the revocation invariant under load) | yes |
| Suggestion decision: compare-and-set `state = 'open'` off, early check kept | none: the owner's per-document write queue already serialises decisions (defence in depth) | yes |
| Suggestion decision: early check AND compare-and-set off | 1 (two decisions both win) | yes |
| Decided-suggestion id guard in the write path | 1 | yes |
| Accepted text re-attributed to its suggester | 1 | yes |
| Comment thread detaching | 2 | yes |
| Thread re-attachment on restore | 1 | yes |
| Seed audit: ban flag inverted | seed consistency test failed with `DIRECT_EDIT_BANNED` | yes |

More rows (lease epoch check, unique-constraint dedup, protected-section check, client-id check,
suggestion `state='open'` guard, `acl_version` check, mention dedup key, update rate limiter, zod
validator) are added when their blocks land and at the final acceptance run.
