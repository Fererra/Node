// The library's own tests (spec 05 FR-8): createBookingsService with
// fakes for every port, no app and no database. R1 and R3 are the two
// gaps found by mutation testing (docs/mutation.md, "Top-3 real gaps"):
// the HTTP scenarios can't reach them, because seed seat ids encode
// hall, row and number, so sorting by id already gives the row/number
// order (R1), and the in-memory repository never reports `key-taken` (R3).
import { describe, expect, it, vi } from 'vitest';
import {
  createBookingsService,
  IdempotencyKeyReusedError,
  NotFoundError,
  SeatNotInHallError,
  SeatTakenError,
  ShowtimeStartedError,
  type BookingRecord,
  type BookingsRepository,
  type Clock,
  type IdempotencyRecord,
  type Logger,
  type NewBooking,
  type SaveResult,
  type SeatsPort,
  type ShowtimesPort,
  type UnitOfWork,
  type UsersPort,
} from '@cinema/bookings';

const NOW = new Date('2026-06-01T12:00:00.000Z');
const DAY_MS = 24 * 60 * 60 * 1000;
const USER = { id: '0b5f2c1e-8d3a-4f6b-9c7d-1e2f3a4b5c6d', name: 'Alice' };
const OTHER_USER_ID = '7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const HALL_ID = 'hall-1';
const SHOWTIME_ID = 'showtime-1';
const STARTED_ID = 'showtime-started';

const clock: Clock = { now: () => new Date(NOW.getTime()) };

/** Runs the work as it is: no transaction, like the in-memory stage. */
const uow: UnitOfWork = { run: (work) => work() };

const silent: Logger = { info: () => undefined };

/**
 * Seats whose ids sort in a different order than by row and number:
 * by id the order is 1/3, 2/1, 1/1. `seat-x` is in another hall.
 */
const SEATS = [
  { id: 'seat-a', hallId: HALL_ID, row: 1, number: 3 },
  { id: 'seat-b', hallId: HALL_ID, row: 2, number: 1 },
  { id: 'seat-c', hallId: HALL_ID, row: 1, number: 1 },
  { id: 'seat-x', hallId: 'hall-2', row: 1, number: 1 },
];

const SHOWTIMES = [
  {
    id: SHOWTIME_ID,
    startsAt: new Date(NOW.getTime() + DAY_MS),
    hallId: HALL_ID,
    hallNumber: 1,
    movieTitle: 'Orbit',
  },
  {
    id: STARTED_ID,
    // Starts exactly now: started (NFR-9).
    startsAt: new Date(NOW.getTime()),
    hallId: HALL_ID,
    hallNumber: 1,
    movieTitle: 'Dune',
  },
];

const showtimes: ShowtimesPort = {
  // Only the slot, so a use of the movie or the hall would show up.
  getSlot: (id) => {
    const found = SHOWTIMES.find((s) => s.id === id);
    return Promise.resolve(
      found
        ? { id: found.id, startsAt: found.startsAt, hallId: found.hallId }
        : null,
    );
  },
  getByIds: (ids) =>
    Promise.resolve(SHOWTIMES.filter((s) => ids.includes(s.id))),
};

const seats: SeatsPort = {
  getByHall: (hallId) =>
    Promise.resolve(
      SEATS.filter((s) => s.hallId === hallId).map(({ id, row, number }) => ({
        id,
        row,
        number,
        type: 'STANDARD' as const,
      })),
    ),
  getByIds: (ids) => Promise.resolve(SEATS.filter((s) => ids.includes(s.id))),
};

const users: UsersPort = {
  getById: (id) => Promise.resolve(id === USER.id ? { ...USER } : null),
};

/** A repository that creates every booking; tests override methods. */
function fakeRepository(
  overrides: Partial<BookingsRepository> = {},
): BookingsRepository {
  return {
    claimKey: () => Promise.resolve(null),
    save: () => Promise.resolve<SaveResult>('created'),
    getById: () => Promise.resolve(null),
    listByUser: () => Promise.resolve([]),
    takenSeatIds: () => Promise.resolve([]),
    cancel: () => Promise.resolve(),
    ...overrides,
  };
}

function service(
  repository: BookingsRepository = fakeRepository(),
  log: Logger = silent,
) {
  return createBookingsService({
    repository,
    showtimes,
    seats,
    users,
    uow,
    clock,
    log,
  });
}

