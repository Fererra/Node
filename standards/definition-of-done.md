# Definition of Done

A task / PR is done when all items below are true.

## Checks

- [ ] CI passes on the PR (runs `make test` and commitlint, see `standards/checks.md`).
- [ ] `npm run check` passes locally.

## Module boundaries

- [ ] Modules import each other only through their public `index.ts`.
- [ ] No dependency cycles between modules.
- [ ] Both are enforced by `npm run deps:check`, not by review.

## Tests

- [ ] Every new business rule or invariant has a unit test (e.g. "can't book a showtime in the past", "a cancelled booking has no seats").
- [ ] Every new or changed user flow that touches the database has a functional test through HTTP with a real test database (e.g. "a seat can't be booked twice, even by parallel requests").
- [ ] Flows that don't touch the database (e.g. `/health`, `/version`) are covered by smoke and unit tests.
- [ ] A bug fix comes with a test that fails without the fix.

## Migrations

- [ ] A schema migration is backward compatible with the previous release: it may add, but not drop or rename anything the previous release uses (expand now, contract in a later release).
- [ ] Data and index changes are separate migrations of their own kind, never part of a schema migration.
- [ ] A backfill ships one release after the code that writes the column.
- [ ] Indexes created by index migrations are built `CONCURRENTLY` and are not declared in the Drizzle schema; `docs/architecture.md` lists them.
- [ ] Seed is never part of a migration and never runs on start.

## Spec and decisions

- [ ] Every acceptance criterion of the spec is checked, and the check is described in the spec next to the AC.
- [ ] If implementation differs from the spec, the spec was updated first (separate commit, before the code change).
- [ ] Decisions that change structure, stack or module boundaries have an ADR.

## Repository

- [ ] Commit messages follow Conventional Commits (enforced by `commitlint` in the `commit-msg` hook and in CI).
- [ ] No build output, `node_modules`, `.env` or PDF exports in the repo.
