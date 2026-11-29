// `npm run db:migrate`: applies schema, data and index migrations to
// DATABASE_URL, in that order, and waits for them (ADR-0007).
import { runAllMigrations } from '../../shared/db/migrations/index.js';
import { loadConfig } from '../config.js';
import { SCHEMA_STEP_LIMIT_MS } from '../migrations.js';
import { cliLog } from './cli.js';

const config = loadConfig(process.env);
if (!config.databaseUrl) {
  console.error('db:migrate: DATABASE_URL is not set (see .env.example)');
  process.exit(1);
}

try {
  await runAllMigrations({
    url: config.databaseUrl,
    log: cliLog,
    schemaLimitMs: SCHEMA_STEP_LIMIT_MS,
    batchSize: config.dataMigrationBatchSize,
  });
  console.log('db:migrate: done');
} catch (error) {
  console.error('db:migrate: failed', error);
  process.exitCode = 1;
}
