// Helpers shared by the three migration runners (ADR-0007,
// docs/architecture.md#migrations).
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import type { Logger } from '../../logger.js';

/** A folder of migrations/ at the repo root, from src/ and from dist/. */
function migrationsFolder(kind: string): string {
  return fileURLToPath(
    new URL(`../../../../migrations/${kind}`, import.meta.url),
  );
}

export const SCHEMA_FOLDER = migrationsFolder('schema');
export const DATA_FOLDER = migrationsFolder('data');
export const INDEXES_FOLDER = migrationsFolder('indexes');

/** Advisory lock keys, one per kind, so the kinds never block each other. */
export const LOCK_KEYS = {
  schema: 4_052_001,
  data: 4_052_002,
  indexes: 4_052_003,
} as const;

export type MigrationKind = keyof typeof LOCK_KEYS;

/** `application_name` of each runner's connection, seen in pg_stat_activity. */
export function applicationName(kind: MigrationKind): string {
  return `cinema-${kind}-migrations`;
}

/** Journals of the custom runners; Drizzle keeps its own for schema. */
export const JOURNALS = {
  data: 'data_migrations',
  indexes: 'index_migrations',
} as const;

type Journal = (typeof JOURNALS)[keyof typeof JOURNALS];

/**
 * A dedicated connection of a runner. Its `error` event is logged, so a
 * connection lost in the background doesn't crash the process.
 */
export async function openConnection(
  url: string,
  kind: MigrationKind,
  log: Logger,
  connectionTimeoutMillis = 10_000,
): Promise<pg.Client> {
  const client = new pg.Client({
    connectionString: url,
    application_name: applicationName(kind),
    connectionTimeoutMillis,
  });
  client.on('error', (err) => {
    log.warn({ err, kind }, 'migration connection failed');
  });
  await client.connect();
  return client;
}

export async function closeConnection(client: pg.Client): Promise<void> {
  await client.end().catch(() => undefined);
}

export interface MigrationFile {
  /** The file name without `.sql`, e.g. `0000_backfill`; the journal key. */
  tag: string;
  path: string;
}

/** The `.sql` files of `folder` by name; other files (`.gitkeep`) are ignored. */
export async function listSqlFiles(folder: string): Promise<MigrationFile[]> {
  const names = (await readdir(folder)).filter((n) => n.endsWith('.sql'));
  return names
    .sort()
    .map((name) => ({ tag: name.slice(0, -4), path: join(folder, name) }));
}

/** Creates the journal if needed and returns the tags it holds. */
export async function readJournal(
  client: pg.Client,
  journal: Journal,
): Promise<Set<string>> {
  await client.query('CREATE SCHEMA IF NOT EXISTS drizzle');
  await client.query(
    `CREATE TABLE IF NOT EXISTS drizzle.${journal} (
      name text PRIMARY KEY,
      applied_at timestamptz NOT NULL
    )`,
  );
  const { rows } = await client.query<{ name: string }>(
    `SELECT name FROM drizzle.${journal}`,
  );
  return new Set(rows.map((r) => r.name));
}

export async function recordInJournal(
  client: pg.Client,
  journal: Journal,
  tag: string,
): Promise<void> {
  await client.query(
    `INSERT INTO drizzle.${journal} (name, applied_at) VALUES ($1, $2)`,
    [tag, new Date()],
  );
}

/** A background runner's outcome: skipped when another instance holds its lock. */
export type BackgroundRun<T> =
  { skipped: true } | { skipped: false; applied: T[] };

/**
 * Runs `task` on a dedicated connection that holds the kind's advisory
 * lock, taken with a try-lock: if another instance holds it, nothing runs.
 * Closing the connection releases the lock.
 */
export async function withTryLock<T>(
  url: string,
  kind: 'data' | 'indexes',
  log: Logger,
  task: (client: pg.Client) => Promise<T[]>,
): Promise<BackgroundRun<T>> {
  const client = await openConnection(url, kind, log);
  try {
    const { rows } = await client.query<{ locked: boolean }>(
      'SELECT pg_try_advisory_lock($1) AS locked',
      [LOCK_KEYS[kind]],
    );
    if (!rows[0]?.locked) {
      log.info(
        { kind },
        `${kind} migrations skipped: another instance holds the lock`,
      );
      return { skipped: true };
    }
    return { skipped: false, applied: await task(client) };
  } finally {
    await closeConnection(client);
  }
}
