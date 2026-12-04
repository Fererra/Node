// The estimate of session time by state and wait event from sampled
// pg_stat_activity rows (spec 05 FR-4: what the waiting consists of).
import { describe, expect, it } from 'vitest';
import { summarizeWaits } from './pg-waits.mjs';

const lockedInsert = 'insert into "booking_seat" (...) on conflict do nothing';

/** @param {string | null} state @param {string | null} type @param {string | null} event @param {string} [query] */
const row = (state, type, event, query = 'select 1') => ({
  state,
  wait_event_type: type,
  wait_event: event,
  query,
});

describe('summarizeWaits', () => {
  // Three snapshots 100 ms apart: two seconds' worth of nothing would be
  // dull, so each shows a booking waiting for another's transaction.
  const snapshots = [
    {
      at: 0,
      rows: [
        row('active', 'Lock', 'transactionid', lockedInsert),
        row('active', null, null),
        row('idle in transaction', 'Client', 'ClientRead'),
      ],
    },
    {
      at: 100,
      rows: [
        row('active', 'Lock', 'transactionid', lockedInsert),
        row('active', 'Lock', 'tuple', 'update "booking" ...'),
        row('idle', 'Client', 'ClientRead'),
      ],
    },
    { at: 200, rows: [row('active', 'IO', 'DataFileRead')] },
  ];
  const summary = summarizeWaits(snapshots);

  it('uses the real interval between samples', () => {
    expect(summary).toMatchObject({
      samples: 3,
      intervalMs: 100,
      durationMs: 200,
    });
    expect(summary.meanSessions).toBeCloseTo(7 / 3);
  });

  it('estimates session time by state', () => {
    expect(summary.byState).toEqual([
      { name: 'active', ms: 500 },
      { name: 'idle in transaction', ms: 100 },
      { name: 'idle', ms: 100 },
    ]);
  });

  it('splits active time by wait event', () => {
    expect(summary.byEvent).toEqual([
      { name: 'Lock: transactionid', ms: 200 },
      { name: 'running (no wait event)', ms: 100 },
      { name: 'Lock: tuple', ms: 100 },
      { name: 'IO: DataFileRead', ms: 100 },
    ]);
  });

  it('sums the lock waits by event and by statement', () => {
    expect(summary.lockMs).toBe(300);
    expect(summary.lockByEvent).toEqual([
      { name: 'transactionid', ms: 200 },
      { name: 'tuple', ms: 100 },
    ]);
    expect(summary.lockByStatement[0]).toEqual({
      name: lockedInsert,
      ms: 200,
    });
  });

  it('is empty without samples', () => {
    expect(summarizeWaits([])).toMatchObject({ samples: 0, lockMs: 0 });
  });
});
