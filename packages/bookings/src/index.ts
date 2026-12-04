// @cinema/bookings: the domain and the application of `bookings` as a
// library (spec 05 FR-8, ADR-0009). Imports only @cinema/kernel and Node
// built-ins; everything else comes in through the ports below.
export type {
  BookingDto,
  BookingsService,
  CreateBookingInput,
  MyBookingDto,
  ShowtimeSeatDto,
} from './application/bookings.types.js';
export {
  createBookingsService,
  type BookingsServiceDeps,
} from './application/bookings.service.js';
export {
  BookingsError,
  IdempotencyKeyReusedError,
  NotFoundError,
  SeatNotInHallError,
  SeatTakenError,
  ShowtimeStartedError,
} from './application/errors.js';
export type {
  BookingRecord,
  BookingsRepository,
  IdempotencyRecord,
  NewBooking,
  SaveResult,
} from './application/ports/bookings.repository.js';
export type { Clock } from './application/ports/clock.port.js';
export type { Logger } from './application/ports/logger.port.js';
export type {
  HallSeat,
  SeatSummary,
  SeatsPort,
} from './application/ports/seats.port.js';
export type {
  ShowtimeSlot,
  ShowtimeSummary,
  ShowtimesPort,
} from './application/ports/showtimes.port.js';
export type { UnitOfWork } from './application/ports/unit-of-work.port.js';
export type { UserSummary, UsersPort } from './application/ports/users.port.js';
export type { BookingStatus } from './domain/booking.js';
