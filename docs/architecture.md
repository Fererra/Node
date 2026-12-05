# Architecture

Source: diagrams from my earlier project ([Fererra/KPI](https://github.com/Fererra/KPI)), redrawn in Mermaid.
Updated when a lab spec changes modules, rules or data. API contract: [`api.md`](api.md).

## Modules

`movies` owns genres; `seats` owns cinema halls and their seats; `bookings` owns bookings, booked seats and idempotency keys.
Not shown: any module may import `shared` (`domain` only `@cinema/kernel`); `src/app/` imports every module through its `index.ts`.

```mermaid
flowchart LR
  auth --> users
  showtimes --> movies
  showtimes --> seats
  bookings --> showtimes
  bookings --> seats
  bookings --> users
```

A route lives in the module that owns the data it combines: `GET /showtimes/:id/seats` is in `bookings`, because `taken` comes from `booking_seat`.

From Lab 5 (spec 05, ADR-0009), the logic of `bookings` is a library:

| Where                                    | What                                                                                                                                                                                  |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/kernel` (`@cinema/kernel`)     | the former `src/shared/kernel` (`compare`, `time`, `uuid`) and `ErrorCode`; no dependencies, no state                                                                                 |
| `packages/bookings` (`@cinema/bookings`) | the domain and the application of `bookings`: `createBookingsService(deps)`, the service interface (with `authenticate`), DTO types, `BookingStatus`, the ports and the error classes |
| `src/modules/bookings/`                  | the adapters: Fastify routes, the Drizzle and in-memory repositories, and `index.ts`, which picks the repository and calls the library's factory with the app's ports                 |

Cross-module ports used in Lab 2 (batch where a list is involved), and the lean `getSlot` of Lab 5:

| Consumer    | Port method                | Returns                                                                                                                |
| ----------- | -------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `showtimes` | `seats.getHallsByIds(ids)` | `{ id, number }`                                                                                                       |
| `showtimes` | `movies.getByIds(ids)`     | `{ id, title }`                                                                                                        |
| `bookings`  | `showtimes.getByIds(ids)`  | `{ id, startsAt, hallId, hallNumber, movieTitle }` (titles batched from `movies`); since Lab 5 only `GET /me/bookings` |
| `bookings`  | `showtimes.getSlot(id)`    | `{ id, startsAt, hallId }` or `null`: one statement on `showtime` (Lab 5, FR-10)                                       |
| `bookings`  | `seats.getByHall(hallId)`  | `{ id, row, number, type }` of the hall                                                                                |
| `bookings`  | `seats.getByIds(ids)`      | `{ id, hallId, row, number }`                                                                                          |
| `bookings`  | `users.getById(id)`        | `{ id, name }` (user loading for FR-4…FR-6)                                                                            |

## Rules

Between modules:

- Only the dependencies in the graph are allowed.
- Only `application` may depend on another module, and only with `import type` from that module's `index.ts`. The `bookings` library is the exception: it imports nothing from `src/`, and its ports declare their own types, which the other modules' services satisfy structurally.
- What a module needs from other modules is declared as ports in its own `application/ports/` (for `bookings`, in `packages/bookings`). These ports may `import type` from the other module's `index.ts`, except in the library.
- Cross-module ports offer batch methods (e.g. `getByIds(ids)`) where a list is involved, so a list endpoint doesn't call another module once per item.
- A module's `infrastructure` queries only its own tables; data of other modules comes only through ports.
- Service instances are not imported. Each `index.ts` exports a factory `create<Name>Module(deps)` that returns `{ plugin, service }`; `deps` is typed with the module's own ports. `src/app/` creates modules in dependency order and passes the services they need as `deps`.

Packages (from Lab 5):

- `packages/kernel` imports nothing but Node built-ins (`node:*`).
- `packages/bookings` imports only `@cinema/kernel` and Node built-ins: nothing from `src/` (including `src/shared`), `drizzle-orm`, `pg` or `fastify`.
- Everything the library needs from outside comes in through `createBookingsService(deps)`: the repository, the unit of work, the clock, the logger and the ports to `showtimes`, `seats` and `users`. The app's existing implementations satisfy them structurally.
- The current user is an argument of the library's methods (`book`, `cancel`, `listMine`). `authenticate(userId)` returns the user or `null`; the routes' hook answers `401` on `null` and stores the user in the request context.
- The library's errors extend `BookingsError` with a `code` of type `ErrorCode`; the global error handler maps any error whose `code` is in `ErrorCode`.
- `src/` imports a package only through its `exports`. Each package's `exports` has a `"source"` condition (TypeScript sources, for typecheck, tests and dependency-cruiser) and a `"default"` one (`dist`, for Node at runtime); the app's build compiles against the declarations (spec 05 FR-9).

Module entry point:

- `index.ts` is the module's assembly point. It may import all layers of its own module, but nothing from other modules. It may `import type` from `shared/db/` to type the factory's `storage` option; value imports from `shared/db/` stay forbidden. `src/modules/bookings/index.ts` also imports `@cinema/bookings`.
- It exports the factory, the service interface, DTO types and error types.

App and shared:

- `src/app/` is the composition root and holds `/health`, `/ready` and `/version`. It exposes `buildApp({ storage: 'memory' | 'postgres' })`, imports modules only through `index.ts` and may import `shared`. `npm start` reads `STORAGE` (default `postgres`).
- `src/app/seed.ts` exports `buildSeed(now)`: plain seed data with fixed UUIDs (2 users, halls, seats, movies, genres, showtimes relative to `now`). It feeds in-memory storage, tests and the `db:seed` CLI in `src/app/cli/`.
- Modules don't import `app`.
- Any module or layer except `domain` may import `shared`; `shared` imports no module and not `app`.
- `@cinema/kernel` holds plain types and helpers: no npm packages. `domain` may import only `@cinema/kernel`, so it can't reach a package through `shared`.
- Shared ports are the one exception to "ports live in `application/ports/`": `src/shared/unit-of-work.ts` (`UnitOfWork`) and `src/shared/clock.ts` (`Clock`), because every module uses them. The `bookings` library declares its own `UnitOfWork` and `Clock` ports with the same shape.
- `src/shared/context.ts` holds the request context (AsyncLocalStorage: `requestId`, `user`, current transaction) and `getContext()`. `src/shared/retry.ts` holds `withRetry`, a pure function with no packages that logs each attempt. Any layer except `domain` may use them (ADR-0004); the `bookings` library uses neither.
- `src/shared/errors.ts` holds `AppError` with the error codes of `docs/api.md` (the `ErrorCode` type comes from `@cinema/kernel`); `src/shared/logger.ts` holds the `Logger` interface and the log fields taken from the context. Like the other shared files above, they import no npm packages, only each other and `@cinema/kernel`.
- The global error handler in `src/app/` maps error codes to HTTP statuses in one table; modules throw `AppError`, the `bookings` library throws its own `BookingsError` subclasses, and neither maps statuses itself.
- `src/shared/db/` holds the DB pool with one Drizzle instance per pooled connection (`withConnection`, where the `UnitOfWork` implementation opens its transaction), the `UnitOfWork` implementation, the "transaction or pool" executor and `prepared()`, which keeps a named prepared statement per executor session so that it runs in the current transaction (ADR-0004, amendment); `src/shared/db/migrations/` holds the three migration runners (schema, data, indexes) and `runAllMigrations`; `src/shared/db/schema/` holds the Drizzle schema, one file per owning module (`movies.ts`, `seats.ts`, `showtimes.ts`, `users.ts`, `bookings.ts`). Schema files may import each other for foreign keys. Only module `infrastructure` layers and `src/app/` may import `shared/db/`, and a module's `infrastructure` may import only its own schema file. Migration files live in `migrations/` (see [Migrations](#migrations)).
- Test-only code lives in `test/`, outside `src/`, and isn't checked by dependency-cruiser. `test/support/fixtures.ts` may write to any table to build data for size tests.

Layers inside a module:

- `http` → `application`
- `infrastructure` → `application`, `domain`
- `application` → `domain`; no framework or ORM packages (`fastify`, `drizzle-orm`)
- `domain` → only `@cinema/kernel`; no npm packages
- Ports live in `application/ports/` (except the shared ports above). Status codes come from the global error handler, not from `http`.
- For `bookings`, `domain` and `application` are in `packages/bookings`, and `http` and `infrastructure` stay in `src/modules/bookings/`.
- Layer folders appear when code appears.
- "Packages" means npm packages, including type-only imports; Node built-ins (`node:*`) are allowed. Framework packages are `fastify` and `@fastify/*`.
