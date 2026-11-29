import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import type { Logger } from '../../logger.js';
import {
  closeConnection,
  LOCK_KEYS,
  openConnection,
  SCHEMA_FOLDER,
} from './common.js';

/**
 * `statement_timeout` is the step's limit plus this margin, so the
 * runner's own cancel at the limit always comes first (ADR-0007).
 */
export const STATEMENT_TIMEOUT_MARGIN_MS = 5_000;

export interface SchemaMigrationOptions {
  url: string;
  log: Logger;
  /** Limit of the whole step, the wait for the lock included (60 s in main.ts). */
  limitMs: number;
  /** Drizzle's folder (with meta/_journal.json); migrations/schema/ by default. */
  folder?: string;
}

export interface SchemaMigrationResult {
  /** Migrations this run applied; 0 when another run already had. */
  applied: number;
}

export class SchemaMigrationLimitError extends Error {
  constructor(limitMs: number, options?: ErrorOptions) {
    super(`schema migrations hit the ${String(limitMs)} ms limit`, options);
    this.name = 'SchemaMigrationLimitError';
  }
}

/** SQLSTATE `query_canceled`: `statement_timeout` or `pg_cancel_backend`. */
const QUERY_CANCELED = '57014';

/** True if `error` or its `cause` chain (Drizzle wraps pg errors) is `57014`. */
function isQueryCanceled(error: unknown): boolean {
  for (let e = error, depth = 0; depth < 5; depth++) {
    if (typeof e !== 'object' || e === null) return false;
    const { code, cause } = e as { code?: unknown; cause?: unknown };
    if (code === QUERY_CANCELED) return true;
    e = cause;
  }
  return false;
}

async function appliedCount(client: pg.Client): Promise<number> {
  const exists = await client.query<{ table: string | null }>(
    `SELECT to_regclass('drizzle.__drizzle_migrations')::text AS table`,
  );
  if (!exists.rows[0]?.table) return 0;
  const { rows } = await client.query<{ n: number }>(
    'SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations',
  );
  return rows[0]?.n ?? 0;
}

/**
 * Cancels the query of backend `pid` from a second, short connection:
 * PostgreSQL doesn't notice a closed client while a backend waits for a
 * lock or runs a statement.
 */
async function cancelBackend(
  url: string,
  pid: number,
  log: Logger,
): Promise<void> {
  const client = new pg.Client({
    connectionString: url,
    connectionTimeoutMillis: 5_000,
  });
  client.on('error', () => undefined);
  try {
    await client.connect();
    await client.query('SELECT pg_cancel_backend($1)', [pid]);
  } catch (err) {
    log.warn({ err, pid }, 'schema migrations: could not cancel the query');
  } finally {
    await closeConnection(client);
  }
}

/**
 * The schema step (ADR-0007): on one dedicated connection with
 * `statement_timeout` = the step's limit + 5 s, takes the schema advisory
 * lock (waiting as long as the limit allows), then sets `lock_timeout = 5s`
 * and runs Drizzle's migrator (all pending migrations in one transaction).
 * On the limit it cancels its query from a second connection, closes its
 * own (the transaction rolls back, the lock is released) and throws.
 * `statement_timeout` is only the backstop if the process dies first: the
 * margin makes the runner's cancel always fire before it.
 */
export async function runSchemaMigrations({
  url,
  log,
  limitMs,
  folder = SCHEMA_FOLDER,
}: SchemaMigrationOptions): Promise<SchemaMigrationResult> {
  let client: pg.Client | undefined;
  let pid: number | undefined;
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<'limit'>((resolve) => {
    timer = setTimeout(() => {
      resolve('limit');
    }, limitMs);
  });

  const work = (async (): Promise<number> => {
    client = await openConnection(url, 'schema', log, limitMs);
    const { rows } = await client.query<{ pid: number }>(
      'SELECT pg_backend_pid() AS pid',
    );
    pid = rows[0]?.pid;
    await client.query(
      `SET statement_timeout = ${String(limitMs + STATEMENT_TIMEOUT_MARGIN_MS)}`,
    );
    log.info({ limitMs }, 'schema migrations: waiting for the lock');
    await client.query('SELECT pg_advisory_lock($1)', [LOCK_KEYS.schema]);
    await client.query("SET lock_timeout = '5s'");
    log.info({}, 'schema migrations: lock taken, applying');
    const before = await appliedCount(client);
    await migrate(drizzle({ client }), { migrationsFolder: folder });
    return (await appliedCount(client)) - before;
  })();
  // After the limit `work` fails with the cancelled query; that is expected.
  work.catch(() => undefined);

  try {
    let outcome: number | 'limit';
    try {
      outcome = await Promise.race([work, limit]);
    } catch (error) {
      // The backstop fired first (the timer was held up for longer than
      // the margin, e.g. a blocked event loop): that is the limit too.
      if (isQueryCanceled(error)) {
        throw new SchemaMigrationLimitError(limitMs, { cause: error });
      }
      throw error;
    }
    if (outcome === 'limit') {
      if (pid !== undefined) await cancelBackend(url, pid, log);
      throw new SchemaMigrationLimitError(limitMs);
    }
    log.info({ applied: outcome }, 'schema migrations applied');
    return { applied: outcome };
  } finally {
    clearTimeout(timer);
    if (client) await closeConnection(client);
  }
}
