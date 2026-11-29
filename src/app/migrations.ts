// The migration part of the start sequence (ADR-0007): limits and the
// background step that runs after the server listens.
import {
  runDataMigrations,
  runIndexMigrations,
} from '../shared/db/migrations/index.js';
import type { Logger } from '../shared/logger.js';

/** Limit of the schema step on start, the wait for its lock included. */
export const SCHEMA_STEP_LIMIT_MS = 60_000;

export interface BackgroundMigrationOptions {
  url: string;
  log: Logger;
  batchSize: number;
  folders?: { data?: string; indexes?: string };
}

/**
 * Data, then index migrations. A failure is logged and retried on the
 * next start; it never rejects, so the server keeps running. The index
 * step runs even if the data step failed: they don't depend on each other.
 */
export async function runBackgroundMigrations({
  url,
  log,
  batchSize,
  folders = {},
}: BackgroundMigrationOptions): Promise<void> {
  try {
    await runDataMigrations({
      url,
      log,
      batchSize,
      ...(folders.data ? { folder: folders.data } : {}),
    });
  } catch (err) {
    log.error({ err }, 'data migrations failed; retried on the next start');
  }
  try {
    await runIndexMigrations({
      url,
      log,
      ...(folders.indexes ? { folder: folders.indexes } : {}),
    });
  } catch (err) {
    log.error({ err }, 'index migrations failed; retried on the next start');
  }
}
