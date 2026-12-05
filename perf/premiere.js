// The premiere (peak) scenario (spec 05 "Scenarios"): 100 virtual users
// on the 5 premiere showtimes of perf:data. Each gets the seat map of its
// current premiere and books 2 random free seats from it; when it is sold
// out, the virtual user moves on to the next one. The run ends when all 5
// are sold out or after 60 s.
import exec from 'k6/execution';
import { SharedArray } from 'k6/data';
import { Trend } from 'k6/metrics';
import {
  call,
  json,
  loadData,
  pick,
  pickMany,
  SUMMARY_TREND_STATS,
  summaryThresholds,
  writeSummary,
} from './lib.js';

const VUS = Number(__ENV.VUS || 100);
const LIMIT_MS = 60_000;

const users = new SharedArray('users', () => loadData().users);
const premieres = new SharedArray('premieres', () => loadData().premieres);

/**
 * Milliseconds from the start of the run until a virtual user first saw
 * premiere N (1–5) sold out; the report takes the minimum per premiere.
 */
const soldOut = new Trend('premiere_sold_out', true);

export const options = {
  scenarios: {
    premiere: {
      executor: 'per-vu-iterations',
      vus: VUS,
      iterations: 1,
      maxDuration: '60s',
      gracefulStop: '0s',
    },
  },
  summaryTrendStats: SUMMARY_TREND_STATS,
  thresholds: summaryThresholds(
    'premiere',
    ['GET /showtimes/:id/seats', 'POST /bookings'],
    [
      'http_req_duration{scenario:premiere,endpoint:POST /bookings,status:201}',
      'http_req_duration{scenario:premiere,endpoint:POST /bookings,status:409}',
      ...Array.from(
        { length: premieres.length },
        (_, i) => `premiere_sold_out{premiere:${String(i + 1)}}`,
      ),
    ],
  ),
};

const P = 'premiere';

export default function () {
  const start = exec.scenario.startTime;
  let current = 0;
  while (current < premieres.length && Date.now() - start < LIMIT_MS) {
    const showtimeId = premieres[current];
    const seats = json(
      call(
        P,
        'GET /showtimes/:id/seats',
        'GET',
        `/showtimes/${showtimeId}/seats`,
      ),
    );
    if (!seats) continue;
    const free = seats.filter(
      (/** @type {{ taken: boolean }} */ s) => !s.taken,
    );
    if (free.length < 2) {
      soldOut.add(Date.now() - start, { premiere: String(current + 1) });
      current += 1;
      continue;
    }
    call(P, 'POST /bookings', 'POST', '/bookings', {
      user: pick(users),
      key: true,
      body: {
        showtimeId,
        seatIds: pickMany(free, 2).map(
          (/** @type {{ id: string }} */ s) => s.id,
        ),
      },
    });
  }
}

export function handleSummary(/** @type {unknown} */ data) {
  return writeSummary(data);
}
