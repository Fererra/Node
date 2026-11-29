import { readFile } from 'node:fs/promises';
import type { Logger } from '../../logger.js';
import {
  DATA_FOLDER,
  JOURNALS,
  listSqlFiles,
  readJournal,
  recordInJournal,
  withTryLock,
  type BackgroundRun,
} from './common.js';

export interface DataMigrationOptions {
  url: string;
  log: Logger;
  /** `$1` of every statement (`DATA_MIGRATION_BATCH_SIZE`). */
  batchSize: number;
  /** migrations/data/ by default; tests pass their own folder. */
  folder?: string;
}

export interface AppliedDataMigration {
  name: string;
  /** Rows changed by each run of the statement; the last one is 0. */
  batches: number[];
}

/**
 * Data migrations (ADR-0007): each file is one SQL statement that updates
 * one batch, with the batch size as `$1` in a subquery
 * (`WHERE id IN (SELECT … LIMIT $1)`). The statement runs on its own, so
 * each batch commits, and repeats until it changes no rows; then the file
 * is recorded in `drizzle.data_migrations`. Skipped when another instance
 * holds the data lock.
 */
export async function runDataMigrations({
  url,
  log,
  batchSize,
  folder = DATA_FOLDER,
}: DataMigrationOptions): Promise<BackgroundRun<AppliedDataMigration>> {
  const files = await listSqlFiles(folder);
  return withTryLock(url, 'data', log, async (client) => {
    const done = await readJournal(client, JOURNALS.data);
    const applied: AppliedDataMigration[] = [];
    for (const file of files) {
      if (done.has(file.tag)) continue;
      const statement = await readFile(file.path, 'utf8');
      const batches: number[] = [];
      log.info({ migration: file.tag, batchSize }, 'data migration started');
      for (;;) {
        // A query with a parameter uses the extended protocol, which
        // rejects a file with more than one statement.
        const result = await client.query(statement, [batchSize]);
        const rows = result.rowCount ?? 0;
        batches.push(rows);
        log.info(
          { migration: file.tag, batch: batches.length, rows },
          'data migration batch',
        );
        if (rows === 0) break;
      }
      await recordInJournal(client, JOURNALS.data, file.tag);
      log.info({ migration: file.tag }, 'data migration applied');
      applied.push({ name: file.tag, batches });
    }
    log.info({ applied: applied.length }, 'data migrations done');
    return applied;
  });
}
