// Spec 05 FR-10: prepared statements (shared/db/prepared.ts) still run in
// the transaction of the unit of work. Drizzle binds a prepared statement
// to the connection it was prepared on; one prepared on the pool runs on
// another connection, outside the transaction. These tests show that
// trap, and that the statements of the app don't fall into it.
import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import type { NewBooking } from '@cinema/bookings';
import { DrizzleBookingsRepository } from '../../src/modules/bookings/infrastructure/drizzle-bookings.repository.js';
import {
  createDatabase,
  type DatabaseHandle,
} from '../../src/shared/db/database.js';
import { prepared } from '../../src/shared/db/prepared.js';
import { idempotencyKey } from '../../src/shared/db/schema/bookings.js';
import { createDbUnitOfWork } from '../../src/shared/db/unit-of-work.js';
import { seat, showtimes, users } from '../support/client.js';
import { silent, testDatabaseUrl } from '../support/db.js';
import { bookingRowCounts } from '../support/fixtures.js';

let handle: DatabaseHandle | undefined;
afterEach(async () => {
  await handle?.close();
  handle = undefined;
});

function open(max: number) {
  handle = createDatabase({ url: testDatabaseUrl(), log: silent, max });
  return {
    db: handle.db,
    uow: createDbUnitOfWork(handle, silent),
    repository: new DrizzleBookingsRepository(handle.db, silent),
  };
}

function newBooking(key: string, seatIds: string[]): NewBooking {
  return {
    id: randomUUID(),
    userId: users.alice,
    showtimeId: showtimes.orbitTomorrow,
    seatIds,
    createdAt: new Date('2026-06-01T12:00:00.000Z'),
    idempotencyKey: key,
    requestHash: `hash-${key}`,
  };
}

const keyOf = (db: DatabaseHandle['db']) =>
  db
    .select({ key: idempotencyKey.key })
    .from(idempotencyKey)
    .where(
      and(
        eq(idempotencyKey.userId, sql.placeholder('userId')),
        eq(idempotencyKey.key, sql.placeholder('key')),
      ),
    );

class Rollback extends Error {}

describe('FR-10: prepared statements run in the unit of work', () => {
  it("Drizzle's own: a statement prepared on the pool runs outside the transaction", async () => {
    // Two connections: the pool's statement takes the second one.
    const { db, uow, repository } = open(2);
    const onPool = keyOf(db).prepare('test_key_on_pool');
    const throughExecutor = prepared((tx) =>
      keyOf(tx).prepare('test_key_through_executor'),
    );
    const booking = newBooking('trap', [seat(1, 1, 1)]);
    const values = { userId: booking.userId, key: booking.idempotencyKey };

    const seen = await uow.run(async () => {
      // The claim is written by the transaction and not committed yet.
      expect(await repository.claimKey(booking)).toBeNull();
      // Its booking, so the deferred FK holds at COMMIT.
      expect(await repository.save(booking)).toBe('created');
      return {
        onPool: await onPool.execute(values),
        throughExecutor: await throughExecutor(db).execute(values),
      };
    });

    expect(seen.onPool).toEqual([]);
    expect(seen.throughExecutor).toEqual([{ key: 'trap' }]);
  });

  it('a write through the prepared statements, then a throw: all of it rolled back', async () => {
    const { uow, repository } = open(1);
    const booking = newBooking('rolled-back', [seat(1, 1, 1), seat(1, 1, 2)]);

    await expect(
      uow.run(async () => {
        expect(await repository.claimKey(booking)).toBeNull();
        expect(await repository.save(booking)).toBe('created');
        expect(await repository.takenSeatIds(booking.showtimeId)).toHaveLength(
          2,
        );
        throw new Rollback();
      }),
    ).rejects.toBeInstanceOf(Rollback);

    expect(await bookingRowCounts()).toEqual({
      booking: 0,
      bookingSeat: 0,
      idempotencyKey: 0,
    });
    expect(await repository.takenSeatIds(booking.showtimeId)).toEqual([]);
  });

  it('a statement prepared in one transaction runs in the next one on the same connection', async () => {
    // One connection: both transactions and the reads after them use it.
    const { db, uow, repository } = open(1);
    const statement = prepared((tx) => keyOf(tx).prepare('test_key_reused'));
    const first = newBooking('first', [seat(1, 1, 1)]);
    const second = newBooking('second', [seat(1, 1, 2)]);

    const inFirst = await uow.run(async () => {
      await repository.claimKey(first);
      await repository.save(first);
      return statement(db);
    });
    const inSecond = await uow.run(async () => {
      await repository.claimKey(second);
      await repository.save(second);
      return statement(db);
    });
    // The same statement object, built once for the connection.
    expect(inSecond).toBe(inFirst);
    // and not the one of the pool, used outside a unit of work
    expect(statement(db)).not.toBe(inFirst);

    await expect(
      uow.run(async () => {
        await repository.cancel(first.id, new Date('2026-06-01T13:00:00Z'));
        expect(await repository.takenSeatIds(first.showtimeId)).toEqual([
          seat(1, 1, 2),
        ]);
        throw new Rollback();
      }),
    ).rejects.toBeInstanceOf(Rollback);

    expect(await repository.getById(first.id)).toMatchObject({
      status: 'RESERVED',
      cancelledAt: null,
      seatIds: [seat(1, 1, 1)],
    });
    expect((await repository.takenSeatIds(first.showtimeId)).sort()).toEqual(
      [seat(1, 1, 1), seat(1, 1, 2)].sort(),
    );
  });

  it('two transactions on two connections at once: each statement runs in its own', async () => {
    const { uow, repository } = open(2);
    const kept = newBooking('kept', [seat(1, 1, 1)]);
    const dropped = newBooking('dropped', [seat(1, 1, 2)]);
    // Both are inside their transaction before either ends.
    let arrived = 0;
    let release: () => void = () => undefined;
    const bothInside = new Promise<void>((resolve) => {
      release = resolve;
    });
    const meet = async () => {
      arrived += 1;
      if (arrived === 2) release();
      await bothInside;
    };

    const results = await Promise.allSettled([
      uow.run(async () => {
        await repository.claimKey(kept);
        await meet();
        return repository.save(kept);
      }),
      uow.run(async () => {
        await repository.claimKey(dropped);
        await meet();
        await repository.save(dropped);
        throw new Rollback();
      }),
    ]);

    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected']);
    expect(await bookingRowCounts()).toEqual({
      booking: 1,
      bookingSeat: 1,
      idempotencyKey: 1,
    });
    expect(await repository.getById(kept.id)).toMatchObject({
      seatIds: [seat(1, 1, 1)],
    });
    expect(await repository.getById(dropped.id)).toBeNull();
  });
});
