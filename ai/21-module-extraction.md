# 21 — Module extraction: bookings as a library (Lab 5)

## Prompt

> Move the bookings module into a library, as specs/05-performance.md FR-8, FR-9, NFR-3, NFR-4 and adr/0009-bookings-library.md decide, on the current branch lab5-performance. Read first: specs/05-performance.md, adr/0009-bookings-library.md, docs/architecture.md (Modules, Rules), docs/perf/README.md, standards/checks.md. The docs are the source of requirements; don't change them. If something is unclear, contradicts the code or blocks the work, stop and ask me instead of deciding.
>
> This is the move only, with no behaviour change: not the fix (FR-10). Keep ShowtimesPort as it is now; the lean method comes with the fix. Don't touch perf/threshold.json.
>
> Scope:
>
> 1. npm workspaces: packages/kernel (@cinema/kernel: the former src/shared/kernel and ErrorCode; every module imports it from there) and packages/bookings (@cinema/bookings: domain and application of bookings, with its own ports, BookingsError subclasses with a code of type ErrorCode, the current user as an explicit argument, createBookingsService(deps)).
> 2. src/modules/bookings keeps the Fastify routes (they read the user from the context and answer 401 themselves), the Drizzle and in-memory repositories, and index.ts wiring the library with the app's ports. The error handler maps errors by code, only codes in ErrorCode.
> 3. FR-9 tooling: exports with "source" and "default"; customConditions in tsconfig, reset to [] in tsconfig.build.json; Vitest (keep the default conditions next to "source"), dependency-cruiser (conditionNames, scanning src and packages, rules from docs/architecture.md "Packages"), Stryker and the coverage thresholds at the new paths; the packages built before the app in npm run build; the Dockerfile builds the workspace and its runtime stage contains each package's dist and package.json.
> 4. Tests: the library's tests with fakes for its ports, in the package; the existing app, integration and E2E tests unchanged in what they check. The coverage thresholds and the mutation score still hold.
> 5. Small fix: report.mjs and the profile scripts format their output with Prettier, as perf:load does, so a direct call doesn't fail the pre-commit hook.
>
> Rules: conventional commits, one logical step per commit, npm run test:all before each commit that touches code; build the image and check /ready and /version locally; don't push, don't run make load or make profile (I'll run the after-move measurement myself). At the end, report what you did, the mutation score, what you couldn't check, and anything in the docs you think is wrong.

## Questions asked during the work

Before writing code I asked about two things the docs don't settle:

- **User loading:** today `BookingsService.authenticate(userId)` validates `X-User-Id`, loads the user through `UsersPort` and calls `setCurrentUser`. The library can't touch the request context, and the docs only say that the routes read the user from the context and answer `401` themselves. Options: the library returns the user or `null`; the library throws its own `401` error; or the routes load the user themselves. Answer: **the library returns the user or `null`.** The route hook throws the app's `UnauthorizedError` on `null` and calls `setCurrentUser`; the handlers read the user from the context and pass its id. There is no `UnauthorizedError` in the library.
- **Profile attribution:** `moduleOfFrame()` in `scripts/perf/attribution.mjs` finds a module by `/dist|src/modules/<name>/`. After the move, the bookings logic runs from `/app/packages/bookings/dist/…` and the kernel from `/app/packages/kernel/dist/…`, so the after-move profile would put that CPU under "other". Answer: **map the packages to modules**: `packages/bookings` counts as `bookings` and `packages/kernel` as `shared` (as `src/shared/kernel` did before), with a test, in a separate commit.

Before step 5 I asked a third question:

- **The Prettier fix:** step 5 says to format "as perf:load does", but `perf:load` formats nothing. It writes `report.md` through the same `buildReport()` as `report.mjs`, a report regenerated from a raw baseline run failed `prettier --check`, and no script called Prettier; the committed baseline files must have been formatted by hand. Options: format in `buildReport()`, `profile.mjs` and `explain.mjs`; only the two named; or skip the step. Answer: **the first option, and format the `.json` files too** (pre-commit also failed on `report.json`), for all three: `buildReport` (`perf:load` and `report.mjs`), `profile.mjs` and `explain.mjs`.

Docker Desktop wasn't running at the start; it was started before the first `test:all`.

## Answer

The bookings move is done in six commits on `lab5-performance`, not pushed. `npm run test:all` passed before each commit, and the counts are unchanged where they should be: func 99 and E2E 5 as before. The image builds and answers `/ready` 200 and `/version` with the right SHA. Mutation score: **94.78 %** (break threshold 80).

### Commits

1. `a3e813a` **refactor(kernel):** `@cinema/kernel` holds the former `src/shared/kernel` plus `ErrorCode`, and every module imports it by name.
   - Tooling: the packages' `exports` have `source` and `default`, and `customConditions` is `["source"]`, reset to `[]` in `tsconfig.build.json`.
   - Vitest uses `source` plus Vite's default server conditions, from a new `vitest.shared.ts`.
   - dependency-cruiser resolves `source` and scans `src packages`. The `shared-kernel-*` rules became `shared-kernel-only-node-builtins`.
   - The build runs the packages first; the Dockerfile builds the workspace, and coverage and Stryker point at the new paths.
2. `e40853a` **refactor(bookings):** `@cinema/bookings` holds the domain and application.
   - It declares its own ports (`ShowtimesPort` is still the plain `getByIds`) and has `BookingsError` subclasses with an `ErrorCode`.
   - The user is an argument: `book(userId, …)`, `cancel(userId, …)`, `listMine(userId)`. `create` is renamed `book`, as the ADR names it.
   - `src/modules/bookings` keeps the routes, both repositories and the `index.ts` wiring. As you chose, `authenticate` returns the user or `null`; the route hook answers 401 and puts the user in the context.
   - The error handler maps by `code`, and only codes in `ErrorCode`. New tests check that pg and Node codes give 500.
   - The library's tests use fakes for its ports and live in the package.
   - New dependency-cruiser rules cover the package; a temporary import of `drizzle-orm`, `fastify` or `src/shared/context` failed `deps:check`.
3. `7af064e` **fix(mutation):** Stryker now runs in place. From its sandbox, `node_modules/@cinema/*` still pointed at the original files, so kernel mutants had no coverage and the app's tests never saw the bookings mutants. The score was 78.26 % before this fix.
4. `5984450` **fix(perf):** CPU in `packages/bookings` now counts as `bookings` in the profile and `packages/kernel` as `shared`. Without this, the after-move profile would put that CPU under "other".
5. `7b4c13e` **fix(perf):** the report, profile and explain summaries (`.md` and `.json`) are written through Prettier, so `buildReport` is now async. A report regenerated from your raw baseline run now passes `prettier --check` and holds the same data as `docs/perf/baseline/report.json`.
6. `b45cd39` **fix(mutation):** in place, Stryker can leave `stryker-setup-*.js` files in the repo root, so git and ESLint ignore them.

### Checks

- **Clean clone with no `dist`:** typecheck, deps:check, lint, `npm test`, `test:unit` and `test:coverage` all pass. Coverage is 100 % per file for the domain, kernel and `retry.ts`, and 100 % branches for `bookings/application`.
- **Image built at `7b4c13e`:** `/ready` 200 and `/version` = `7b4c13e`. The runtime stage has only each package's `dist` and `package.json`, and the app's `dist` contains no package sources.
- **Mutation:** kernel 100 %, bookings 95.65 %, `shared/retry.ts` 90.63 %. The 6 survivors are all log-message strings.
- `perf/threshold.json` is untouched.

### Not checked

- **CI** (`check` and `image` jobs) and the CI style of running the image with `--network host`. Locally I used a port mapping to the Compose PostgreSQL.
- **The image at `b45cd39`:** that commit only changes `.gitignore` and the ESLint config.
- **The profile and explain changes end to end:** that needs `make profile` and `perf:explain`, which I didn't run as you asked.
- **The new mutation report isn't committed.** `reports/mutation/` still holds the old report with the old paths, which `docs/mutation.md` refers to. The new one was kept in the session's scratchpad (`mutation-final.json`) if you want to commit it.
- `vitest.shared.ts` imports Vite's default conditions from `vite`, which is installed as Vitest's peer, not as a direct devDependency.

### Docs that now look wrong (unchanged)

- **Your step 5:** "as perf:load does" doesn't match the code. `perf:load` formatted nothing; it writes its report through the same `buildReport`.
- **`standards/checks.md`:**
  - It still says "Unit (`test/unit/` only)", but the bookings domain test now lives in `packages/bookings/test/domain`.
  - Coverage and Stryker are described with `bookings/domain`, `bookings/application` and `shared/kernel/`, and say nothing about running in place.
  - The test-level line says only `test/` is skipped by dependency-cruiser; `packages/*/test` is now skipped too.
  - The build row lists only `tsc -p tsconfig.build.json`, without the packages.
- **ADR-0009 and `docs/architecture.md`:**
  - The library's public API lists no `authenticate`. The decision you made (it returns the user or `null`, and the routes answer 401) isn't written down.
  - Nothing mentions that Stryker can't use a sandbox with workspace links.
- **Spec 05 FR-9:** it says Stryker resolves `"source"`. That alone wasn't enough; Stryker also had to run in place to test the packages.

## Review round 1

### Prompt

> Two follow-ups:
>
> 1. Add vite as a direct devDependency, pinned to the version already installed, since vitest.shared.ts imports from it.
> 2. Write the new mutation report from your final run into reports/mutation/ (mutation.json and mutation.html), replacing the old one; keep before.json as it is. I'll update docs/mutation.md myself.
>
> Same rules: separate conventional commits, npm run test:all before the commit that touches package.json, don't push.

### Answer

Both follow-ups are committed separately on `lab5-performance`, not pushed:

1. **`bd38f0b` build(deps):** `vite` is now a devDependency pinned to `8.3.5`, the version already installed. In the lockfile, only the `"peer": true` flags on `vite` and its dependencies go away; no version changes. `npm run test:all` passed before the commit (unit 37, in-memory 314, func 99, E2E 5).

2. **`88c06b3` test(mutation):** `reports/mutation/mutation.json` and `mutation.html` are replaced with the new report; `before.json` is untouched. Score: **94.78 %** (107 killed, 2 timeouts, 6 survivors, none uncovered).
   - **The files come from a new run, not literally the final one.** From the final run I had kept only the JSON, so its HTML was gone.
   - I re-ran Stryker on the same code. All 223 mutants came out the same as in the final run: same file, location, mutator, replacement and status. So the result is identical to the final run's, and the two committed files are from the same run.

The re-run again left two `stryker-setup-*.js` files in the repo root. Git already ignores them, and I deleted them. The tree is clean.
