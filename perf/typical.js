// The typical scenario (spec 05 "Scenarios"): one k6 run per step. VUS
// virtual users repeat a visit; the first WARMUP (30 s) is a scenario of
// its own and not counted, then DURATION (2 min) is measured. WARMUP and
// DURATION are only shortened by `perf:load --quick`, for checking the
// tooling.
import { SharedArray } from 'k6/data';
import { sleep } from 'k6';
import {
  call,
  ENDPOINTS,
  json,
  loadData,
  pause,
  pick,
  pickMany,
  SUMMARY_TREND_STATS,
  summaryThresholds,
  writeSummary,
} from './lib.js';

const VUS = Number(__ENV.VUS || 10);
const WARMUP = __ENV.WARMUP || '30s';
const DURATION = __ENV.DURATION || '2m';

const users = new SharedArray('users', () => loadData().users);

export const options = {
  scenarios: {
    warmup: {
      executor: 'constant-vus',
      vus: VUS,
      duration: WARMUP,
      gracefulStop: '0s',
      exec: 'visit',
    },
    measure: {
      executor: 'constant-vus',
      vus: VUS,
      duration: DURATION,
      startTime: WARMUP,
      gracefulStop: '0s',
      exec: 'visit',
    },
  },
  summaryTrendStats: SUMMARY_TREND_STATS,
  thresholds: summaryThresholds('measure', ENDPOINTS),
};

const T = 'typical';

export function visit() {
  const user = pick(users);

  const movies = json(call(T, 'GET /movies', 'GET', '/movies')) ?? [];
  sleep(pause());
  const movie = pick(movies);
  if (!movie) return;

  const showtimes =
    json(
      call(
        T,
        'GET /movies/:id/showtimes',
        'GET',
        `/movies/${movie.id}/showtimes`,
      ),
    ) ?? [];
  sleep(pause());

  // The seat maps of 1–2 random future showtimes.
  let seats;
  let showtime;
  for (const s of pickMany(showtimes, 1 + Math.floor(Math.random() * 2))) {
    showtime = s;
    seats = json(
      call(T, 'GET /showtimes/:id/seats', 'GET', `/showtimes/${s.id}/seats`),
    );
    sleep(pause());
  }

  // With probability 0.32, book 1–2 free seats from the last seat map.
  if (showtime && seats && Math.random() < 0.32) {
    const free = seats.filter(
      (/** @type {{ taken: boolean }} */ s) => !s.taken,
    );
    const chosen = pickMany(free, 1 + Math.floor(Math.random() * 2));
    if (chosen.length > 0) {
      call(T, 'POST /bookings', 'POST', '/bookings', {
        user,
        key: true,
        body: {
          showtimeId: showtime.id,
          seatIds: chosen.map((/** @type {{ id: string }} */ s) => s.id),
        },
      });
      sleep(pause());
    }
  }

  // With probability 0.2 my bookings; in 40 % of those, cancel one of my
  // RESERVED future bookings.
  if (Math.random() < 0.2) {
    const mine =
      json(call(T, 'GET /me/bookings', 'GET', '/me/bookings', { user })) ?? [];
    sleep(pause());
    if (Math.random() < 0.4) {
      const now = Date.now();
      const cancellable = mine.filter(
        (/** @type {{ status: string, startsAt: string }} */ b) =>
          b.status === 'RESERVED' && Date.parse(b.startsAt) > now,
      );
      const booking = pick(cancellable);
      if (booking) {
        call(
          T,
          'POST /bookings/:id/cancel',
          'POST',
          `/bookings/${booking.id}/cancel`,
          { user },
        );
        sleep(pause());
      }
    }
  }
}

export function handleSummary(/** @type {unknown} */ data) {
  return writeSummary(data);
}
