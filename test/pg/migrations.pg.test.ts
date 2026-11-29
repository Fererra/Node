// Spec 04 AC-10, AC-12: the three migration runners (ADR-0007), each test
// on a fresh temporary database. Data and index migrations come from
// test/migrations/ and work on a probe table the test creates.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type pg from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  applicationName,
  LOCK_KEYS,
  runAllMigrations,
  runDataMigrations,
  runIndexMigrations,
  runSchemaMigrations,
  SchemaMigrationLimitError,
  type MigrationKind,
} from '../../src/shared/db/migrations/index.js';
import { silent } from '../support/db.js';
import {
  connect,
  createTempDatabase,
  query,
  waitFor,
  type TempDatabase,
} from '../support/temp-db.js';

const folder = (path: string) =>
  fileURLToPath(new URL(`../migrations/${path}`, import.meta.url));
const DATA = folder('data');
const INDEXES = folder('indexes');
const INDEX = 'migration_probe_flag_idx';

/** Entries of Drizzle's journal in migrations/schema/. */
const SCHEMA_MIGRATIONS = (
  JSON.parse(
    readFileSync(
      new URL('../../migrations/schema/meta/_journal.json', import.meta.url),
      'utf8',
    ),
  ) as { entries: unknown[] }
).entries.length;

let db: TempDatabase;
const others: pg.Client[] = [];

beforeEach(async () => {
  db = await createTempDatabase();
});

afterEach(async () => {
  for (const client of others.splice(0)) {
    await client.end().catch(() => undefined);
  }
  await db.drop();
});

/** Another connection, closed after the test. */
async function other(): Promise<pg.Client> {
  const client = await connect(db.url);
  others.push(client);
  return client;
}

/** Another instance holding the advisory lock of `kind`. */
async function holdLock(kind: MigrationKind): Promise<pg.Client> {
  const client = await other();
  await client.query('SELECT pg_advisory_lock($1)', [LOCK_KEYS[kind]]);
  return client;
}

async function createProbe(rows: number): Promise<void> {
  await query(
    db.url,
    `CREATE TABLE migration_probe (id int PRIMARY KEY, flag boolean NOT NULL DEFAULT false);
     INSERT INTO migration_probe (id) SELECT generate_series(1, ${String(rows)})`,
  );
}

async function count(sql: string, values: unknown[] = []): Promise<number> {
  const rows = await query<{ n: number }>(db.url, sql, values);
  return rows[0]?.n ?? -1;
}

/** Sessions waiting for the advisory lock of `kind` in this database. */
const waitingForLock = (kind: MigrationKind) =>
  count(
    `SELECT count(*)::int AS n FROM pg_locks l
       JOIN pg_database d ON d.oid = l.database
      WHERE l.locktype = 'advisory' AND l.objid = $1 AND l.objsubid = 1
        AND NOT l.granted AND d.datname = $2`,
    [LOCK_KEYS[kind], db.name],
  );

/** Sessions of a runner of `kind` in this database, optionally by wait type. */
const runnerSessions = (kind: MigrationKind, waitEventType?: string) =>
  count(
    `SELECT count(*)::int AS n FROM pg_stat_activity
      WHERE application_name = $1 AND datname = $2
        AND ($3::text IS NULL OR wait_event_type = $3)`,
    [applicationName(kind), db.name, waitEventType ?? null],
  );

const journal = async (table: string) =>
  (
    await query<{ name: string }>(
      db.url,
      `SELECT name FROM drizzle.${table} ORDER BY name`,
    )
  ).map((r) => r.name);

const indexInfo = async () =>
  (
    await query<{ oid: number; valid: boolean }>(
      db.url,
      `SELECT c.oid::int AS oid, i.indisvalid AS valid
         FROM pg_class c JOIN pg_index i ON i.indexrelid = c.oid
        WHERE c.relname = $1`,
      [INDEX],
    )
  )[0];

const all = () =>
  runAllMigrations({
    url: db.url,
    log: silent,
    schemaLimitMs: 20_000,
    batchSize: 2,
    folders: { data: DATA, indexes: INDEXES },
  });

describe('AC-10: two runs in parallel', () => {
  it('schema runs once; the second run waits for the schema lock, then has nothing to apply', async () => {
    await createProbe(5);
    // Both runs start while the lock is held, so both have to wait for it.
    const holder = await holdLock('schema');
    const runs = Promise.all([all(), all()]);
    await waitFor('both runs to wait for the schema lock', async () => {
      return (await waitingForLock('schema')) === 2;
    });
    await holder.end();

    const results = await runs;

    expect(results.map((r) => r.schema.applied).sort()).toEqual([
      0,
      SCHEMA_MIGRATIONS,
    ]);
    expect(
      await count(
        'SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations',
      ),
    ).toBe(SCHEMA_MIGRATIONS);
    // The background kinds also applied each file once, whichever run did.
    const appliedBy = (kind: 'data' | 'indexes') =>
      results.flatMap((r) => {
        const run = r[kind];
        return run.skipped ? [] : run.applied.map((a) => a.name);
      });
    expect(appliedBy('data')).toHaveLength(1);
    expect(appliedBy('indexes')).toHaveLength(1);
  });

  it('a data migration held by one run is skipped by the other', async () => {
    await createProbe(5);
    // A row lock from live traffic keeps the first run inside its batch.
    const traffic = await other();
    await traffic.query('BEGIN');
    await traffic.query(
      'SELECT 1 FROM migration_probe WHERE id = 1 FOR UPDATE',
    );
    const first = runDataMigrations({
      url: db.url,
      log: silent,
      batchSize: 2,
      folder: DATA,
    });
    await waitFor('the first run to wait inside its batch', async () => {
      return (await runnerSessions('data', 'Lock')) === 1;
    });

    const second = await runDataMigrations({
      url: db.url,
      log: silent,
      batchSize: 2,
      folder: DATA,
    });
    expect(second).toEqual({ skipped: true });

    await traffic.query('COMMIT');
    expect(await first).toMatchObject({
      skipped: false,
      applied: [{ name: '0000_mark_probe' }],
    });
  });

  it('an index migration held by one run is skipped by the other', async () => {
    await createProbe(5);
    // CREATE INDEX CONCURRENTLY waits for transactions that wrote the table.
    const traffic = await other();
    await traffic.query('BEGIN');
    await traffic.query('UPDATE migration_probe SET flag = flag WHERE id = 1');
    const first = runIndexMigrations({
      url: db.url,
      log: silent,
      folder: INDEXES,
    });
    await waitFor('the first run to wait inside its build', async () => {
      return (await runnerSessions('indexes', 'Lock')) === 1;
    });

    const second = await runIndexMigrations({
      url: db.url,
      log: silent,
      folder: INDEXES,
    });
    expect(second).toEqual({ skipped: true });

    await traffic.query('COMMIT');
    expect(await first).toEqual({
      skipped: false,
      applied: [{ name: `0000_${INDEX}`, index: INDEX, action: 'created' }],
    });
  });
});