function stored(overrides: Partial<BookingRecord> = {}): BookingRecord {
  return {
    id: 'booking-1',
    userId: USER.id,
    showtimeId: SHOWTIME_ID,
    status: 'RESERVED',
    seatIds: ['seat-a', 'seat-c'],
    createdAt: new Date(NOW.getTime() - 1000),
    cancelledAt: null,
    ...overrides,
  };
}

const request = {
  showtimeId: SHOWTIME_ID,
  seatIds: ['seat-b', 'seat-a'],
  idempotencyKey: 'key-1',
};

describe('authenticate', () => {
  it('returns the user of a known id, in any case', async () => {
    await expect(
      service().authenticate(USER.id.toUpperCase()),
    ).resolves.toEqual(USER);
  });

  it.each([
    ['no header', undefined],
    ['not a UUID', 'alice'],
    ['an unknown UUID', OTHER_USER_ID],
  ])('returns null for %s', async (_what, userId) => {
    await expect(service().authenticate(userId)).resolves.toBeNull();
  });

  it("doesn't ask users for an id that isn't a UUID", async () => {
    const getById = vi.spyOn(users, 'getById');
    await service().authenticate('alice');
    expect(getById).not.toHaveBeenCalled();
    getById.mockRestore();
  });
});

describe('listShowtimeSeats', () => {
  it("lists the hall's seats with the taken ones marked", async () => {
    const bookings = service(
      fakeRepository({ takenSeatIds: () => Promise.resolve(['seat-b']) }),
    );
    await expect(bookings.listShowtimeSeats(SHOWTIME_ID)).resolves.toEqual([
      { id: 'seat-a', row: 1, number: 3, type: 'STANDARD', taken: false },
      { id: 'seat-b', row: 2, number: 1, type: 'STANDARD', taken: true },
      { id: 'seat-c', row: 1, number: 1, type: 'STANDARD', taken: false },
    ]);
  });

  it('throws NotFoundError for an unknown showtime', async () => {
    const error = await service()
      .listShowtimeSeats('unknown')
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(NotFoundError);
    expect(error).toMatchObject({
      code: 'NOT_FOUND',
      message: 'Showtime not found',
    });
  });
});

