export type Storage = 'memory' | 'postgres';

export interface Config {
  port: number;
  host: string;
  gitSha: string;
  storage: Storage;
  databaseUrl: string | undefined;
  /** Rows per batch of a data migration (ADR-0007). */
  dataMigrationBatchSize: number;
}

/** `STORAGE` env value; unset or empty means `postgres` (NFR-1). */
export function parseStorage(value: string | undefined): Storage {
  if (value === undefined || value === '') return 'postgres';
  if (value === 'memory' || value === 'postgres') return value;
  throw new Error(
    `STORAGE must be "memory" or "postgres", got ${JSON.stringify(value)}`,
  );
}

/** A whole number in `[min, max]`; unset or empty means `fallback`. */
function parseInteger(
  name: string,
  value: string | undefined,
  { fallback, min, max }: { fallback: number; min: number; max: number },
): number {
  if (value === undefined || value === '') return fallback;
  const number = Number(value);
  if (!/^\d+$/.test(value) || number < min || number > max) {
    throw new Error(
      `${name} must be a whole number from ${String(min)} to ${String(max)}, got ${JSON.stringify(value)}`,
    );
  }
  return number;
}

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  return {
    // Render sets PORT; the Dockerfile sets HOST=0.0.0.0 (ADR-0006).
    port: parseInteger('PORT', env.PORT, {
      fallback: 3000,
      min: 0,
      max: 65535,
    }),
    host: env.HOST || '127.0.0.1',
    gitSha: env.GIT_SHA || 'unknown',
    storage: parseStorage(env.STORAGE),
    databaseUrl: env.DATABASE_URL || undefined,
    dataMigrationBatchSize: parseInteger(
      'DATA_MIGRATION_BATCH_SIZE',
      env.DATA_MIGRATION_BATCH_SIZE,
      { fallback: 500, min: 1, max: Number.MAX_SAFE_INTEGER },
    ),
  };
}
