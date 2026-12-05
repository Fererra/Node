// The staging control run (spec 05 "Scenarios", FR-6, NFR-5): the typical
// visit without writes, 10 virtual users for 1 minute, against BASE_URL
// (the public staging URL). Only GET requests: no bookings, no
// cancellations. Movies and showtimes come from the API; /me/bookings uses
// the seed users. The waking request is sent in setup() and not counted.
import http from 'k6/http';
import { sleep } from 'k6';
import {
  BASE_URL,
  call,
  json,
  pause,
  pick,
  pickMany,
  SUMMARY_TREND_STATS,
  summaryThresholds,
  writeSummary,
} from './lib.js';

/** The seed users (src/app/seed.ts, test/e2e/seed-ids.ts). */
const SEED_USERS = [
  '60000000-0000-4000-8000-000000000001',
  '60000000-0000-4000-8000-000000000002',
];

const READ_ENDPOINTS = [
  'GET /movies',
  'GET /movies/:id/showtimes',
  'GET /showtimes/:id/seats',
  'GET /me/bookings',
];

export const options = {
  scenarios: {
    measure: {
      executor: 'constant-vus',
      vus: Number(__ENV.VUS || 10),
      duration: __ENV.DURATION || '1m',
      gracefulStop: '0s',
      exec: 'visit',
    },
  },
  // A free instance may take a minute to wake up.
  setupTimeout: '120s',
  summaryTrendStats: SUMMARY_TREND_STATS,
  thresholds: summaryThresholds('measure', READ_ENDPOINTS),
};

/** Wakes the service up; setup() requests are not in the measured scenario. */
export function setup() {
  const res = http.get(`${BASE_URL}/ready`, {
    timeout: '90s',
    tags: { name: 'wake-up' },
  });
  if (res.status !== 200) {
    throw new Error(`staging /ready returned ${String(res.status)}`);
  }
}

const T = 'typical';

export function visit() {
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
  for (const s of pickMany(showtimes, 1 + Math.floor(Math.random() * 2))) {
    call(T, 'GET /showtimes/:id/seats', 'GET', `/showtimes/${s.id}/seats`);
    sleep(pause());
  }
  if (Math.random() < 0.2) {
    call(T, 'GET /me/bookings', 'GET', '/me/bookings', {
      user: pick(SEED_USERS),
    });
    sleep(pause());
  }
}

export function handleSummary(/** @type {unknown} */ data) {
  return writeSummary(data);
}