describe('book', () => {
  it('saves the booking of the given user with sorted seats and logs it', async () => {
    const save = vi
      .fn<(booking: NewBooking) => Promise<SaveResult>>()
      .mockResolvedValue('created');
    const info = vi.fn();
    const booking = await service(fakeRepository({ save }), { info }).book(
      USER.id,
      request,
    );

    const saved = save.mock.calls[0]?.[0];
    expect(saved).toMatchObject({
      userId: USER.id,
      showtimeId: SHOWTIME_ID,
      seatIds: ['seat-a', 'seat-b'],
      createdAt: NOW,
      idempotencyKey: 'key-1',
    });
    expect(booking).toEqual({
      id: saved?.id,
      showtimeId: SHOWTIME_ID,
      status: 'RESERVED',
      seats: [
        { id: 'seat-a', row: 1, number: 3 },
        { id: 'seat-b', row: 2, number: 1 },
      ],
      createdAt: NOW,
    });
    expect(info).toHaveBeenCalledWith(
      { bookingId: saved?.id, showtimeId: SHOWTIME_ID, seats: 2 },
      'booking created',
    );
  });

  it('gives the same request hash to the same seats in any order', async () => {
    const save = vi
      .fn<(booking: NewBooking) => Promise<SaveResult>>()
      .mockResolvedValue('created');
    const bookings = service(fakeRepository({ save }));
    await bookings.book(USER.id, { ...request, seatIds: ['seat-a', 'seat-b'] });
    await bookings.book(USER.id, { ...request, seatIds: ['seat-b', 'seat-a'] });
    const [first, second] = save.mock.calls.map(([b]) => b.requestHash);
    expect(first).toBe(second);
  });

  it.each([
    ['an unknown showtime', { showtimeId: 'unknown' }, NotFoundError],
    ['a started showtime', { showtimeId: STARTED_ID }, ShowtimeStartedError],
    ['an unknown seat', { seatIds: ['seat-a', 'seat-z'] }, SeatNotInHallError],
    ['a seat of another hall', { seatIds: ['seat-x'] }, SeatNotInHallError],
  ])('rejects %s and saves nothing', async (_what, change, ErrorClass) => {
    const save = vi.fn<(booking: NewBooking) => Promise<SaveResult>>();
    const error = await service(fakeRepository({ save }))
      .book(USER.id, { ...request, ...change })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ErrorClass);
    expect(save).not.toHaveBeenCalled();
  });

  it('throws SeatTakenError when a seat is taken', async () => {
    const error = await service(
      fakeRepository({ save: () => Promise.resolve<SaveResult>('seat-taken') }),
    )
      .book(USER.id, request)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SeatTakenError);
    expect(error).toMatchObject({ code: 'SEAT_TAKEN' });
  });

  it('runs every check inside one unit of work', async () => {
    const calls: string[] = [];
    const tracked: UnitOfWork = {
      run: async (work) => {
        calls.push('begin');
        const result = await work();
        calls.push('end');
        return result;
      },
    };
    const bookings = createBookingsService({
      repository: fakeRepository({
        claimKey: () => {
          calls.push('claimKey');
          return Promise.resolve(null);
        },
        save: () => {
          calls.push('save');
          return Promise.resolve<SaveResult>('created');
        },
      }),
      showtimes,
      seats,
      users,
      uow: tracked,
      clock,
      log: silent,
    });
    await bookings.book(USER.id, request);
    expect(calls).toEqual(['begin', 'claimKey', 'save', 'end']);
  });

  describe('a stored idempotency key', () => {
    it('replays the stored booking for the same request', async () => {
      const save = vi.fn<(booking: NewBooking) => Promise<SaveResult>>();
      const info = vi.fn();
      const existing = stored({ seatIds: ['seat-a', 'seat-b'] });
      const bookings = service(
        fakeRepository({
          claimKey: (booking) =>
            Promise.resolve({
              requestHash: booking.requestHash,
              bookingId: existing.id,
            }),
          getById: (id) =>
            Promise.resolve(id === existing.id ? existing : null),
          save,
        }),
        { info },
      );

      const booking = await bookings.book(USER.id, request);

      expect(booking).toEqual({
        id: existing.id,
        showtimeId: SHOWTIME_ID,
        status: 'RESERVED',
        seats: [
          { id: 'seat-a', row: 1, number: 3 },
          { id: 'seat-b', row: 2, number: 1 },
        ],
        createdAt: existing.createdAt,
      });
      expect(save).not.toHaveBeenCalled();
      expect(info).toHaveBeenCalledWith(
        { bookingId: existing.id },
        'booking replayed',
      );
    });

    it('throws IdempotencyKeyReusedError for another request', async () => {
      const bookings = service(
        fakeRepository({
          claimKey: () =>
            Promise.resolve({ requestHash: 'other', bookingId: 'booking-1' }),
        }),
      );
      const error = await bookings
        .book(USER.id, request)
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(IdempotencyKeyReusedError);
      expect(error).toMatchObject({ code: 'IDEMPOTENCY_KEY_REUSED' });
    });

    it("fails (500) if the key's booking is missing", async () => {
      const bookings = service(
        fakeRepository({
          claimKey: (booking) =>
            Promise.resolve({
              requestHash: booking.requestHash,
              bookingId: 'gone',
            }),
        }),
      );
      await expect(bookings.book(USER.id, request)).rejects.toThrow(
        'Booking gone not found',
      );
    });
  });
});

describe('R1: seats of a booking are listed by row and number', () => {
  it('books 2/1, 1/3, 1/1 and answers 1/1, 1/3, 2/1', async () => {
    const booking = await service().book(USER.id, {
      showtimeId: SHOWTIME_ID,
      seatIds: ['seat-b', 'seat-a', 'seat-c'],
      idempotencyKey: 'key-1',
    });

    expect(booking.seats).toEqual([
      { id: 'seat-c', row: 1, number: 1 },
      { id: 'seat-a', row: 1, number: 3 },
      { id: 'seat-b', row: 2, number: 1 },
    ]);
  });
});

