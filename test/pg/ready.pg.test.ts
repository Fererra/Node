// GET /ready with STORAGE=postgres (docs/api.md#system-endpoints): 200
// while the database is reachable, 503 with the FR-9 error body otherwise.
// The database is a temporary one, so the test can drop it under the app.
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app/app.js';
import { createTempDatabase, type TempDatabase } from '../support/temp-db.js';

let db: TempDatabase | undefined;
let app: FastifyInstance | undefined;

afterEach(async () => {
  await app?.close();
  await db?.drop();
  app = undefined;
  db = undefined;
});

describe('GET /ready (STORAGE=postgres)', () => {
  it('is 200 while the database is reachable, then 503 when it is gone', async () => {
    db = await createTempDatabase();
    app = buildApp({ storage: 'postgres', databaseUrl: db.url });
    await app.ready();

    const ready = await app.inject({ method: 'GET', url: '/ready' });
    expect(ready.statusCode).toBe(200);
    expect(ready.json()).toEqual({ status: 'ready' });

    await db.drop();
    const down = await app.inject({
      method: 'GET',
      url: '/ready',
      headers: { 'x-request-id': 'ready-1' },
    });

    expect(down.statusCode).toBe(503);
    expect(down.json()).toEqual({
      error: {
        code: 'SERVICE_UNAVAILABLE',
        message: 'The database is unavailable, try again later',
        requestId: 'ready-1',
      },
    });
  });
});