describe('AC-12: the runners', () => {
  it('the schema runner throws at its limit while the lock is held, and its session is gone', async () => {
    await holdLock('schema');
    const started = Date.now();

    await expect(
      runSchemaMigrations({ url: db.url, log: silent, limitMs: 2_000 }),
    ).rejects.toBeInstanceOf(SchemaMigrationLimitError);

    const elapsed = Date.now() - started;
    expect(elapsed).toBeGreaterThanOrEqual(1_900);
    expect(elapsed).toBeLessThan(5_000);
    // Only the runner's cancel ends the lock wait this soon: its
    // statement_timeout (limit + 5 s) would end it at about 7 s.
    await waitFor(
      'the schema session to end',
      async () => (await runnerSessions('schema')) === 0,
      1_000,
    );
    expect(
      await count(
        "SELECT count(*)::int AS n FROM pg_tables WHERE tablename = 'booking'",
      ),
    ).toBe(0);
  });

  it('at the limit the query is cancelled on the server, not left to statement_timeout', async () => {
    // The lock comes free after 1.5 s, so the slow migration starts then,
    // and the limit hits during it, not during the lock wait: its
    // statement_timeout (3 s + 5 s) would end it only at about 9.5 s.
    const holder = await holdLock('schema');
    setTimeout(() => void holder.end(), 1_500);

    await expect(
      runSchemaMigrations({
        url: db.url,
        log: silent,
        limitMs: 3_000,
        folder: folder('schema-slow'),
      }),
    ).rejects.toBeInstanceOf(SchemaMigrationLimitError);

    await waitFor(
      'the schema session to end',
      async () => (await runnerSessions('schema')) === 0,
      700,
    );
    // The migration's transaction rolled back.
    expect(
      await count(
        'SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations',
      ),
    ).toBe(0);
  });

  it('a data migration with batch size 2 changes 5 rows in 3 batches, then a 4th run changes none', async () => {
    await createProbe(5);

    const run = () =>
      runDataMigrations({
        url: db.url,
        log: silent,
        batchSize: 2,
        folder: DATA,
      });

    expect(await run()).toEqual({
      skipped: false,
      applied: [{ name: '0000_mark_probe', batches: [2, 2, 1, 0] }],
    });
    expect(
      await count('SELECT count(*)::int AS n FROM migration_probe WHERE flag'),
    ).toBe(5);
    expect(await run()).toEqual({ skipped: false, applied: [] });
  });

  it('an invalid index is dropped and rebuilt; a valid one missing from the journal is only recorded', async () => {
    await createProbe(5);
    const run = () =>
      runIndexMigrations({ url: db.url, log: silent, folder: INDEXES });
    const actions = async () => {
      const result = await run();
      return result.skipped ? 'skipped' : result.applied.map((a) => a.action);
    };

    expect(await actions()).toEqual(['created']);
    const built = await indexInfo();
    expect(built?.valid).toBe(true);

    // A build that failed halfway leaves an invalid index and no journal row.
    await query(
      db.url,
      `UPDATE pg_index SET indisvalid = false WHERE indexrelid = '${INDEX}'::regclass;
       DELETE FROM drizzle.index_migrations`,
    );
    expect(await actions()).toEqual(['rebuilt']);
    const rebuilt = await indexInfo();
    expect(rebuilt?.valid).toBe(true);
    expect(rebuilt?.oid).not.toBe(built?.oid);

    // The process died after the build: valid, but not in the journal.
    await query(db.url, 'DELETE FROM drizzle.index_migrations');
    expect(await actions()).toEqual(['recorded']);
    expect(await indexInfo()).toEqual(rebuilt);
    expect(await journal('index_migrations')).toEqual([`0000_${INDEX}`]);

    expect(await actions()).toEqual([]);
  });

  it('each kind is recorded only in its own journal, and a rerun applies nothing', async () => {
    await createProbe(5);

    await all();

    expect(
      await count(
        'SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations',
      ),
    ).toBe(SCHEMA_MIGRATIONS);
    expect(await journal('data_migrations')).toEqual(['0000_mark_probe']);
    expect(await journal('index_migrations')).toEqual([`0000_${INDEX}`]);

    expect(await all()).toEqual({
      schema: { applied: 0 },
      data: { skipped: false, applied: [] },
      indexes: { skipped: false, applied: [] },
    });
    expect(
      await count(
        'SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations',
      ),
    ).toBe(SCHEMA_MIGRATIONS);
  });
});
