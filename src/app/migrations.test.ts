import { describe, expect, it } from 'vitest';
import { runBackgroundMigrations } from './migrations.js';

describe('background migrations', () => {
  it('log a failure of each step and resolve, so the server keeps running', async () => {
    const errors: string[] = [];
    const log = {
      debug: () => undefined,
      info: () => undefined,
      warn: () => undefined,
      error: (_fields: object, message?: string) => {
        errors.push(message ?? '');
      },
    };

    await expect(
      runBackgroundMigrations({
        // Never reached: both folders are missing, so both steps fail first.
        url: 'postgres://nobody@127.0.0.1:1/none',
        log,
        batchSize: 500,
        folders: { data: 'no/such/folder', indexes: 'no/such/folder' },
      }),
    ).resolves.toBeUndefined();

    expect(errors).toEqual([
      'data migrations failed; retried on the next start',
      'index migrations failed; retried on the next start',
    ]);
  });
});
