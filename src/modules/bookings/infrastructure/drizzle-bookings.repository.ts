import { and, desc, eq, sql, type SQL } from 'drizzle-orm';
import type { Database } from '../../../shared/db/database.js';
import { executor, type Executor } from '../../../shared/db/executor.js';
import { prepared } from '../../../shared/db/prepared.js';
import {
  booking,
  bookingSeat,
  idempotencyKey,
} from '../../../shared/db/schema/bookings.js';
import { compareText } from '@cinema/kernel';
import type { Logger } from '../../../shared/logger.js';
import type {
  BookingRecord,
  BookingsRepository,
  IdempotencyRecord,
  NewBooking,
  SaveResult,
} from '@cinema/bookings';

/** The booking's seat ids, sorted, as one column: no query per booking. */
const seatIdsColumn = sql<string[]>`coalesce(
  (select array_agg(${bookingSeat.seatId}::text order by ${bookingSeat.seatId})
     from ${bookingSeat}
    where ${bookingSeat.bookingId} = ${booking.id}),
  '{}'
)`;

function selectBookings(db: Executor, where: SQL) {
  return db
    .select({
      id: booking.id,
      userId: booking.userId,
      showtimeId: booking.showtimeId,
      status: booking.status,
      seatIds: seatIdsColumn,
      createdAt: booking.createdAt,
      cancelledAt: booking.cancelledAt,
    })
    .from(booking)
    .where(where)
    .$dynamic();
}

// The statements of the booking and the cancellation, prepared
// (spec 05 FR-10, shared/db/prepared.ts). `GET /me/bookings` is not on
// the premiere path and keeps its plain query.

const claimKeyStatement = prepared((db) =>
  db
    .insert(idempotencyKey)
    .values({
      userId: sql.placeholder('userId'),
      key: sql.placeholder('key'),
      requestHash: sql.placeholder('requestHash'),
      bookingId: sql.placeholder('bookingId'),
      createdAt: sql.placeholder('createdAt'),
    })
    .onConflictDoNothing()
    .returning({ key: idempotencyKey.key })
    .prepare('bookings_claim_key'),
);

const storedKeyStatement = prepared((db) =>
  db
    .select({
      requestHash: idempotencyKey.requestHash,
      bookingId: idempotencyKey.bookingId,
    })
    .from(idempotencyKey)
    .where(
      and(
        eq(idempotencyKey.userId, sql.placeholder('userId')),
        eq(idempotencyKey.key, sql.placeholder('key')),
      ),
    )
    .prepare('bookings_stored_key'),
);

const insertBookingStatement = prepared((db) =>
  db
    .insert(booking)
    .values({
      id: sql.placeholder('id'),
      userId: sql.placeholder('userId'),
      showtimeId: sql.placeholder('showtimeId'),
      status: 'RESERVED',
      createdAt: sql.placeholder('createdAt'),
    })
    .prepare('bookings_insert_booking'),
);

/**
 * `insert … values (…), (…)` has one text per number of seats, so there is
 * one statement per count: at most 10, the most seats of one booking
 * (`maxItems` of `POST /bookings`). The rows keep the order of `seatIds`.
 */
const insertSeatsStatements = new Map<
  number,
  ReturnType<typeof insertSeatsStatement>
>();
function insertSeatsStatement(count: number) {
  return prepared((db) =>
    db
      .insert(bookingSeat)
      .values(
        Array.from({ length: count }, (_, i) => ({
          showtimeId: sql.placeholder('showtimeId'),
          seatId: sql.placeholder(`seat${String(i)}`),
          bookingId: sql.placeholder('bookingId'),
        })),
      )
      .onConflictDoNothing()
      .returning({ seatId: bookingSeat.seatId })
      .prepare(`bookings_insert_seats_${String(count)}`),
  );
}
function insertSeatsFor(count: number) {
  let statement = insertSeatsStatements.get(count);
  if (statement === undefined) {
    statement = insertSeatsStatement(count);
    insertSeatsStatements.set(count, statement);
  }
  return statement;
}

const takenSeatsStatement = prepared((db) =>
  db
    .select({ seatId: bookingSeat.seatId })
    .from(bookingSeat)
    .where(eq(bookingSeat.showtimeId, sql.placeholder('showtimeId')))
    .prepare('bookings_taken_seats'),
);

