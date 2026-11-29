import { describe, expect, it } from 'vitest';
import { buildApp } from './app.js';

describe('GET /ready (STORAGE=memory)', () => {
  it('returns 200 { status: "ready" }: there is no database to reach', async () => {
    const app = buildApp({ storage: 'memory' });

    const res = await app.inject({ method: 'GET', url: '/ready' });
    await app.close();

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ready' });
  });
});
