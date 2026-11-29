import { readFile } from 'node:fs/promises';
import type pg from 'pg';
import type { Logger } from '../../logger.js';
import {
  INDEXES_FOLDER,
  JOURNALS,
  listSqlFiles,
  readJournal,
  recordInJournal,
  withTryLock,
  type BackgroundRun,
} from './common.js';

export interface IndexMigrationOptions {
  url: string;
  log: Logger;
  /** migrations/indexes/ by default; tests pass their own folder. */
  folder?: string;
}

export interface AppliedIndexMigration {
  name: string;
  index: string;
  /**
   * created: built; recorded: already valid, only journaled (the process
   * died after building it); rebuilt: was invalid, dropped and built again.
   */
  action: 'created' | 'recorded' | 'rebuilt';
}

const CREATE_CONCURRENTLY = /^\s*create\s+(unique\s+)?index\s+concurrently\s/i;

/** The file name without its number is the index name: `0001_a_idx` -> `a_idx`. */
export function indexNameOf(tag: string): string {
  return tag.replace(/^\d+_/, '');
}

async function indexState(
  client: pg.Client,
  index: string,
): Promise<'missing' | 'valid' | 'invalid'> {
  const { rows } = await client.query<{ valid: boolean }>(
    `SELECT i.indisvalid AS valid
       FROM pg_class c
       JOIN pg_index i ON i.indexrelid = c.oid
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relname = $1 AND n.nspname = current_schema()`,
    [index],
  );
  const row = rows[0];
  if (!row) return 'missing';
  return row.valid ? 'valid' : 'invalid';
}

/**
 * Index migrations (ADR-0007): each file is one `CREATE INDEX
 * CONCURRENTLY`, run outside a transaction. The index is looked up only
 * after the index lock is taken (while another instance builds it, it
 * exists with `indisvalid = false`): valid and not journaled -> only
 * recorded; invalid -> dropped concurrently and built again. Skipped when
 * another instance holds the lock.
 */
export async function runIndexMigrations({
  url,
  log,
  folder = INDEXES_FOLDER,
}: IndexMigrationOptions): Promise<BackgroundRun<AppliedIndexMigration>> {
  const files = await listSqlFiles(folder);
  return withTryLock(url, 'indexes', log, async (client) => {
    const done = await readJournal(client, JOURNALS.indexes);
    const applied: AppliedIndexMigration[] = [];
    for (const file of files) {
      if (done.has(file.tag)) continue;
      const statement = await readFile(file.path, 'utf8');
      const code = statement.replace(/^\s*--.*$/gm, '');
      if (!CREATE_CONCURRENTLY.test(code)) {
        throw new Error(
          `${file.tag}: an index migration must be one CREATE INDEX CONCURRENTLY`,
        );
      }
      const index = indexNameOf(file.tag);
      const state = await indexState(client, index);
      let action: AppliedIndexMigration['action'] = 'recorded';
      if (state !== 'valid') {
        if (state === 'invalid') {
          log.warn({ migration: file.tag, index }, 'dropping an invalid index');
          await client.query(
            `DROP INDEX CONCURRENTLY IF EXISTS ${client.escapeIdentifier(index)}`,
          );
        }
        log.info({ migration: file.tag, index }, 'index migration started');
        await client.query(statement);
        action = state === 'invalid' ? 'rebuilt' : 'created';
      }
      await recordInJournal(client, JOURNALS.indexes, file.tag);
      log.info(
        { migration: file.tag, index, action },
        'index migration applied',
      );
      applied.push({ name: file.tag, index, action });
    }
    log.info({ applied: applied.length }, 'index migrations done');
    return applied;
  });
}
