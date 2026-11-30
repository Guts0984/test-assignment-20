# Collaborative documents

A Notion / Google Docs style editor: pages in a tree, real-time editing by many people, suggestions, comments,
version history, search, export. The sync server is written for this project (Socket.IO), on top of Yjs.

## Decisions that differ from the assignment

These were agreed with the owner of the task and are the only places where the delivered system is smaller than
`ASSIGNMENT.md` asks.

| What the assignment asks | What was delivered | Why |
| --- | --- | --- |
| Tests (and the stack) pass on Linux **and macOS** | Tests run on Linux only (GitHub Actions). **No macOS CI job and no macOS test run.** The compose stack has nothing OS-specific, but it was not verified on macOS after the early blocks. | The macOS runner was slow and flaky for the multi-process tests, and the owner asked to drop it to finish sooner. |
| Demo data: 5 teams, 50 users, 300 pages | 3 teams, 12 users, 42 pages from the same deterministic generator, with the same kinds of content (history, snapshots, versions, comments, suggestions in every state, protected sections, one service admin). | Reduced at the owner's request; the generator is unchanged, only the sizes differ (`infra/db/src/seed/types.ts`). |
| `pnpm chaos` with 3 seeds, 10 minutes each | One seed for 2 minutes is the recorded finish-line run. The script accepts any `--seed` and `--duration`, so the full run is `pnpm chaos --seed N --duration 600` for N = 1, 2, 3. | Reduced at the owner's request to finish sooner. |
| Stress iterations `STRESS_ITERATIONS=20` | 5 | Same reason. |
| MinIO for images and exports | MinIO, **built from its source** at a pinned release (`infra/docker/minio.Dockerfile`). | The official MinIO images are no longer published. All storage code speaks plain S3. |

The full list of decisions and the reasons for each is in `plan.md` (sections "Deviations" and "Assumptions").
