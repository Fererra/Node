// Temporary databases for the migration tests (spec 04 AC-10, AC-12;
// standards/checks.md#test-levels): created on the server of
// TEST_DATABASE_URL and always dropped WITH (FORCE). Needs CREATEDB, which
// the Compose superuser has.
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { testDatabaseUrl } from './db.js';

function urlOfDatabase(base: string, name: string): string {
  const url = new URL(base);
  url.pathname = `/${name}`;
  return url.toString();
}

/** Runs one query on a short connection to `url`. */
export async function query<T extends pg.QueryResultRow>(
  url: string,
  text: string,
  values: unknown[] = [],
): Promise<T[]> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return (await client.query<T>(text, values)).rows;
  } finally {
    await client.end();
  }
}

export interface TempDatabase {
  name: string;
  url: string;
  drop(): Promise<void>;
}

export async function createTempDatabase(): Promise<TempDatabase> {
  const admin = urlOfDatabase(testDatabaseUrl(), 'postgres');
  const name = `cinema_tmp_${randomBytes(6).toString('hex')}`;
  await query(admin, `CREATE DATABASE "${name}"`);
  return {
    name,
    url: urlOfDatabase(testDatabaseUrl(), name),
    async drop() {
      await query(admin, `DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    },
  };
}

/** A connection of its own, e.g. another instance holding a lock. */
export async function connect(url: string): Promise<pg.Client> {
  const client = new pg.Client({ connectionString: url });
  client.on('error', () => undefined);
  await client.connect();
  return client;
}

/** Polls `check` until it returns true; fails after `timeoutMs`. */
export async function waitFor(
  what: string,
  check: () => Promise<boolean>,
  timeoutMs = 10_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