describe('R3: a request that lost the idempotency key to a parallel one', () => {
  it("answers with the winner's booking (a replay), not its own", async () => {
    const winner = stored({
      id: 'winner-booking',
      seatIds: ['seat-a', 'seat-b', 'seat-c'],
    });
    // First lookup: the key is free. `save` then finds it taken by the
    // parallel request, and the second lookup returns that request's key.
    const claimKey = vi
      .fn<(booking: NewBooking) => Promise<IdempotencyRecord | null>>()
      .mockResolvedValueOnce(null)
      .mockImplementationOnce((booking) =>
        Promise.resolve({
          requestHash: booking.requestHash,
          bookingId: winner.id,
        }),
      );
    const save = vi
      .fn<(booking: NewBooking) => Promise<SaveResult>>()
      .mockResolvedValue('key-taken');
    const bookings = service(
      fakeRepository({
        claimKey,
        save,
        getById: (id) => Promise.resolve(id === winner.id ? winner : null),
      }),
    );

    const booking = await bookings.book(USER.id, {
      showtimeId: SHOWTIME_ID,
      seatIds: ['seat-a', 'seat-b', 'seat-c'],
      idempotencyKey: 'key-1',
    });

    const losing = save.mock.calls[0]?.[0];
    expect(losing).toBeDefined();
    expect(booking.id).not.toBe(losing?.id);
    expect(booking).toEqual({
      id: winner.id,
      showtimeId: SHOWTIME_ID,
      status: 'RESERVED',
      seats: [
        { id: 'seat-c', row: 1, number: 1 },
        { id: 'seat-a', row: 1, number: 3 },
        { id: 'seat-b', row: 2, number: 1 },
      ],
      createdAt: winner.createdAt,
    });
    expect(claimKey).toHaveBeenCalledTimes(2);
  });
});

describe('cancel', () => {
  it("cancels the user's booking at the clock's time and frees its seats", async () => {
    const cancel = vi
      .fn<(id: string, at: Date) => Promise<void>>()
      .mockResolvedValue();
    const info = vi.fn();
    const booking = stored();
    const bookings = service(
      fakeRepository({ getById: () => Promise.resolve(booking), cancel }),
      { info },
    );

    await expect(bookings.cancel(USER.id, booking.id)).resolves.toEqual({
      id: booking.id,
      showtimeId: SHOWTIME_ID,
      status: 'CANCELLED',
      seats: [],
      createdAt: booking.createdAt,
    });
    expect(cancel).toHaveBeenCalledWith(booking.id, NOW);
    expect(info).toHaveBeenCalledWith(
      { bookingId: booking.id },
      'booking cancelled',
    );
  });

  it.each([
    ['an unknown booking', null],
    ["another user's booking", stored({ userId: OTHER_USER_ID })],
  ])('throws NotFoundError for %s', async (_what, booking) => {
    const error = await service(
      fakeRepository({ getById: () => Promise.resolve(booking) }),
    )
      .cancel(USER.id, 'booking-1')
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(NotFoundError);
    expect(error).toMatchObject({ message: 'Booking not found' });
  });

  it('answers a cancelled booking as it is, even after the start', async () => {
    const cancel = vi.fn<(id: string, at: Date) => Promise<void>>();
    const booking = stored({
      showtimeId: STARTED_ID,
      status: 'CANCELLED',
      seatIds: [],
      cancelledAt: new Date(NOW.getTime() - 500),
    });
    const bookings = service(
      fakeRepository({ getById: () => Promise.resolve(booking), cancel }),
    );

    await expect(bookings.cancel(USER.id, booking.id)).resolves.toMatchObject({
      status: 'CANCELLED',
      seats: [],
    });
    expect(cancel).not.toHaveBeenCalled();
  });

  it('throws ShowtimeStartedError once the showtime has started', async () => {
    const cancel = vi.fn<(id: string, at: Date) => Promise<void>>();
    const booking = stored({ showtimeId: STARTED_ID });
    const error = await service(
      fakeRepository({ getById: () => Promise.resolve(booking), cancel }),
    )
      .cancel(USER.id, booking.id)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ShowtimeStartedError);
    expect(cancel).not.toHaveBeenCalled();
  });

  it("fails (500) if the booking's showtime is missing", async () => {
    const booking = stored({ showtimeId: 'gone' });
    await expect(
      service(
        fakeRepository({ getById: () => Promise.resolve(booking) }),
      ).cancel(USER.id, booking.id),
    ).rejects.toThrow('Showtime gone not found');
  });
});

