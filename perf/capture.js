// The capture visit for `perf:explain` (spec 05 "Scenarios", FR-5): one
// fixed visit that calls each of the six endpoints once, including a
// booking and its cancellation. The preload records the queries it sends.
import { fail } from 'k6';
import { call, json, loadData, writeSummary } from './lib.js';

export const options = {
  scenarios: {
    capture: { executor: 'per-vu-iterations', vus: 1, iterations: 1 },
  },
};

const data = loadData();
const T = 'typical';

/** @param {string} what @param {{ status: number }} res @param {number} status */
function expectStatus(what, res, status) {
  if (res.status !== status) {
    fail(`${what}: expected ${String(status)}, got ${String(res.status)}`);
  }
  return res;
}

export default function () {
  // Fixed choices: the first user, the first movie (by title) that has
  // future showtimes, its first showtime, its first free seat.
  const user = data.users[0];
  const movies = json(
    expectStatus('movies', call(T, 'GET /movies', 'GET', '/movies'), 200),
  );
  let showtime;
  for (const movie of movies) {
    const list = json(
      expectStatus(
        'showtimes',
        call(
          T,
          'GET /movies/:id/showtimes',
          'GET',
          `/movies/${movie.id}/showtimes`,
        ),
        200,
      ),
    );
    showtime = list[0];
    if (showtime) break;
  }
  if (!showtime) fail('no movie has future showtimes');

  const seats = json(
    expectStatus(
      'seats',
      call(
        T,
        'GET /showtimes/:id/seats',
        'GET',
        `/showtimes/${showtime.id}/seats`,
      ),
      200,
    ),
  );
  const seat = seats.find((/** @type {{ taken: boolean }} */ s) => !s.taken);
  if (!seat) fail('the showtime has no free seat');

  const booking = json(
    expectStatus(
      'booking',
      call(T, 'POST /bookings', 'POST', '/bookings', {
        user,
        key: true,
        body: { showtimeId: showtime.id, seatIds: [seat.id] },
      }),
      201,
    ),
  );
  expectStatus(
    'my bookings',
    call(T, 'GET /me/bookings', 'GET', '/me/bookings', { user }),
    200,
  );
  expectStatus(
    'cancel',
    call(
      T,
      'POST /bookings/:id/cancel',
      'POST',
      `/bookings/${booking.id}/cancel`,
      { user },
    ),
    200,
  );
}

export function handleSummary(/** @type {unknown} */ data) {
  return writeSummary(data);
}
