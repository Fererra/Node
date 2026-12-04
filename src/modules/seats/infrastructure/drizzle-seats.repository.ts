import { asc, eq, inArray, sql } from 'drizzle-orm';
import type { Database } from '../../../shared/db/database.js';
import { executor } from '../../../shared/db/executor.js';
import { prepared } from '../../../shared/db/prepared.js';
import { cinemaHall, seat } from '../../../shared/db/schema/seats.js';
import type { SeatsRepository } from '../application/ports/seats.repository.js';
import type {
  HallSeat,
  HallSummary,
  SeatSummary,
} from '../application/seats.types.js';

/** The hall's seats, for the seat map (spec 05 FR-10). */
const seatsByHall = prepared((db) =>
  db
    .select({
      id: seat.id,
      row: seat.row,
      number: seat.number,
      type: seat.seatType,
    })
    .from(seat)
    .where(eq(seat.hallId, sql.placeholder('hallId')))
    .orderBy(asc(seat.row), asc(seat.number))
    .prepare('seats_by_hall'),
);

/**
 * Seats by id, for the booking and the user's bookings. `= any($1)` takes
 * the ids as one array parameter, so one statement serves any number of
 * ids; `in ($1, …, $n)` would be a different text for every count.
 */
const seatsByIds = prepared((db) =>
  db
    .select({
      id: seat.id,
      hallId: seat.hallId,
      row: seat.row,
      number: seat.number,
    })
    .from(seat)
    .where(sql`${seat.id} = any(${sql.placeholder('ids')})`)
    .orderBy(asc(seat.row), asc(seat.number))
    .prepare('seats_by_ids'),
);

export class DrizzleSeatsRepository implements SeatsRepository {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  getHallsByIds(ids: readonly string[]): Promise<HallSummary[]> {
    return executor(this.#db)
      .select({ id: cinemaHall.id, number: cinemaHall.hallNumber })
      .from(cinemaHall)
      .where(inArray(cinemaHall.id, [...ids]));
  }

  getByHall(hallId: string): Promise<HallSeat[]> {
    return seatsByHall(this.#db).execute({ hallId });
  }

  getByIds(ids: readonly string[]): Promise<SeatSummary[]> {
    return seatsByIds(this.#db).execute({ ids: [...ids] });
  }
}
