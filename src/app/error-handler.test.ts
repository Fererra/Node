import {
  IdempotencyKeyReusedError,
  NotFoundError as BookingsNotFoundError,
  SeatNotInHallError,
  SeatTakenError,
  ShowtimeStartedError,
} from '@cinema/bookings';
import type { ErrorCode } from '@cinema/kernel';
import { describe, expect, it } from 'vitest';
import {
  AppError,
  NotFoundError,
  ServiceUnavailableError,
  UnauthorizedError,
} from '../shared/errors.js';
import { buildApp } from './app.js';

/** An app with one extra route that throws `error`. */
async function appThrowing(error: unknown) {
  const app = buildApp({ storage: 'memory' });
  app.get('/test/throw', () => {
    throw error;
  });
  app.post(
    '/test/validated',
    {
      schema: {
        body: {
          type: 'object',
          required: ['ids'],
          properties: { ids: { type: 'array', items: { type: 'string' } } },
        },
      },
    },
    () => ({ ok: true }),
  );
  await app.ready();
  return app;
}

describe('global error handler', () => {
  it.each<[ErrorCode, number]>([
    ['VALIDATION_ERROR', 400],
    ['UNAUTHORIZED', 401],
    ['NOT_FOUND', 404],
    ['SEAT_TAKEN', 409],
    ['SHOWTIME_STARTED', 422],
    ['SEAT_NOT_IN_HALL', 422],
    ['IDEMPOTENCY_KEY_REUSED', 422],
    ['SERVICE_UNAVAILABLE', 503],
    ['INTERNAL_ERROR', 500],
  ])('maps AppError %s to %i', async (code, status) => {
    const app = await appThrowing(new AppError(code, `message for ${code}`));
    const res = await app.inject({
      method: 'GET',
      url: '/test/throw',
      headers: { 'x-request-id': 'req-1' },
    });

    expect(res.statusCode).toBe(status);
    expect(res.json()).toEqual({
      error: { code, message: `message for ${code}`, requestId: 'req-1' },
    });
    await app.close();
  });

  it.each([
    ['UnauthorizedError', new UnauthorizedError(), 401],
    ['NotFoundError', new NotFoundError('Movie'), 404],
    ['ServiceUnavailableError', new ServiceUnavailableError('down'), 503],
  ])('maps %s', async (_name, error, status) => {
    const app = await appThrowing(error);
    const res = await app.inject({ method: 'GET', url: '/test/throw' });
    expect(res.statusCode).toBe(status);
    await app.close();
  });

  it.each([
    ['SeatTakenError', new SeatTakenError(), 409],
    ['ShowtimeStartedError', new ShowtimeStartedError(), 422],
    ['SeatNotInHallError', new SeatNotInHallError(), 422],
    ['IdempotencyKeyReusedError', new IdempotencyKeyReusedError(), 422],
    ['NotFoundError', new BookingsNotFoundError('Booking'), 404],
  ])(
    'maps the bookings library error %s by its code',
    async (_name, error, status) => {
      const app = await appThrowing(error);
      const res = await app.inject({
        method: 'GET',
        url: '/test/throw',
        headers: { 'x-request-id': 'req-1' },
      });
      expect(res.statusCode).toBe(status);
      expect(res.json()).toEqual({
        error: { code: error.code, message: error.message, requestId: 'req-1' },
      });
      await app.close();
    },
  );

  it.each([
    ['a pg unique violation', '23505'],
    ['a Node error', 'ERR_INVALID_ARG_TYPE'],
    ['a code that only looks like ours', 'not_found'],
  ])(
    'answers 500 for %s (code %s is not in ErrorCode)',
    async (_what, code) => {
      const app = await appThrowing(
        Object.assign(new Error('secret detail'), { code }),
      );
      const res = await app.inject({ method: 'GET', url: '/test/throw' });
      expect(res.statusCode).toBe(500);
      expect(res.json()).toMatchObject({
        error: { code: 'INTERNAL_ERROR', message: 'Internal server error' },
      });
      await app.close();
    },
  );

  it('turns a database-unavailable error into 503 SERVICE_UNAVAILABLE (FR-9)', async () => {
    const refused = Object.assign(
      new Error('connect ECONNREFUSED 127.0.0.1:55432'),
      { code: 'ECONNREFUSED' },
    );
    const app = await appThrowing(
      new Error('Failed query: select 1', { cause: refused }),
    );
    const res = await app.inject({ method: 'GET', url: '/test/throw' });

    expect(res.statusCode).toBe(503);
    expect(res.json<{ error: Record<string, unknown> }>().error).toMatchObject({
      code: 'SERVICE_UNAVAILABLE',
    });
    expect(res.body).not.toContain('55432');
    await app.close();
  });

  it('turns any other error into 500 INTERNAL_ERROR with a generic message', async () => {
    const app = await appThrowing(new Error('secret connection string'));
    const res = await app.inject({ method: 'GET', url: '/test/throw' });

    expect(res.statusCode).toBe(500);
    const body = res.json<{ error: Record<string, unknown> }>();
    expect(body.error).toMatchObject({
      code: 'INTERNAL_ERROR',
      message: 'Internal server error',
    });
    expect(res.body).not.toContain('secret');
    await app.close();
  });

  it('turns schema validation errors into 400 VALIDATION_ERROR', async () => {
    const app = await appThrowing(new Error('unused'));
    const res = await app.inject({
      method: 'POST',
      url: '/test/validated',
      payload: { ids: 'not-an-array' },
    });

    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({
      error: { code: 'VALIDATION_ERROR' },
    });
    await app.close();
  });

  it('turns malformed JSON into 400 VALIDATION_ERROR', async () => {
    const app = await appThrowing(new Error('unused'));
    const res = await app.inject({
      method: 'POST',
      url: '/test/validated',
      headers: { 'content-type': 'application/json' },
      payload: '{"ids": [',
    });

    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({
      error: { code: 'VALIDATION_ERROR' },
    });
    await app.close();
  });

  it('answers an unknown route with 404 NOT_FOUND in the same body', async () => {
    const app = await appThrowing(new Error('unused'));
    const res = await app.inject({
      method: 'GET',
      url: '/nope',
      headers: { 'x-request-id': 'req-404' },
    });

    expect(res.statusCode).toBe(404);
    expect(res.headers['x-request-id']).toBe('req-404');
    expect(res.json()).toEqual({
      error: {
        code: 'NOT_FOUND',
        message: 'Route GET /nope not found',
        requestId: 'req-404',
      },
    });
    await app.close();
  });
});
