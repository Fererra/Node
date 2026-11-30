// Spec 04, Design "PR 2": cancelling a booking writes booking.cancelled_at
// from Clock; the column is not part of the API, so the responses don't
// change (docs/architecture.md#physical-schema).
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { booking } from '../../src/shared/db/schema/index.js';
import { createTestApp, NOW, type TestApp } from '../support/app.js';
import {
  client,
  seat,
  showtimes,
  type BookingBody,
} from '../support/client.js';
import { testDb } from '../support/db.js';

let t: TestApp;
let api: ReturnType<typeof client>;
beforeEach(async () => {
  t = await createTestApp();
  api = client(t.app);
});
afterEach(async () => {
  await t.app.close();
});

const minutes = (n: number) => new Date(NOW.getTime() + n * 60_000);

async function cancelledAtOf(id: string): Promise<Date | null | undefined> {
  const [row] = await testDb()
    .select({ cancelledAt: booking.cancelledAt })
    .from(booking)
    .where(eq(booking.id, id));
  return row?.cancelledAt;
}

async function book(): Promise<BookingBody> {
  const res = await api.book({
    showtimeId: showtimes.orbitSoon,
    seatIds: [seat(2, 1, 1)],
  });
  expect(res.statusCode).toBe(201);
  return res.json<BookingBody>();
}

describe('PR 2: cancelled_at', () => {
  it('is null for a new booking and set to the Clock time on cancel', async () => {
    const booked = await book();
    expect(await cancelledAtOf(booked.id)).toBeNull();

    t.clock.set(minutes(30));
    const cancelled = await api.cancel(booked.id);

    expect(cancelled.statusCode).toBe(200);
    expect(await cancelledAtOf(booked.id)).toEqual(minutes(30));
  });

  it('a repeated cancel keeps the first time', async () => {
    const { id } = await book();
    t.clock.set(minutes(30));
    await api.cancel(id);

    t.clock.set(minutes(60));
    expect((await api.cancel(id)).statusCode).toBe(200);

    expect(await cancelledAtOf(id)).toEqual(minutes(30));
  });

  it('is not part of the API: the cancel response and my bookings have the same fields as before', async () => {
    const booked = await book();
    t.clock.set(minutes(30));

    const cancelled = await api.cancel(booked.id);
    expect(cancelled.json()).toEqual({
      ...booked,
      status: 'CANCELLED',
      seats: [],
    });
    expect(Object.keys(cancelled.json<object>()).sort()).toEqual([
      'createdAt',
      'id',
      'seats',
      'showtimeId',
      'status',
    ]);

    const mine = (await api.myBookings()).json<object[]>();
    expect(mine).toHaveLength(1);
    expect(Object.keys(mine[0] ?? {}).sort()).toEqual([
      'createdAt',
      'id',
      'movieTitle',
      'seats',
      'showtimeId',
      'startsAt',
      'status',
    ]);
  });
});
