import {
  createBookingsService,
  type BookingsService,
  type BookingsServiceDeps,
} from '@cinema/bookings';
import type { PostgresStorage } from '../../shared/db/database.js';
import type { Logger } from '../../shared/logger.js';
import type { AppModule } from '../../shared/module.js';
import { bookingsRoutes } from './http/bookings.routes.js';
import { DrizzleBookingsRepository } from './infrastructure/drizzle-bookings.repository.js';
import { InMemoryBookingsRepository } from './infrastructure/in-memory-bookings.repository.js';

export type {
  BookingDto,
  BookingsService,
  BookingStatus,
  MyBookingDto,
  ShowtimeSeatDto,
} from '@cinema/bookings';
export {
  BookingsError,
  IdempotencyKeyReusedError,
  SeatNotInHallError,
  SeatTakenError,
  ShowtimeStartedError,
} from '@cinema/bookings';

/** Where the module keeps its data; in memory, bookings start empty. */
export type BookingsStorage = { kind: 'memory' } | PostgresStorage;

/**
 * The library's ports, without the repository, which this module picks
 * by `storage`; the logger is the app's, which the repositories use too.
 */
export interface BookingsModuleDeps extends Omit<
  BookingsServiceDeps,
  'repository' | 'log'
> {
  storage: BookingsStorage;
  log: Logger;
}

/**
 * The logic of `bookings` is the @cinema/bookings library (spec 05 FR-8,
 * ADR-0009); this module provides its repository, wires the app's ports
 * into it and serves it over HTTP.
 */
export function createBookingsModule(
  deps: BookingsModuleDeps,
): AppModule<BookingsService> {
  const repository =
    deps.storage.kind === 'memory'
      ? new InMemoryBookingsRepository(deps.log)
      : new DrizzleBookingsRepository(deps.storage.db, deps.log);
  const service = createBookingsService({
    repository,
    showtimes: deps.showtimes,
    seats: deps.seats,
    users: deps.users,
    uow: deps.uow,
    clock: deps.clock,
    log: deps.log,
  });
  return { plugin: bookingsRoutes(service), service };
}
