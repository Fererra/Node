// Spec 05 FR-4, AC-3: the premiere profile shows what the waiting
// consists of (statement times, connection wait, lock waits).
import { describe, expect, it } from 'vitest';
import { summarizeWaits } from './pg-waits.mjs';
import { profileMarkdown, statementTimes } from './profile-summary.mjs';

describe('statementTimes', () => {
  it('sums the time per statement text, slowest total first', () => {
    const rows = statementTimes([
      { q: 'select 1', d: 1 },
      { q: 'insert into  "booking_seat"\n values ($1)', d: 40 },
      { q: 'insert into "booking_seat" values ($1)', d: 60 },
      { q: 'select 1', d: 3 },
    ]);
    expect(rows).toEqual([
      {
        statement: 'insert into "booking_seat" values ($1)',
        count: 2,
        totalMs: 100,
        p50: 40,
        p95: 60,
        max: 60,
      },
      { statement: 'select 1', count: 2, totalMs: 4, p50: 1, p95: 3, max: 3 },
    ]);
  });
});

describe('profileMarkdown for the premiere', () => {
  const summary = {
    requests: 100,
    wallMs: 10_000,
    cpuMs: 5_000,
    cpuShare: 0.5,
    eventLoopMs: { p50: 1, p99: 5, max: 9 },
    connectionWaitMs: { count: 50, totalMs: 2_000, p50: 30, p95: 90, max: 120 },
    poolWaiting: { max: 40, mean: 12 },
    memory: [{ seconds: 0, rssMb: 100, heapUsedMb: 50, heapTotalMb: 60 }],
    database: {},
    statements: statementTimes([
      { q: 'insert into "booking_seat" values ($1)', d: 250 },
    ]),
    statementMs: 250,
    cpu: undefined,
  };
  const waits = summarizeWaits([
    {
      at: 0,
      rows: [
        {
          state: 'active',
          wait_event_type: 'Lock',
          wait_event: 'transactionid',
          query: 'insert into "booking_seat" values ($1)',
        },
      ],
    },
    { at: 1000, rows: [] },
  ]);
  const md = profileMarkdown(summary, {
    command: 'npm run perf:profile -- --scenario=premiere',
    version: 'abc1234',
    scenario: 'premiere',
    waits,
  });

  it('names the premiere and says where the waiting goes', () => {
    expect(md).toContain('# CPU and database profile of the premiere');
    expect(md).toContain('## What the waiting consists of');
    expect(md).toContain(
      '- Connection wait at `pool.connect`: 50 waits, 2.0 s in total (20.00 ms / request)',
    );
    expect(md).toContain('max 40, mean 12.00');
    expect(md).toContain('about 1.0 s of session time');
    expect(md).toContain('| active: Lock: transactionid | 1.0 | 1.00 |');
    expect(md).toContain('| `insert into "booking_seat" values ($1)` | 1.00 |');
    expect(md).toContain(
      '| `insert into "booking_seat" values ($1)` | 1 | 0.25 | 250.00 | 250.00 | 250.00 |',
    );
  });

  it('shows memory every second', () => {
    expect(md).toContain('Every second:');
  });
});
