// AC-12 (NFR-7): no N+1. Each endpoint runs the same number of queries
// for 1 and for 20 items (FR-4: 1 and 10 seats). Queries are counted
// from the `db query` lines that shared/db logs with the request's id.
import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../support/app.js';
import { users, type BookingBody } from '../support/client.js';
import {
  moviesWithGenres,
  showtimeWithSeats,
  userWithBookings,
} from '../support/fixtures.js';
import { captureLogs } from '../support/logs.js';

let t: TestApp | undefined;
afterEach(async () => {
  await t?.app.close();
  t = undefined;
});

let requests = 0;

/** Runs one request and returns the SQL statements it ran. */
async function queriesOf(
  send: (
    app: TestApp['app'],
    requestId: string,
  ) => Promise<{
    statusCode: number;
    body: string;
  }>,
  expectedStatus = 200,
): Promise<{ queries: string[]; body: string }> {
  const logs = captureLogs();
  t = await createTestApp({ logger: logs.logger });
  const requestId = `count-${String(++requests)}`;
  const res = await send(t.app, requestId);
  expect(res.statusCode, res.body).toBe(expectedStatus);
  await t.app.close();
  t = undefined;
  return { queries: logs.queries(requestId), body: res.body };
}

const get = (url: string, user?: string) => (app: TestApp['app'], id: string) =>
  app.inject({
    method: 'GET',
    url,
    headers: { 'x-request-id': id, ...(user ? { 'x-user-id': user } : {}) },
  });

describe('AC-12: the same query count for 1 and for many items', () => {
  it('FR-1 GET /movies: 1 vs 20 movies', async () => {
    await moviesWithGenres(1);
    const one = await queriesOf(get('/movies'));
    await moviesWithGenres(20);
    const many = await queriesOf(get('/movies'));

    expect(JSON.parse(one.body)).toHaveLength(1);
    expect(JSON.parse(many.body)).toHaveLength(20);
    expect(many.queries).toHaveLength(one.queries.length);
    // movies with aggregated genres
    expect(one.queries).toHaveLength(1);
  });

  it('FR-3 GET /showtimes/:id/seats: 1 vs 20 seats, half of them taken', async () => {
    const small = await showtimeWithSeats(1, { taken: 1 });
    const one = await queriesOf(get(`/showtimes/${small.showtimeId}/seats`));
    const large = await showtimeWithSeats(20, { taken: 10 });
    const many = await queriesOf(get(`/showtimes/${large.showtimeId}/seats`));

    expect(JSON.parse(one.body)).toHaveLength(1);
    expect(JSON.parse(many.body)).toHaveLength(20);
    expect(many.queries).toHaveLength(one.queries.length);
    // showtime slot (port), taken seats, hall seats (port)
    expect(one.queries).toHaveLength(3);
  });

  it('FR-6 GET /me/bookings: 1 vs 20 bookings (20 showtimes, movies, halls)', async () => {
    await userWithBookings(1);
    const one = await queriesOf(get('/me/bookings', users.alice));
    await userWithBookings(20);
    const many = await queriesOf(get('/me/bookings', users.alice));

    expect(JSON.parse(one.body)).toHaveLength(1);
    expect(JSON.parse(many.body)).toHaveLength(20);
    expect(many.queries).toHaveLength(one.queries.length);
    // user, bookings with seat ids, then one batch per port: showtimes
    // (+ movies, halls) and seats
    expect(one.queries).toHaveLength(6);
  });

  it('FR-4 POST /bookings: 1 vs 10 seats', async () => {
    const book =
      (showtimeId: string, seatIds: string[]) =>
      (app: TestApp['app'], id: string) =>
        app.inject({
          method: 'POST',
          url: '/bookings',
          headers: {
            'x-request-id': id,
            'x-user-id': users.alice,
            'idempotency-key': id,
          },
          payload: { showtimeId, seatIds },
        });

    const small = await showtimeWithSeats(1);
    const one = await queriesOf(book(small.showtimeId, small.seatIds), 201);
    const large = await showtimeWithSeats(10);
    const many = await queriesOf(book(large.showtimeId, large.seatIds), 201);

    expect((JSON.parse(one.body) as BookingBody).seats).toHaveLength(1);
    expect((JSON.parse(many.body) as BookingBody).seats).toHaveLength(10);
    expect(many.queries).toHaveLength(one.queries.length);
    // user, BEGIN, claim key, showtime slot, seats, booking, booking
    // seats, COMMIT
    expect(one.queries).toHaveLength(8);
  });
});

// FR-10 (spec 05, docs/perf/README.md "The fix"): the seat map, the
// booking and the cancellation read the showtime through the lean
// `showtimes.getSlot`: one statement on `showtime`. Through `getByIds`
// they also looked up the movie and the hall, two statements more each
// (5 / 10 / 9); if that comes back, these tests fail.
describe('FR-10: the showtime is read without its movie and hall', () => {
  const lookups = (queries: string[]) => ({
    showtime: queries.filter((q) => / from "showtime" /.test(q)).length,
    movieOrHall: queries.filter((q) => / from "(movie|cinema_hall)" /.test(q))
      .length,
  });

  const bookingRequest = (
    app: TestApp['app'],
    requestId: string,
    showtimeId: string,
    seatIds: string[],
  ) =>
    app.inject({
      method: 'POST',
      url: '/bookings',
      headers: {
        'x-request-id': requestId,
        'x-user-id': users.alice,
        'idempotency-key': requestId,
      },
      payload: { showtimeId, seatIds },
    });

  it('GET /showtimes/:id/seats runs exactly 3 statements', async () => {
    const { showtimeId } = await showtimeWithSeats(2, { taken: 1 });
    const { queries } = await queriesOf(get(`/showtimes/${showtimeId}/seats`));
    // showtime slot, taken seats, hall seats
    expect(queries).toHaveLength(3);
    expect(lookups(queries)).toEqual({ showtime: 1, movieOrHall: 0 });
  });

  it('POST /bookings runs 8 statements', async () => {
    const { showtimeId, seatIds } = await showtimeWithSeats(2);
    const { queries } = await queriesOf(
      (app, id) => bookingRequest(app, id, showtimeId, seatIds),
      201,
    );
    // user, BEGIN, claim key, showtime slot, seats, booking, booking
    // seats, COMMIT
    expect(queries).toHaveLength(8);
    expect(lookups(queries)).toEqual({ showtime: 1, movieOrHall: 0 });
  });

  it('POST /bookings/:id/cancel runs 7 statements', async () => {
    const { showtimeId, seatIds } = await showtimeWithSeats(2);
    const { queries } = await queriesOf(async (app, id) => {
      const booked = await bookingRequest(
        app,
        `${id}-book`,
        showtimeId,
        seatIds,
      );
      expect(booked.statusCode, booked.body).toBe(201);
      const { id: bookingId } = JSON.parse(booked.body) as BookingBody;
      return app.inject({
        method: 'POST',
        url: `/bookings/${bookingId}/cancel`,
        headers: { 'x-request-id': id, 'x-user-id': users.alice },
      });
    });
    // user, BEGIN, booking with seat ids, showtime slot, update booking,
    // free seats, COMMIT
    expect(queries).toHaveLength(7);
    expect(lookups(queries)).toEqual({ showtime: 1, movieOrHall: 0 });
  });
});