describe('listMine', () => {
  it('returns nothing without asking other modules when there are no bookings', async () => {
    const getByIds = vi.spyOn(showtimes, 'getByIds');
    await expect(service().listMine(USER.id)).resolves.toEqual([]);
    expect(getByIds).not.toHaveBeenCalled();
    getByIds.mockRestore();
  });

  it("lists the given user's bookings with the movie and the start", async () => {
    const listByUser = vi
      .fn<(userId: string) => Promise<BookingRecord[]>>()
      .mockResolvedValue([
        stored({ id: 'booking-2', seatIds: ['seat-b'] }),
        stored({ id: 'booking-1', showtimeId: STARTED_ID }),
      ]);
    const bookings = service(fakeRepository({ listByUser }));

    const list = await bookings.listMine(USER.id);

    expect(listByUser).toHaveBeenCalledWith(USER.id);
    expect(list).toEqual([
      {
        id: 'booking-2',
        showtimeId: SHOWTIME_ID,
        status: 'RESERVED',
        seats: [{ id: 'seat-b', row: 2, number: 1 }],
        createdAt: new Date(NOW.getTime() - 1000),
        movieTitle: 'Orbit',
        startsAt: SHOWTIMES[0]?.startsAt,
      },
      {
        id: 'booking-1',
        showtimeId: STARTED_ID,
        status: 'RESERVED',
        seats: [
          { id: 'seat-c', row: 1, number: 1 },
          { id: 'seat-a', row: 1, number: 3 },
        ],
        createdAt: new Date(NOW.getTime() - 1000),
        movieTitle: 'Dune',
        startsAt: SHOWTIMES[1]?.startsAt,
      },
    ]);
  });

  it('asks showtimes and seats once each, for every booking together', async () => {
    const getShowtimes = vi.spyOn(showtimes, 'getByIds');
    const getSeats = vi.spyOn(seats, 'getByIds');
    const bookings = service(
      fakeRepository({
        listByUser: () =>
          Promise.resolve([
            stored({ id: 'booking-2', seatIds: ['seat-a', 'seat-b'] }),
            stored({ id: 'booking-1', seatIds: ['seat-a', 'seat-c'] }),
          ]),
      }),
    );

    await bookings.listMine(USER.id);

    expect(getShowtimes).toHaveBeenCalledTimes(1);
    expect(getShowtimes).toHaveBeenCalledWith([SHOWTIME_ID]);
    expect(getSeats).toHaveBeenCalledTimes(1);
    expect(getSeats).toHaveBeenCalledWith(['seat-a', 'seat-b', 'seat-c']);
    getShowtimes.mockRestore();
    getSeats.mockRestore();
  });

  it("fails (500) if a booking's seat is missing", async () => {
    const bookings = service(
      fakeRepository({
        listByUser: () => Promise.resolve([stored({ seatIds: ['seat-z'] })]),
      }),
    );
    await expect(bookings.listMine(USER.id)).rejects.toThrow(
      'Seat seat-z not found',
    );
  });
});

describe('FR-10: the seat map, the booking and the cancellation read only the slot', () => {
  function spies() {
    const getSlot = vi.spyOn(showtimes, 'getSlot');
    const getByIds = vi.spyOn(showtimes, 'getByIds');
    return {
      getSlot,
      getByIds,
      restore() {
        getSlot.mockRestore();
        getByIds.mockRestore();
      },
    };
  }

  it('listShowtimeSeats', async () => {
    const s = spies();
    await service().listShowtimeSeats(SHOWTIME_ID);
    expect(s.getSlot).toHaveBeenCalledExactlyOnceWith(SHOWTIME_ID);
    expect(s.getByIds).not.toHaveBeenCalled();
    s.restore();
  });

  it('book', async () => {
    const s = spies();
    await service().book(USER.id, request);
    expect(s.getSlot).toHaveBeenCalledExactlyOnceWith(SHOWTIME_ID);
    expect(s.getByIds).not.toHaveBeenCalled();
    s.restore();
  });

  it('cancel', async () => {
    const s = spies();
    const booking = stored();
    await service(
      fakeRepository({ getById: () => Promise.resolve(booking) }),
    ).cancel(USER.id, booking.id);
    expect(s.getSlot).toHaveBeenCalledExactlyOnceWith(SHOWTIME_ID);
    expect(s.getByIds).not.toHaveBeenCalled();
    s.restore();
  });
});

describe('errors', () => {
  it('carry their class name and an ErrorCode', () => {
    const error = new SeatTakenError();
    expect(error.name).toBe('SeatTakenError');
    expect(error).toBeInstanceOf(Error);
    expect(error.code).toBe('SEAT_TAKEN');
  });
});
