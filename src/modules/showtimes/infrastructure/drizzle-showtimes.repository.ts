import { and, asc, eq, gt, inArray, sql } from 'drizzle-orm';
import type { Database } from '../../../shared/db/database.js';
import { executor } from '../../../shared/db/executor.js';
import { prepared } from '../../../shared/db/prepared.js';
import { showtime } from '../../../shared/db/schema/showtimes.js';
import type {
  ShowtimeRecord,
  ShowtimesRepository,
} from '../application/ports/showtimes.repository.js';

const columns = {
  id: showtime.id,
  movieId: showtime.movieId,
  hallId: showtime.hallId,
  startsAt: showtime.startsAt,
};

/**
 * One showtime: behind `getSlot`, read by the seat map, the booking and
 * the cancellation (spec 05 FR-10).
 */
const showtimeById = prepared((db) =>
  db
    .select(columns)
    .from(showtime)
    .where(eq(showtime.id, sql.placeholder('id')))
    .prepare('showtimes_by_id'),
);

export class DrizzleShowtimesRepository implements ShowtimesRepository {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  /** "Future" is `starts_at > now`: the complement of `hasStarted`. */
  listFutureByMovie(movieId: string, now: Date): Promise<ShowtimeRecord[]> {
    return executor(this.#db)
      .select(columns)
      .from(showtime)
      .where(and(eq(showtime.movieId, movieId), gt(showtime.startsAt, now)))
      .orderBy(asc(showtime.startsAt), asc(showtime.id));
  }

  getByIds(ids: readonly string[]): Promise<ShowtimeRecord[]> {
    return executor(this.#db)
      .select(columns)
      .from(showtime)
      .where(inArray(showtime.id, [...ids]));
  }

  async getById(id: string): Promise<ShowtimeRecord | null> {
    const [row] = await showtimeById(this.#db).execute({ id });
    return row ?? null;
  }
}
