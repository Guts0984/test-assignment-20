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
| Update smuggling (protected section, commenter, ban, forged client id, foreign root, bad shape, corrupt bytes) | whole update rejected | as expected | `packages/shared/src/validation/validate-update.spec.ts` | pass |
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
| Seed audit: ban flag inverted | seed consistency test failed with `DIRECT_EDIT_BANNED` | yes |

More rows (lease epoch check, unique-constraint dedup, protected-section check, client-id check,
suggestion `state='open'` guard, `acl_version` check, mention dedup key, update rate limiter, zod
validator) are added when their blocks land and at the final acceptance run.
