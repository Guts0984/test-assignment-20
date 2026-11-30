# E2E testing without flakes

A flaky test is a bug: either in the test (a missing sync point) or in the app (a real race). Find out which. Never "fix" a flake with `retries`, `waitForTimeout`, a longer timeout or `test.slow()`.

## Setup

- Run against the compose stack in its own project:
  - `docker compose -p docs-e2e up --build --wait`, with Postgres on `tmpfs`;
  - `NEXT_PUBLIC_TEST_HOOKS=1`;
  - `LIMIT_PROFILE=test`;
  - tear it down with `down -v`.
- `playwright.config.ts`:
  - `retries: 0` everywhere;
  - `fullyParallel: true`;
  - `forbidOnly: true`;
  - `trace: 'retain-on-failure'`, `video: 'retain-on-failure'`;
  - `use.actionTimeout: 5_000`;
  - `expect.timeout: 5_000`.
- **Per-test data through the API, not the UI.** A fixture creates a fresh team, users and page with a unique suffix, logs each user in through the API and saves `storageState`. Only the login and registration specs use the login UI.
- **One person or device = one `browser.newContext()`.** Two devices of the same user are two contexts with the same `storageState`.
- **Pin copies when it matters.** A context can be sent to a specific `api` copy through a test-only nginx route (`/__copy/N/`) or a header that nginx maps in the test profile. Never rely on random load balancing to put clients on different copies.

## Sync points (the core rule)

Never wait for time. Wait for a state that proves the thing happened.

| You need                   | Wait for                                                                                                                                           |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| my edit reached the server | `expect.poll(() => page.evaluate(() => __testHooks.outboxSize())).toBe(0)` and indicator `getByTestId('save-state')` has `data-state="saved"`      |
| all clients converged      | `settleAll(pages)`: outboxes empty **and** every `__testHooks.docJSON()` deep-equals the server doc from `GET /api/test/doc/:id` (polled)          |
| a remote cursor is visible | `expect(getByTestId('remote-cursor').filter({ hasText: 'Alice' })).toBeVisible()`                                                                  |
| ownership moved            | `expect.poll(() => api.admin.owner(docId)).not.toBe(oldOwner)`                                                                                     |
| offline is real            | `context.setOffline(true)` then indicator `data-state="offline"`                                                                                   |
| a job ran                  | poll the effect (thread state, mail in Mailpit by recipient), never the queue                                                                      |
| a time rule fired          | advance the shared server clock via `POST /api/test/clock` (test profile only), then poll the effect; use `page.clock` only for client-side timers |

- Use web-first assertions (`toHaveText`, `toBeVisible`, `toHaveAttribute`), which retry automatically. Never `expect(await locator.textContent())`.
- Use `expect.poll` for anything read through `evaluate` or the API.
- Compare documents as normalised JSON from `__testHooks.docJSON()`, not `innerText`. Rendering whitespace and cursor widgets differ between browsers.

## Driving the editor

- Focus by role or test id, then `page.keyboard.type()`. Do not use `fill()` on contenteditable.
- Before typing at a position, place the caret with a test hook (`__testHooks.setSelection(from, to)`), not by clicking pixel coordinates.
- "Interleaved typing" means alternating short `type()` calls between pages with an `await` on each. Then `settleAll`. Do not assert intermediate interleavings: the CRDT decides the order, and only convergence and authorship are asserted.
- Read selectors in this order: `getByRole`, then `getByLabel`, then `getByTestId`. Never CSS chains, `nth()`, or text that the UI may reformat.

## Transient states

Assert an intermediate state only while you hold the condition that causes it.

- **"Not saved"** during failover: run `docker pause` on the owner (helper `stack.pause(copy)`, which awaits `docker inspect` showing `Paused=true`). Type, then assert `data-state="unsaved"` **while it is paused**, then wait for `ownerOf` to change, then wait for `saved`, then `unpause`, then `settleAll`.
- **Offline edit survives a reload:** `setOffline(true)` → type → wait until IndexedDB holds the update (`outboxSize() > 0`) → `page.reload()` → assert the text is present and `outboxSize() > 0` → `setOffline(false)` → wait for `saved` → assert that `doc_updates` contains it **once** (API).

## Docker and stack helpers

- Use `stack.pause/unpause/kill/start(copy)` via `execFile('docker', …)`. Each awaits the container state it caused, so none is fire-and-forget.
- Tests that pause or kill containers share one stack. Run them in a `test.describe.configure({ mode: 'serial' })` file, with a fixture that restores every copy to running in `afterEach`, even on failure.

## Required scenarios (from ASSIGNMENT.md)

1. Two people plus a second device of one of them edit one paragraph → `settleAll` → identical. Named cursors are visible.
2. The owning copy is paused while someone types → `unsaved` → another copy takes over → `saved` → nothing lost.
3. Edit offline → reload → network back → the update is stored on the server once.
4. Suggestion mode → a second person edits the suggested text → the owner accepts → plain text for everyone, with the suggester as author (via `__testHooks.authorAt(pos)` or the authorship view).
5. The owner protects a section while another person is typing in it → that person's updates are shown as rejected and the section becomes read-only for them.
6. Comment on a fragment → delete the fragment → the thread is `detached` → restore a version → the thread is back.

Also check:

- reload and Back restore the page, version and search from the URL;
- a 375 px viewport project runs scenarios 1 and 3;
- XSS strings render as text;
- form errors appear next to their fields.

## Flake gate (before every commit that adds or changes a spec)

```
pnpm test:e2e --grep "<changed spec>" --repeat-each=10 --workers=4
```

The result must be 10/10. Every failure gets diagnosed from its trace: open it with `npx playwright show-trace` and find what the test assumed without waiting for it.

- **The test is wrong:** add the missing sync point from the table above.
- **The app is wrong:** keep the test, fix the app and add a row to `docs/BUGS_FOUND.md`.

Record the gate result in the commit body.

## Forbidden

- `waitForTimeout` or `setTimeout` in tests.
- `retries > 0`, and `test.fixme` or `skip` used to hide a flake.
- Shared users or pages between tests, and order dependence.
- Asserting on toast text that disappears.
- Clicking at coordinates.
- `networkidle` (sockets keep the network busy).
- Reading state before a sync point.
