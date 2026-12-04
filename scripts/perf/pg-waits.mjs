// What the app's database sessions are waiting for during a profile run
// (spec 05 FR-4: what the waiting time consists of). The preload sees
// the pool, not the server, so row-lock waits are sampled from the host:
// every INTERVAL_MS one query of pg_stat_activity on a connection of its
// own, counting the app's sessions by state and wait event. A count of
// samples times the interval estimates the session time spent so. The
// summary is a pure function, tested in scripts/perf/pg-waits.test.mjs.
import pg from 'pg';

export const INTERVAL_MS = 50;

/**
 * @typedef {{ state: string | null, wait_event_type: string | null, wait_event: string | null, query: string | null }} SessionRow
 * @typedef {{ at: number, rows: SessionRow[] }} Snapshot
 */

/** @param {Record<string, number>} map @param {string} key @param {number} n */
function add(map, key, n) {
  map[key] = (map[key] ?? 0) + n;
}

/**
 * Session time by state and by wait event, and the lock waits by event
 * and by statement, estimated from the snapshots.
 *
 * @param {Snapshot[]} snapshots
 */
export function summarizeWaits(snapshots) {
  const first = snapshots[0];
  const last = snapshots[snapshots.length - 1];
  const durationMs = first && last ? last.at - first.at : 0;
  // The real interval, not the requested one: a sample takes time.
  const intervalMs =
    snapshots.length > 1 ? durationMs / (snapshots.length - 1) : INTERVAL_MS;

  /** @type {Record<string, number>} */
  const byState = {};
  /** @type {Record<string, number>} */
  const byEvent = {};
  /** @type {Record<string, number>} */
  const lockByEvent = {};
  /** @type {Record<string, number>} */
  const lockByStatement = {};
  let sessions = 0;
  for (const { rows } of snapshots) {
    sessions += rows.length;
    for (const row of rows) {
      add(byState, row.state ?? 'unknown', intervalMs);
      if (row.state !== 'active') continue;
      const event = row.wait_event_type
        ? `${row.wait_event_type}: ${row.wait_event ?? '?'}`
        : 'running (no wait event)';
      add(byEvent, event, intervalMs);
      if (row.wait_event_type === 'Lock') {
        add(lockByEvent, row.wait_event ?? '?', intervalMs);
        add(lockByStatement, row.query ?? '?', intervalMs);
      }
    }
  }
  const sorted = (/** @type {Record<string, number>} */ map) =>
    Object.entries(map)
      .sort(([, a], [, b]) => b - a)
      .map(([name, ms]) => ({ name, ms }));
  const lockMs = Object.values(lockByEvent).reduce((a, b) => a + b, 0);
  return {
    samples: snapshots.length,
    intervalMs,
    durationMs,
    meanSessions: snapshots.length ? sessions / snapshots.length : 0,
    byState: sorted(byState),
    byEvent: sorted(byEvent),
    lockMs,
    lockByEvent: sorted(lockByEvent),
    lockByStatement: sorted(lockByStatement),
  };
}

/**
 * Starts sampling the sessions of `url`'s database other than its own;
 * `stop()` ends it and returns the summary.
 *
 * @param {string} url
 * @param {number} [intervalMs]
 */
export async function startWaitSampler(url, intervalMs = INTERVAL_MS) {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  /** @type {Snapshot[]} */
  const snapshots = [];
  let running = true;
  const loop = (async () => {
    while (running) {
      const started = performance.now();
      const { rows } = await client.query(
        `SELECT state, wait_event_type, wait_event,
                left(regexp_replace(query, '\\s+', ' ', 'g'), 100) AS query
           FROM pg_stat_activity
          WHERE datname = current_database()
            AND backend_type = 'client backend'
            AND pid <> pg_backend_pid()`,
      );
      snapshots.push({ at: started, rows });
      const wait = intervalMs - (performance.now() - started);
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    }
  })();
  return {
    async stop() {
      running = false;
      await loop;
      await client.end();
      return summarizeWaits(snapshots);
    },
  };
}
