// Spec 05 FR-5, AC-4: the replay keeps the captured order and skips the
// visit's own transaction control; plans name used, unused and possibly
// missing indexes.
import { describe, expect, it } from 'vitest';
import { indexFindings, planNodes, replayQueries } from './explain-lib.mjs';

/** @param {number} n @param {string} q @param {Record<string, unknown>} [extra] */
const query = (n, q, extra = {}) => ({
  t: 'q',
  c: 1,
  p: true,
  n,
  d: 1,
  q,
  v: [n],
  ...extra,
});

describe('replayQueries', () => {
  const records = [
    // Before the mark: startup and /ready checks.
    query(1, 'select now()'),
    { t: 'mark', at: 0 },
    // Completion order differs from the original order (n).
    query(3, 'insert into "idempotency_key" values ($1)'),
    query(2, 'begin isolation level read committed'),
    query(4, 'savepoint sp1'),
    query(5, 'insert into "booking" values ($1)'),
    query(6, 'release savepoint sp1'),
    query(7, 'commit'),
    { t: 'w', s: 0, d: 0.1 },
    query(8, 'select 1 from "drizzle"."index_migrations"', { p: false }),
    query(9, 'begin'),
    query(10, 'update "booking" set "status" = $1'),
    query(11, 'ROLLBACK'),
    query(12, 'select "id" from "booking"'),
  ];

  it('keeps the original order and skips BEGIN, COMMIT, ROLLBACK, SAVEPOINT and RELEASE', () => {
    expect(replayQueries(records).map((r) => r.n)).toEqual([3, 5, 10, 12]);
  });

  it('records which control statements were skipped before each query', () => {
    const out = replayQueries(records);
    expect(out.map((r) => r.skipped)).toEqual([
      ['begin isolation level read committed'],
      ['savepoint sp1'],
      ['release savepoint sp1', 'commit', 'begin'],
      ['ROLLBACK'],
    ]);
  });

  it('keeps the values, and leaves out queries before the mark and of non-pooled clients', () => {
    const out = replayQueries(records);
    expect(out[0]?.v).toEqual([3]);
    expect(out.some((r) => r.q.includes('drizzle'))).toBe(false);
    expect(out.some((r) => r.q === 'select now()')).toBe(false);
  });
});

const plan = {
  'Node Type': 'Nested Loop',
  'Plan Rows': 10,
  'Actual Rows': 4,
  'Actual Loops': 1,
  'Actual Total Time': 2.5,
  Plans: [
    {
      'Node Type': 'Index Scan',
      'Relation Name': 'booking',
      'Index Name': 'booking_user_id_created_at_idx',
      'Index Cond': '(user_id = $1)',
      'Plan Rows': 5,
      'Actual Rows': 4,
      'Actual Loops': 1,
      'Actual Total Time': 0.1,
      'Shared Hit Blocks': 7,
      'Shared Read Blocks': 1,
    },
    {
      'Node Type': 'Seq Scan',
      'Relation Name': 'booking_seat',
      Filter: '(booking_id = booking.id)',
      'Plan Rows': 2,
      'Actual Rows': 1,
      'Actual Loops': 4,
      'Rows Removed by Filter': 1000,
      'Actual Total Time': 0.5,
    },
  ],
};

describe('planNodes', () => {
  it('lists every node with estimated against actual rows (per loop × loops)', () => {
    const nodes = planNodes(plan);
    expect(nodes.map((n) => [n.depth, n.type, n.estimated, n.actual])).toEqual([
      [0, 'Nested Loop', 10, 4],
      [1, 'Index Scan', 5, 4],
      [1, 'Seq Scan', 2, 4],
    ]);
    expect(nodes[1]).toMatchObject({
      relation: 'booking',
      index: 'booking_user_id_created_at_idx',
      hit: 7,
      read: 1,
    });
    expect(nodes[2]).toMatchObject({ removed: 4000, timeMs: 2 });
  });
});

describe('indexFindings', () => {
  it('names used, unused and possibly missing indexes', () => {
    const findings = indexFindings(
      [planNodes(plan)],
      [
        { table: 'booking', index: 'booking_user_id_created_at_idx' },
        { table: 'booking', index: 'booking_showtime_id_idx' },
      ],
    );
    expect([...findings.used.keys()]).toEqual([
      'booking_user_id_created_at_idx',
    ]);
    expect(findings.unused).toEqual([
      { table: 'booking', index: 'booking_showtime_id_idx' },
    ]);
    expect(findings.missing).toEqual([
      {
        query: 1,
        relation: 'booking_seat',
        filter: '(booking_id = booking.id)',
        removed: 4000,
        actual: 4,
      },
    ]);
  });
});
