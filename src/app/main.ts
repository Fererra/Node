// The start sequence (ADR-0007, docs/architecture.md#migrations): with
// STORAGE=postgres the schema step, then buildApp and listen, then data
// and index migrations in the background. With STORAGE=memory nothing is
// migrated. buildApp itself never migrates.
import { runSchemaMigrations } from '../shared/db/migrations/index.js';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { createLogger } from './logger.js';
import { runBackgroundMigrations, SCHEMA_STEP_LIMIT_MS } from './migrations.js';

const log = createLogger(true);
const config = loadConfig(process.env);
const { databaseUrl } = config;

if (config.storage === 'postgres') {
  if (!databaseUrl) {
    log.fatal('STORAGE=postgres needs DATABASE_URL');
    process.exit(1);
  }
  try {
    await runSchemaMigrations({
      url: databaseUrl,
      log,
      limitMs: SCHEMA_STEP_LIMIT_MS,
    });
  } catch (error) {
    // The deploy fails and the previous release keeps serving.
    log.fatal({ err: error }, 'schema migrations failed');
    process.exit(1);
  }
}

const app = buildApp({
  storage: config.storage,
  gitSha: config.gitSha,
  databaseUrl,
  dbPoolMax: config.dbPoolMax,
  logger: log,
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    // A background migration may still hold a connection; it is safe to
    // stop it: a data batch is one statement, and an index left invalid is
    // rebuilt on the next start.
    void app.close().finally(() => process.exit(0));
  });
}

try {
  // With STORAGE=postgres, `listen` runs `SELECT now()` first (onReady).
  await app.listen({ port: config.port, host: config.host });
} catch (error) {
  app.log.fatal({ err: error }, 'the app failed to start');
  await app.close();
  process.exit(1);
}

if (config.storage === 'postgres' && databaseUrl) {
  void runBackgroundMigrations({
    url: databaseUrl,
    log,
    batchSize: config.dataMigrationBatchSize,
  });
}
