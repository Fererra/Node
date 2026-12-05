import type { BookingStatus } from '../domain/booking.js';
import type { UserSummary } from './ports/users.port.js';

/** Booking body (docs/api.md#responses). */
export interface BookingDto {
  id: string;
  showtimeId: string;
  status: BookingStatus;
  seats: { id: string; row: number; number: number }[];
  createdAt: Date;
}

/** `GET /me/bookings` item. */
export interface MyBookingDto extends BookingDto {
  movieTitle: string;
  startsAt: Date;
}

/** `GET /showtimes/:id/seats` item. */
export interface ShowtimeSeatDto {
  id: string;
  row: number;
  number: number;
  type: 'STANDARD' | 'VIP';
  taken: boolean;
}

export interface CreateBookingInput {
  showtimeId: string;
  seatIds: string[];
  idempotencyKey: string;
}

/**
 * The `bookings` use cases. The current user is an explicit argument:
 * the app loads it with `authenticate` and keeps it in its own request
 * context (spec 05 FR-8).
 */
export interface BookingsService {
  /**
   * The user with the id from `X-User-Id`, or `null` if it is missing,
   * isn't a UUID or names no user; the app answers `401` then.
   */
  authenticate(userId: string | undefined): Promise<UserSummary | null>;
  listShowtimeSeats(showtimeId: string): Promise<ShowtimeSeatDto[]>;
  book(userId: string, input: CreateBookingInput): Promise<BookingDto>;
  cancel(userId: string, bookingId: string): Promise<BookingDto>;
  listMine(userId: string): Promise<MyBookingDto[]>;
}
