// Spec 05 FR-4: database time is attributed by table ownership, and
// transaction control by its transaction or to its own bucket.
import { describe, expect, it } from 'vitest';
import {
  attribute,
  databaseTime,
  firstTable,
  moduleOfFrame,
  NO_TABLE,
  ownersFromSources,
  tableOwners,
  transactionControl,
  TRANSACTION_CONTROL,
} from './attribution.mjs';

describe('tableOwners', () => {
  it('maps every table of src/shared/db/schema to its file', () => {
    expect(tableOwners()).toEqual({
      booking: 'bookings',
      booking_seat: 'bookings',
      idempotency_key: 'bookings',
      genre: 'movies',
      movie: 'movies',
      movie_genre: 'movies',
      cinema_hall: 'seats',
      seat: 'seats',
      showtime: 'showtimes',
      users: 'users',
    });
  });

  it('ignores index.ts', () => {
    expect(
      ownersFromSources({ 'index.ts': "pgTable('x'", 'a.ts': 'pgTable("y"' }),
    ).toEqual({ y: 'a' });
  });
});

describe('firstTable', () => {
  it.each([
    ['select "id", "title" from "movie" order by "title"', 'movie'],
    [
      'insert into "idempotency_key" ("user_id") values ($1) on conflict do nothing',
      'idempotency_key',
    ],
    ['update "booking" set "status" = $1 where "id" = $2', 'booking'],
    ['delete from "booking_seat" where "booking_id" = $1', 'booking_seat'],
    ['SELECT * FROM public.showtime WHERE id = $1', 'showtime'],
    ['select x from "public"."seat"', 'seat'],
    // The first table after FROM, even in a subquery of the select list.
    [
      'select (select array_agg(seat_id) from "booking_seat" where booking_id = "booking"."id") from "booking"',
      'booking_seat',
    ],
  ])('%s -> %s', (sql, table) => {
    expect(firstTable(sql)).toBe(table);
  });

  it('is undefined without a table', () => {
    expect(firstTable('SELECT now() AS now')).toBeUndefined();
  });
});

describe('transactionControl', () => {
  it.each([
    ['begin isolation level read committed', 'BEGIN'],
    ['BEGIN', 'BEGIN'],
    ['start transaction', 'BEGIN'],
    ['commit', 'COMMIT'],
    ['rollback', 'ROLLBACK'],
    ['rollback to savepoint sp1', 'ROLLBACK'],
    ['savepoint sp1', 'SAVEPOINT'],
    ['release savepoint sp1', 'RELEASE'],
  ])('%s is %s', (sql, control) => {
    expect(transactionControl(sql)).toBe(control);
  });

  it.each(['select 1', 'insert into booking values (1)', 'beginning'])(
    '%s is not transaction control',
    (sql) => {
      expect(transactionControl(sql)).toBeUndefined();
    },
  );
});

const owners = tableOwners();
let n = 0;
const q = (/** @type {number} */ c, /** @type {string} */ sql, d = 1) => ({
  c,
  n: (n += 1),
  d,
  q: sql,
});

describe('attribute', () => {
  it('gives each query the module of its first table', () => {
    const out = attribute(
      [
        q(1, 'select "id" from "movie"'),
        q(1, 'select "id" from "showtime" where "movie_id" = $1'),
        q(2, 'select now()'),
      ],
      owners,
    );
    expect(out.map((r) => r.module)).toEqual(['movies', 'showtimes', NO_TABLE]);
  });

  it("counts a transaction's control for the module of its first other query on that connection", () => {
    // Two interleaved transactions on two connections: the booking on
    // connection 1 starts with the key claim (bookings) and also reads a
    // showtime through a port; connection 2 only reads movies.
    const out = attribute(
      [
        q(1, 'begin isolation level read committed', 0.2),
        q(2, 'begin', 0.1),
        q(1, 'insert into "idempotency_key" ("user_id") values ($1)', 2),
        q(2, 'select "id" from "movie"', 1),
        q(1, 'select "starts_at" from "showtime" where "id" = $1', 1),
        q(2, 'rollback', 0.3),
        q(1, 'savepoint sp1', 0.1),
        q(1, 'commit', 4),
      ],
      owners,
    );
    const byConnection = (/** @type {number} */ c) =>
      out.filter((r) => r.c === c).map((r) => [r.module, r.control]);
    expect(byConnection(1)).toEqual([
      ['bookings', 'BEGIN'],
      ['bookings', undefined],
      ['showtimes', undefined],
      ['bookings', 'SAVEPOINT'],
      ['bookings', 'COMMIT'],
    ]);
    expect(byConnection(2)).toEqual([
      ['movies', 'BEGIN'],
      ['movies', undefined],
      ['movies', 'ROLLBACK'],
    ]);
  });

  it('puts control without other queries into its own bucket', () => {
    const out = attribute(
      [q(3, 'begin'), q(3, 'commit'), q(4, 'commit')],
      owners,
    );
    expect(out.map((r) => r.module)).toEqual([
      TRANSACTION_CONTROL,
      TRANSACTION_CONTROL,
      TRANSACTION_CONTROL,
    ]);
  });

  it('keeps a transaction open across ROLLBACK TO SAVEPOINT', () => {
    const out = attribute(
      [
        q(5, 'begin'),
        q(5, 'savepoint a'),
        q(5, 'rollback to savepoint a'),
        q(5, 'delete from "booking_seat" where "booking_id" = $1'),
        q(5, 'commit'),
      ],
      owners,
    );
    expect(out.every((r) => r.module === 'bookings')).toBe(true);
  });
});

describe('databaseTime', () => {
  it('sums statements, other control and COMMIT separately per module', () => {
    const out = databaseTime(
      attribute(
        [
          q(1, 'begin', 0.5),
          q(1, 'insert into "booking" ("id") values ($1)', 3),
          q(1, 'commit', 4),
          q(2, 'select "id" from "seat"', 2),
        ],
        owners,
      ),
    );
    expect(out).toEqual({
      bookings: {
        queries: 1,
        queryMs: 3,
        controlMs: 0.5,
        commitMs: 4,
        commits: 1,
      },
      seats: { queries: 1, queryMs: 2, controlMs: 0, commitMs: 0, commits: 0 },
    });
  });
});

describe('moduleOfFrame', () => {
  it.each([
    [
      'file:///app/dist/modules/bookings/application/bookings.service.js',
      'f',
      'bookings',
    ],
    [
      'file:///app/packages/bookings/dist/application/bookings.service.js',
      'f',
      'bookings',
    ],
    [
      'file:///app/node_modules/@cinema/bookings/dist/domain/booking.js',
      'f',
      'bookings',
    ],
    ['file:///app/packages/kernel/dist/uuid.js', 'f', 'shared'],
    ['file:///app/dist/shared/db/executor.js', 'f', 'shared'],
    ['file:///app/dist/app/app.js', 'f', 'app'],
    ['file:///app/node_modules/pg/lib/client.js', 'f', 'npm: pg'],
    [
      'file:///app/node_modules/@fastify/ajv-compiler/index.js',
      'f',
      'npm: @fastify/ajv-compiler',
    ],
    ['node:internal/streams/readable', 'f', 'node internals'],
    ['', '(garbage collector)', '(garbage collector)'],
  ])('%s', (url, name, module) => {
    expect(moduleOfFrame(url, name)).toBe(module);
  });
});
