// The migration runners (ADR-0007, docs/architecture.md#migrations).
import type { Logger } from '../../logger.js';
import { runDataMigrations } from './data.js';
import { runIndexMigrations } from './indexes.js';
import { runSchemaMigrations } from './schema.js';

export {
  applicationName,
  LOCK_KEYS,
  type BackgroundRun,
  type MigrationKind,
} from './common.js';
export {
  runDataMigrations,
  type AppliedDataMigration,
  type DataMigrationOptions,
} from './data.js';
export {
  indexNameOf,
  runIndexMigrations,
  type AppliedIndexMigration,
  type IndexMigrationOptions,
} from './indexes.js';
export {
  runSchemaMigrations,
  SchemaMigrationLimitError,
  type SchemaMigrationOptions,
  type SchemaMigrationResult,
} from './schema.js';

export interface AllMigrationsOptions {
  url: string;
  log: Logger;
  schemaLimitMs: number;
  batchSize: number;
  /** Default: the folders of migrations/; tests pass their own. */
  folders?: { schema?: string; data?: string; indexes?: string };
}

/**
 * Schema, data and index migrations in that order, waiting for each
 * (`db:migrate`, tests). On start the image runs the last two in the
 * background instead (src/app/main.ts).
 */
export async function runAllMigrations({
  url,
  log,
  schemaLimitMs,
  batchSize,
  folders = {},
}: AllMigrationsOptions) {
  const schema = await runSchemaMigrations({
    url,
    log,
    limitMs: schemaLimitMs,
    ...(folders.schema ? { folder: folders.schema } : {}),
  });
  const data = await runDataMigrations({
    url,
    log,
    batchSize,
    ...(folders.data ? { folder: folders.data } : {}),
  });
  const indexes = await runIndexMigrations({
    url,
    log,
    ...(folders.indexes ? { folder: folders.indexes } : {}),
  });
  return { schema, data, indexes };
}
