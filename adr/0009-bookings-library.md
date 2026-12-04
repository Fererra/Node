# ADR-0009: `bookings` as a library: its boundary and dependency injection

- Status: accepted
- Date: 2026-12-04

## Context

The baseline of spec 05 (`docs/perf/README.md`) shows that typical load is far from the limits, and that the peak breaks on the `bookings` paths: in the premiere, `POST /bookings` has p50 291 ms against 13 ms in the typical run, because requests queue for one of the 10 pool connections (mean 105 waiting, p50 wait 105 ms). By the rule of FR-7, `bookings` is the weakest module: the worst p95 against its target (5.8 %) and the most CPU of our code per request (0.046 ms), worst on 2 of 3 criteria. Two of the three top bottlenecks are in how `bookings` uses its ports and its connections.

Today `bookings` imports from `src/shared` (errors, the request context, the clock, the logger, the unit of work, the kernel) and picks its own Drizzle or in-memory repository in `index.ts`. Spec 05 FR-8 and NFR-3 ask for a library that knows none of that: its dependencies come in through interfaces it declares, and the app provides the implementations.

## Decision Drivers

- The library imports nothing from `src/`, `drizzle-orm`, `pg` or `fastify`, and dependency-cruiser proves it.
- Its behaviour, its API responses and its tests stay the same.
- The fix of the top bottleneck (fewer statements per request) can be made inside the library and measured on its own.
- The other modules don't change, apart from importing the kernel from its new place.

## Considered Options

### What goes into the library

- **A1: domain and application** (the booking rules, the service, its types, ports and errors). HTTP routes, repositories and wiring stay in the app.
  - Pros: the library is pure logic plus interfaces; Fastify and Drizzle stay out by construction.
  - Cons: the app keeps a small `bookings` folder of adapters.
- **A2: A1 plus the in-memory repository.** It has no outside dependency, so it could ship with the library as a ready implementation.
  - Pros: tests of the library could use it directly.
  - Cons: the spec says the app provides the implementations; one of them living in the library blurs that.
- **A3: everything, including routes and the Drizzle repository.**
  - Cons: breaks NFR-3 outright.

### How the dependencies come in

- **B1: one factory with an object of ports**, `createBookingsService(deps)`, where every port is an interface the library declares.
  - Pros: plain TypeScript, no container; the app's existing implementations already have these shapes, so they satisfy the ports structurally.
  - Cons: the app wires the module by hand.
- **B2: a DI container (for example tsyringe or awilix).**
  - Cons: a runtime dependency and decorators or registration for five ports; nothing it adds is needed here.

### The current user

- **C1: an explicit `userId` argument** on the service methods that need it; the routes read the user from the app's request context and pass it.
- **C2: a `CurrentUser` port** the service calls.
  - Cons: still a hidden dependency on the request; harder to test than an argument.

### Errors

- **D1: the library's own error classes with a `code` of type `ErrorCode`**, and the app's error handler maps by `code` from the `ErrorCode` list only.
- **D2: the library throws plain errors and the routes translate them.**
  - Cons: every route repeats the mapping; easy to miss one.

## Decision

A1 + B1 + C1 + D1.

- **Packages.** `packages/kernel` (`@cinema/kernel`): the former `src/shared/kernel` (`compare`, `time`, `uuid`) and `ErrorCode`; no dependencies, no state. `packages/bookings` (`@cinema/bookings`): `domain/` and `application/` of today's module.
- **Public API of `@cinema/bookings`:** `createBookingsService(deps)`, the `BookingsService` interface, the DTO types (`BookingDto`, `MyBookingDto`, `ShowtimeSeatDto`), `BookingStatus`, the port interfaces below, and the error classes.
- **Ports, declared in the library:**
  - `BookingsRepository` — as today (`claimKey`, `save`, `getById`, `listByUser`, `takenSeatIds`, `cancel`);
  - `UnitOfWork` — `run(fn)`; the app's implementation keeps the transaction in its own request context, so repositories see it without the library knowing;
  - `Clock` — `now()`;
  - `Logger` — the levels the module uses;
  - `ShowtimesPort`, `SeatsPort`, `UsersPort` — what `bookings` reads from other modules. `ShowtimesPort` gets a lean method for the slot of a showtime, `getSlot(id)`, which returns `{ id, startsAt, hallId }` or `null` in one statement on `showtime`, next to the full `getByIds(ids)` (with the movie title and the hall number) that only `GET /me/bookings` uses; this is the place of the fix (FR-10). It takes one id, not a list: the seat map, the booking and the cancellation each need exactly one showtime, and `null` for a missing one matches `UsersPort.getById` and `BookingsRepository.getById`.
- **The current user** is an argument: `book(userId, …)`, `cancel(userId, …)`, `listMine(userId)`. Loading the user stays in the library: `authenticate(userId)` checks the id and loads the user through `UsersPort`, and returns the user or `null`. The route's `onRequest` hook calls it, answers `401` itself on `null`, and stores the user in the app's request context; the library has no `401` error and never touches the context.
- **Errors:** `BookingsError extends Error` with `code: ErrorCode`, and the subclasses of today (`SeatTakenError`, `SeatNotInHallError`, `ShowtimeStartedError`, `IdempotencyKeyReusedError`, not found). The app's error handler maps any error whose `code` is in `ErrorCode`, from its one status table.
- **What stays in the app** (`src/modules/bookings/`): the Fastify routes, the Drizzle and in-memory repositories, and `index.ts`, which picks the repository by `storage` and calls the factory with the app's ports. The `withRetry` used by the unit of work stays in `src/shared`.
- **Rules** (dependency-cruiser): `packages/bookings` may import only `@cinema/kernel` and `node:*`; `packages/kernel` only `node:*`; `src/` may import the packages only through their `exports`.

## Consequences

- Good: the library can't reach the database, the framework or the request context; a test commit that tries fails `deps:check` (AC-7).
- Good: the fix of the top bottleneck is a change to one port and its use inside the library, measured after the move on its own (`after-move/` against `after-fix/`).
- Good: the library's tests need no database and no app: they pass fakes for the ports.
- Bad: two packages to build, and the tooling around them (the `"source"` condition, Dockerfile, coverage, Stryker; spec 05 FR-9).
- Bad: the app's `bookings` folder now holds only adapters, so the module is split across `packages/` and `src/`.
- Bad: Stryker can't use a sandbox copy any more: the workspace packages are linked into `node_modules`, so from a copy the app's tests would import the unmutated package files. It runs in place, so nothing else may run on the checkout during `make mutation`.
- Bad: the other modules keep picking their own implementations; only `bookings` gets them from the app (out of scope of spec 05).