const bookingByIdStatement = prepared((db) =>
  selectBookings(db, eq(booking.id, sql.placeholder('id'))).prepare(
    'bookings_by_id',
  ),
);

const cancelStatement = prepared((db) =>
  db
    .update(booking)
    .set({
      status: 'CANCELLED',
      // `set` types no placeholder; wrapped in `sql`, pg encodes the Date.
      cancelledAt: sql`${sql.placeholder('cancelledAt')}`,
    })
    .where(eq(booking.id, sql.placeholder('id')))
    .prepare('bookings_cancel'),
);

const freeSeatsStatement = prepared((db) =>
  db
    .delete(bookingSeat)
    .where(eq(bookingSeat.bookingId, sql.placeholder('id')))
    .prepare('bookings_free_seats'),
);

/**
 * `booking`, `booking_seat` and `idempotency_key` in PostgreSQL. Writes
 * run in the caller's unit of work; expected conflicts are detected from
 * row counts (`ON CONFLICT DO NOTHING`), never by catching errors
 * (docs/api.md#idempotency, ADR-0004).
 */
export class DrizzleBookingsRepository implements BookingsRepository {
  readonly #db: Database;
  readonly #log: Logger;

  constructor(db: Database, log: Logger) {
    this.#db = db;
    this.#log = log;
  }

  /**
   * Claims `(user_id, key)` for this booking. The FK to `booking` is
   * deferred, so the key goes in first. A parallel claim of the same key
   * waits here for the other transaction; if that one committed, the
   * insert returns nothing and the stored key is read (READ COMMITTED
   * sees the commit); if it rolled back, this claim succeeds.
   */
  async claimKey(newBooking: NewBooking): Promise<IdempotencyRecord | null> {
    const claimed = await claimKeyStatement(this.#db).execute({
      userId: newBooking.userId,
      key: newBooking.idempotencyKey,
      requestHash: newBooking.requestHash,
      bookingId: newBooking.id,
      createdAt: newBooking.createdAt,
    });
    if (claimed.length === 1) return null;

    const [stored] = await storedKeyStatement(this.#db).execute({
      userId: newBooking.userId,
      key: newBooking.idempotencyKey,
    });
    if (!stored) throw new Error('Idempotency key conflict without a row');
    return stored;
  }

  /**
   * Inserts the booking, then its seats sorted by `seat_id`, so parallel
   * bookings take seat locks in one order and can't deadlock. Fewer
   * inserted rows than seats means a seat is taken; the service then
   * throws, which rolls the whole unit of work back.
   */
  async save(newBooking: NewBooking): Promise<SaveResult> {
    await insertBookingStatement(this.#db).execute({
      id: newBooking.id,
      userId: newBooking.userId,
      showtimeId: newBooking.showtimeId,
      createdAt: newBooking.createdAt,
    });

    const sorted = [...newBooking.seatIds].sort(compareText);
    const inserted = await insertSeatsFor(sorted.length)(this.#db).execute({
      showtimeId: newBooking.showtimeId,
      bookingId: newBooking.id,
      ...Object.fromEntries(sorted.map((id, i) => [`seat${String(i)}`, id])),
    });

    if (inserted.length < sorted.length) return 'seat-taken';
    this.#log.debug(
      { bookingId: newBooking.id, seats: inserted.length },
      'booking rows written',
    );
    return 'created';
  }

  async getById(id: string): Promise<BookingRecord | null> {
    const [found] = await bookingByIdStatement(this.#db).execute({ id });
    return found ?? null;
  }

  listByUser(userId: string): Promise<BookingRecord[]> {
    return selectBookings(
      executor(this.#db),
      eq(booking.userId, userId),
    ).orderBy(desc(booking.createdAt), desc(booking.id));
  }

  async takenSeatIds(showtimeId: string): Promise<string[]> {
    const rows = await takenSeatsStatement(this.#db).execute({ showtimeId });
    return rows.map((r) => r.seatId);
  }

  async cancel(id: string, cancelledAt: Date): Promise<void> {
    await cancelStatement(this.#db).execute({ id, cancelledAt });
    await freeSeatsStatement(this.#db).execute({ id });
    this.#log.debug({ bookingId: id }, 'booking cancelled, seats freed');
  }
}
