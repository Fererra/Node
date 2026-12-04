import { randomUUID } from 'node:crypto';
import { getContext, runWithContext } from '../context.js';
import type { Logger } from '../logger.js';
import { withRetry } from '../retry.js';
import type { UnitOfWork } from '../unit-of-work.js';
import type { DatabaseHandle } from './database.js';

/**
 * Database `UnitOfWork` (ADR-0004): `work` runs in a `READ COMMITTED`
 * transaction stored in the request context, with up to 3 attempts on
 * `40001` / `40P01` (then `503`). An error thrown by `work` rolls back and
 * is rethrown unchanged. A nested `run` reuses the outer transaction.
 *
 * The transaction is opened on the Drizzle instance of its connection
 * (`withConnection`), not on the pool: Drizzle binds a prepared statement
 * to the connection of the instance it was prepared on, so statements
 * prepared inside a transaction can be reused by later transactions on
 * the same connection (shared/db/prepared.ts).
 */
export function createDbUnitOfWork(
  database: Pick<DatabaseHandle, 'withConnection'>,
  log: Logger,
): UnitOfWork {
  return {
    run(work) {
      const context = getContext();
      if (context?.transaction !== undefined) return work();

      return withRetry(
        () =>
          database.withConnection((connection) =>
            connection.transaction(
              (transaction) =>
                runWithContext(
                  {
                    ...(context ?? { requestId: randomUUID() }),
                    transaction,
                  },
                  work,
                ),
              { isolationLevel: 'read committed' },
            ),
          ),
        { log },
      );
    },
  };
}
