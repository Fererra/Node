// The data of spec 05 "Load model / Data": built from a fixed seed, with
// dates relative to `now`. Two runs give the same rows apart from dates
// (AC-1). Used by `npm run perf:data` (scripts/perf/data.mjs) and by
// test/pg/perf-data.pg.test.ts on a temporary database.
import { createHash } from 'node:crypto';

/** The fixed seed of every random choice. */
export const SEED = 20261203;

export const SIZES = /** @type {const} */ ({
  halls: 10,
  rows: 10,
  seatsPerRow: 15,
  /** Regular showtimes per hall per day; days back and ahead. */
  slotsPerDay: 5,
  days: 30,
  movies: 40,
  genres: 8,
  users: 20_000,
  /** 10 % of the users make half of the bookings. */
  heavyUsers: 2_000,
  heavyShare: 0.5,
  bookings: 100_000,
  cancelledShare: 0.15,
  /** At most this share of a showtime's seats is taken. */
  maxOccupancy: 0.9,
  premieres: 5,
});

/** Seats per booking: 1–4 with these weights (30 / 45 / 15 / 10 %). */
const SEAT_WEIGHTS = [0.3, 0.45, 0.15, 0.1];

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const MINUTE = 60_000;

/** mulberry32: small, fast and the same on every machine. */
export function random(/** @type {number} */ seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** `<prefix>-0000-4000-8000-<n>`, like the app's seed but other prefixes. */
export function perfId(/** @type {string} */ prefix, /** @type {number} */ n) {
  return `${prefix}-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

const PREFIX = {
  user: 'b6000000',
  genre: 'b1000000',
  movie: 'b2000000',
  hall: 'b3000000',
  seat: 'b4000000',
  showtime: 'b5000000',
  premiere: 'b5100000',
  booking: 'b7000000',
};

/** The app's request hash (packages/bookings/src/domain/booking.ts). */
export function requestHash(
  /** @type {string} */ showtimeId,
  /** @type {string[]} */ seatIds,
) {
  const sorted = [...seatIds].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return createHash('sha256')
    .update(JSON.stringify([showtimeId, sorted]))
    .digest('hex');
}

/**
 * All rows, in memory. Every random draw happens in the same order for
 * every `now`, so only the dates differ between runs.
 *
 * @param {Date} now
 */
export function buildData(now) {
  const rand = random(SEED);
  const int = (/** @type {number} */ n) => Math.floor(rand() * n);
  /** The hour `now` is in: showtimes start on whole minutes. */
  const base = Math.floor(now.getTime() / HOUR) * HOUR;
  const nowMs = now.getTime();

  const genres = Array.from({ length: SIZES.genres }, (_, i) => ({
    id: perfId(PREFIX.genre, i + 1),
    name: `Perf genre ${String(i + 1)}`,
  }));

  const movies = [];
  const movieGenres = [];
  for (let i = 0; i < SIZES.movies; i += 1) {
    const id = perfId(PREFIX.movie, i + 1);
    movies.push({
      id,
      title: `Perf movie ${String(i + 1).padStart(2, '0')}`,
      durationMin: 80 + int(101),
      ageLimit: [0, 6, 12, 16, 18][int(5)] ?? 0,
      releaseYear: 1990 + int(37),
      description: `Generated movie ${String(i + 1)} for the load test.`,
    });
    const count = 1 + int(3);
    const first = int(SIZES.genres);
    for (let g = 0; g < count; g += 1) {
      const genre = genres[(first + g) % SIZES.genres];
      if (genre) movieGenres.push({ movieId: id, genreId: genre.id });
    }
  }

  const halls = [];
  /** @type {string[][]} seat ids per hall */
  const hallSeats = [];
  const seats = [];
  for (let h = 0; h < SIZES.halls; h += 1) {
    const hallId = perfId(PREFIX.hall, h + 1);
    halls.push({ id: hallId, hallNumber: h + 1 });
    /** @type {string[]} */
    const ids = [];
    for (let r = 1; r <= SIZES.rows; r += 1) {
      for (let n = 1; n <= SIZES.seatsPerRow; n += 1) {
        const id = perfId(PREFIX.seat, seats.length + 1);
        seats.push({
          id,
          hallId,
          row: r,
          number: n,
          seatType: r > SIZES.rows - 2 ? 'VIP' : 'STANDARD',
        });
        ids.push(id);
      }
    }
    hallSeats.push(ids);
  }

  // Regular showtimes: day k (1…30) ahead starts at base + (k-1) days +
  // 2 h + 3 h·slot, day k back at base - (k-1) days - 1 h - 3 h·slot, so
  // exactly half are past and half future, all within 30 days.
  /** @type {{ id: string, movieId: string, hallId: string, startsAt: Date, hall: number }[]} */
  const past = [];
  /** @type {typeof past} */
  const future = [];
  for (let k = 1; k <= SIZES.days; k += 1) {
    for (let h = 0; h < SIZES.halls; h += 1) {
      for (let slot = 0; slot < SIZES.slotsPerDay; slot += 1) {
        for (const side of /** @type {const} */ (['future', 'past'])) {
          const list = side === 'future' ? future : past;
          const start =
            side === 'future'
              ? base + (k - 1) * DAY + 2 * HOUR + 3 * HOUR * slot
              : base - (k - 1) * DAY - HOUR - 3 * HOUR * slot;
          list.push({
            id: perfId(PREFIX.showtime, past.length + future.length + 1),
            movieId: perfId(PREFIX.movie, 1 + int(SIZES.movies)),
            hallId: perfId(PREFIX.hall, h + 1),
            startsAt: new Date(start),
            hall: h,
          });
        }
      }
    }
  }

  // Premieres: halls 1–5, a day ahead, in a sixth slot after the five
  // regular ones; movies 1–5; never booked here.
  const premieres = Array.from({ length: SIZES.premieres }, (_, i) => ({
    id: perfId(PREFIX.premiere, i + 1),
    movieId: perfId(PREFIX.movie, i + 1),
    hallId: perfId(PREFIX.hall, i + 1),
    startsAt: new Date(base + DAY + 2 * HOUR + 3 * HOUR * SIZES.slotsPerDay),
    hall: i,
  }));

  const users = Array.from({ length: SIZES.users }, (_, i) => ({
    id: perfId(PREFIX.user, i + 1),
    name: `Perf user ${String(i + 1)}`,
    email: `perf-user-${String(i + 1)}@perf.test`,
  }));

  const pickSeatCount = () => {
    const x = rand();
    let sum = 0;
    for (let i = 0; i < SEAT_WEIGHTS.length; i += 1) {
      sum += SEAT_WEIGHTS[i] ?? 0;
      if (x < sum) return i + 1;
    }
    return SEAT_WEIGHTS.length;
  };
  const pickUser = () =>
    rand() < SIZES.heavyShare
      ? int(SIZES.heavyUsers)
      : SIZES.heavyUsers + int(SIZES.users - SIZES.heavyUsers);

  const seatsPerHall = SIZES.rows * SIZES.seatsPerRow;
  const cap = Math.floor(seatsPerHall * SIZES.maxOccupancy);
  /** @type {Map<string, Set<number>>} taken seat indexes per showtime */
  const taken = new Map();

  const bookings = [];
  const bookingSeats = [];
  const keys = [];
  for (let b = 0; b < SIZES.bookings; b += 1) {
    const list = b % 2 === 0 ? past : future;
    const count = pickSeatCount();
    const cancelled = rand() < SIZES.cancelledShare;
    const userIndex = pickUser();
    // A showtime with room for the seats, under the 90 % cap.
    let showtime;
    let set;
    do {
      showtime = list[int(list.length)];
      if (!showtime) throw new Error('no showtime');
      set = taken.get(showtime.id) ?? new Set();
      taken.set(showtime.id, set);
    } while (set.size + count > cap);
    const hallSeatIds = hallSeats[showtime.hall] ?? [];
    /** @type {number[]} */
    const chosen = [];
    while (chosen.length < count) {
      const index = int(seatsPerHall);
      if (!set.has(index) && !chosen.includes(index)) chosen.push(index);
    }
    // A cancelled booking freed its seats (docs/api.md: `seats: []`).
    if (!cancelled) for (const index of chosen) set.add(index);
    const seatIds = chosen.map((i) => hallSeatIds[i] ?? '');

    // created_at before the start (and, for future showtimes, before
    // now); cancelled_at between created_at and the start.
    const start = showtime.startsAt.getTime();
    const createdFraction = rand();
    const cancelFraction = rand();
    const latest = Math.min(start, nowMs) - MINUTE;
    const createdAt = latest - Math.floor(createdFraction * 14 * DAY);
    const cancelledAt = cancelled
      ? createdAt + Math.floor(cancelFraction * (latest - createdAt))
      : null;

    const id = perfId(PREFIX.booking, b + 1);
    const user = users[userIndex];
    if (!user) throw new Error('no user');
    bookings.push({
      id,
      userId: user.id,
      showtimeId: showtime.id,
      status: cancelled ? 'CANCELLED' : 'RESERVED',
      createdAt: new Date(createdAt),
      cancelledAt: cancelledAt === null ? null : new Date(cancelledAt),
    });
    if (!cancelled) {
      for (const seatId of seatIds) {
        bookingSeats.push({ showtimeId: showtime.id, seatId, bookingId: id });
      }
    }
    keys.push({
      userId: user.id,
      key: `perf-${String(b + 1)}`,
      requestHash: requestHash(showtime.id, seatIds),
      bookingId: id,
      createdAt: new Date(createdAt),
    });
  }

  const showtimes = [...past, ...future, ...premieres].map(
    ({ id, movieId, hallId, startsAt }) => ({ id, movieId, hallId, startsAt }),
  );

  return {
    genres,
    movies,
    movieGenres,
    halls,
    seats,
    showtimes,
    users,
    bookings,
    bookingSeats,
    keys,
    premieres: premieres.map((p) => p.id),
  };
}

/**
 * Inserts `rows` with one `INSERT … SELECT * FROM unnest(…)` per chunk.
 *
 * @param {import('pg').ClientBase} client
 * @param {string} table
 * @param {[column: string, type: string, key: string][]} columns
 * @param {Record<string, unknown>[]} rows
 */
async function insertRows(client, table, columns, rows) {
  const CHUNK = 10_000;
  const list = columns.map(([c]) => `"${c}"`).join(', ');
  const params = columns
    .map(([, type], i) => `$${String(i + 1)}::${type}[]`)
    .join(', ');
  const text = `INSERT INTO ${table} (${list}) SELECT * FROM unnest(${params})`;
  for (let i = 0; i < rows.length; i += CHUNK) {
    const chunk = rows.slice(i, i + CHUNK);
    await client.query(
      text,
      columns.map(([, , key]) => chunk.map((r) => r[key])),
    );
  }
}

/**
 * Fills an empty, migrated database with `buildData(now)` in one
 * transaction, then analyzes it, so copies of a template have statistics.
 *
 * @param {import('pg').ClientBase} client
 * @param {Date} now
 */
export async function fillDatabase(client, now) {
  const data = buildData(now);
  await client.query('BEGIN');
  try {
    await insertRows(
      client,
      'users',
      [
        ['id', 'uuid', 'id'],
        ['name', 'text', 'name'],
        ['email', 'text', 'email'],
      ],
      data.users,
    );
    await insertRows(
      client,
      'genre',
      [
        ['id', 'uuid', 'id'],
        ['name', 'text', 'name'],
      ],
      data.genres,
    );
    await insertRows(
      client,
      'movie',
      [
        ['id', 'uuid', 'id'],
        ['title', 'text', 'title'],
        ['duration_min', 'int', 'durationMin'],
        ['age_limit', 'int', 'ageLimit'],
        ['release_year', 'int', 'releaseYear'],
        ['description', 'text', 'description'],
      ],
      data.movies,
    );
    await insertRows(
      client,
      'movie_genre',
      [
        ['movie_id', 'uuid', 'movieId'],
        ['genre_id', 'uuid', 'genreId'],
      ],
      data.movieGenres,
    );
    await insertRows(
      client,
      'cinema_hall',
      [
        ['id', 'uuid', 'id'],
        ['hall_number', 'int', 'hallNumber'],
      ],
      data.halls,
    );
    await insertRows(
      client,
      'seat',
      [
        ['id', 'uuid', 'id'],
        ['hall_id', 'uuid', 'hallId'],
        ['row', 'int', 'row'],
        ['number', 'int', 'number'],
        ['seat_type', 'seat_type', 'seatType'],
      ],
      data.seats,
    );
    await insertRows(
      client,
      'showtime',
      [
        ['id', 'uuid', 'id'],
        ['movie_id', 'uuid', 'movieId'],
        ['hall_id', 'uuid', 'hallId'],
        ['starts_at', 'timestamptz', 'startsAt'],
      ],
      data.showtimes,
    );
    await insertRows(
      client,
      'booking',
      [
        ['id', 'uuid', 'id'],
        ['user_id', 'uuid', 'userId'],
        ['showtime_id', 'uuid', 'showtimeId'],
        ['status', 'booking_status', 'status'],
        ['created_at', 'timestamptz', 'createdAt'],
        ['cancelled_at', 'timestamptz', 'cancelledAt'],
      ],
      data.bookings,
    );
    await insertRows(
      client,
      'booking_seat',
      [
        ['showtime_id', 'uuid', 'showtimeId'],
        ['seat_id', 'uuid', 'seatId'],
        ['booking_id', 'uuid', 'bookingId'],
      ],
      data.bookingSeats,
    );
    await insertRows(
      client,
      'idempotency_key',
      [
        ['user_id', 'uuid', 'userId'],
        ['key', 'text', 'key'],
        ['request_hash', 'text', 'requestHash'],
        ['booking_id', 'uuid', 'bookingId'],
        ['created_at', 'timestamptz', 'createdAt'],
      ],
      data.keys,
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
  await client.query('VACUUM ANALYZE');
  return {
    premieres: data.premieres,
    users: data.users.map((u) => u.id),
  };
}

/** Every table with its columns except dates, in a fixed row order. */
const CHECKSUM_TABLES = [
  ['users', 'id, name, email'],
  ['genre', 'id, name'],
  ['movie', 'id, title, duration_min, age_limit, release_year, description'],
  ['movie_genre', 'movie_id, genre_id'],
  ['cinema_hall', 'id, hall_number'],
  ['seat', 'id, hall_id, row, number, seat_type'],
  ['showtime', 'id, movie_id, hall_id'],
  ['booking', 'id, user_id, showtime_id, status, cancelled_at IS NULL'],
  ['booking_seat', 'showtime_id, seat_id, booking_id'],
  ['idempotency_key', 'user_id, key, request_hash, booking_id'],
];

/**
 * What `perf:data` reports (AC-1): counts, seats per booking, occupancy,
 * the past/future split and a checksum without dates.
 *
 * @param {import('pg').ClientBase} client
 * @param {Date} now
 */
export async function dataStats(client, now) {
  /** @param {string} text @param {unknown[]} [values] */
  const one = async (text, values = []) =>
    /** @type {Record<string, unknown>} */ (
      (await client.query(text, values)).rows[0]
    );

  /** @type {Record<string, number>} */
  const counts = {};
  /** @type {Record<string, string>} */
  const tableChecksums = {};
  for (const [table, columns] of CHECKSUM_TABLES) {
    const row = await one(
      `SELECT count(*)::int AS n,
              md5(coalesce(string_agg(r, E'\\n' ORDER BY r COLLATE "C"), '')) AS sum
         FROM (SELECT concat_ws('|', ${columns}) AS r FROM ${table}) t`,
    );
    counts[table] = Number(row.n);
    tableChecksums[table] = String(row.sum);
  }
  const checksum = createHash('md5')
    .update(CHECKSUM_TABLES.map(([t]) => tableChecksums[t]).join('|'))
    .digest('hex');

  const perBooking = (
    await client.query(
      `SELECT seats::int, count(*)::int AS bookings
         FROM (SELECT count(*) AS seats FROM booking_seat GROUP BY booking_id) t
        GROUP BY seats ORDER BY seats`,
    )
  ).rows.map((r) => ({ seats: Number(r.seats), bookings: Number(r.bookings) }));

  const split = await one(
    `SELECT count(*) FILTER (WHERE s.starts_at <= $1)::int AS past_showtimes,
            count(*) FILTER (WHERE s.starts_at > $1)::int AS future_showtimes,
            (SELECT count(*) FROM booking b JOIN showtime t ON t.id = b.showtime_id
              WHERE t.starts_at <= $1)::int AS past_bookings,
            (SELECT count(*) FROM booking b JOIN showtime t ON t.id = b.showtime_id
              WHERE t.starts_at > $1)::int AS future_bookings,
            (SELECT count(*) FROM booking WHERE status = 'CANCELLED')::int AS cancelled,
            (SELECT count(*) FROM showtime t
              WHERE NOT EXISTS (SELECT 1 FROM booking b WHERE b.showtime_id = t.id)
                AND t.starts_at > $1)::int AS unbooked_future
       FROM showtime s`,
    [now],
  );

  const occupancy = await one(
    `SELECT (SELECT count(*) FROM booking_seat)::float
              / (SELECT count(*) FROM showtime) / ${String(SIZES.rows * SIZES.seatsPerRow)} AS overall,
            coalesce((SELECT max(n) FROM (SELECT count(*) AS n FROM booking_seat
                       GROUP BY showtime_id) t), 0)::float
              / ${String(SIZES.rows * SIZES.seatsPerRow)} AS max_per_showtime`,
  );

  const heavy = await one(
    `SELECT count(*) FILTER (WHERE user_id IN (
              SELECT id FROM users ORDER BY id LIMIT ${String(SIZES.heavyUsers)}))::float
              / greatest(count(*), 1) AS share
       FROM booking`,
  );

  const seatTotal = perBooking.reduce((s, r) => s + r.seats * r.bookings, 0);
  const bookingTotal = perBooking.reduce((s, r) => s + r.bookings, 0);
  return {
    counts,
    seatsPerBooking: {
      distribution: perBooking,
      average: bookingTotal === 0 ? 0 : seatTotal / bookingTotal,
    },
    occupancy: {
      overall: Number(occupancy.overall),
      maxPerShowtime: Number(occupancy.max_per_showtime),
    },
    split: {
      pastShowtimes: Number(split.past_showtimes),
      futureShowtimes: Number(split.future_showtimes),
      pastBookings: Number(split.past_bookings),
      futureBookings: Number(split.future_bookings),
      cancelled: Number(split.cancelled),
      unbookedFutureShowtimes: Number(split.unbooked_future),
    },
    heavyUsersBookingShare: Number(heavy.share),
    checksum,
    tableChecksums,
  };
}
