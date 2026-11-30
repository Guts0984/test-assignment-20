# Bugs found by tests

| # | Attack / scenario | Impact | Root cause | Fix | Test |
| --- | --- | --- | --- | --- | --- |
| 1 | `parseDocMentions` fed a document whose `content` is not an array (e.g. `{ content: 7 }`), as can arrive from a hand-built update | The worker's mention job would throw on a crafted document and retry forever | The walker iterated `n.content ?? []` without checking the type | Walk only when `content` is an array of objects | `packages/shared/src/mentions/parse.spec.ts` "survives garbage input" |
| 2 | Update that writes a Yjs root type other than the document body (`doc.getMap('evil').set(...)`) | Any editor could smuggle arbitrary data into the persisted document, bypassing every block-level check (invariant 5) | `validateUpdate` checked `Object.keys(scratch.share)`, but `Doc.share` is a `Map`, so the list was always empty and the guard never fired | Check `[...scratch.share.keys()]` | `packages/shared/src/validation/validate-update.spec.ts` "rejects writes to any root type other than the document body" |
