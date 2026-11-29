import type { FastifyPluginCallback } from 'fastify';
import { ServiceUnavailableError } from '../shared/errors.js';

export interface SystemRoutesOptions {
  gitSha: string;
  /**
   * Rejects when the database can't be reached; with STORAGE=memory there
   * is none, so the app is always ready.
   */
  checkDatabase?: () => Promise<unknown>;
}

const statusSchema = (status: string) => ({
  response: {
    200: {
      type: 'object',
      properties: { status: { type: 'string', const: status } },
      required: ['status'],
    },
  },
});

export const systemRoutes: FastifyPluginCallback<SystemRoutesOptions> = (
  app,
  { gitSha, checkDatabase },
  done,
) => {
  // /health and /ready are polled by the platform, so they are not logged
  // (docs/architecture.md#migrations); errors of /ready aren't either.
  app.get(
    '/health',
    { logLevel: 'silent', schema: statusSchema('ok') },
    () => ({ status: 'ok' }),
  );

  // 200 while the database is reachable, else 503 with the FR-9 error
  // body (docs/api.md#system-endpoints). The server listens only after
  // the schema step, so a ready instance has its schema migrated.
  app.get(
    '/ready',
    { logLevel: 'silent', schema: statusSchema('ready') },
    async () => {
      if (checkDatabase) {
        try {
          await checkDatabase();
        } catch (error) {
          throw new ServiceUnavailableError(
            'The database is unavailable, try again later',
            { cause: error },
          );
        }
      }
      return { status: 'ready' };
    },
  );

  app.get(
    '/version',
    {
      schema: {
        response: {
          200: {
            type: 'object',
            properties: { sha: { type: 'string' } },
            required: ['sha'],
          },
        },
      },
    },
    () => ({ sha: gitSha }),
  );

  done();
};
