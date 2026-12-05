import type { Database } from './database.js';
import { executor, type Executor } from './executor.js';

/**
 * A named prepared statement (`.prepare(name)` with `sql.placeholder`)
 * that runs where `executor()` points: in the transaction of the current
 * unit of work if there is one, else on the pool (ADR-0004).
 *
 * Drizzle binds a prepared statement to the connection of the instance it
 * was prepared on: one prepared on `db` always runs through the pool, on
 * whatever connection the pool picks, outside any open transaction. So the
 * statement is prepared once per Drizzle session and kept for it: once for
 * the pool, and once for each pooled connection, whose transactions all
 * share that connection's session (`withConnection` in database.ts). The
 * SQL is built at most `pool size + 1` times; every call after that only
 * fills in the values. A session that is dropped takes its statement with
 * it (`WeakMap`).
 *
 * The name must be unique to the statement's text: PostgreSQL keeps a
 * named statement per connection, and pg refuses one name for two texts.
 */
export function prepared<Statement>(
  build: (db: Executor) => Statement,
): (db: Database) => Statement {
  const bySession = new WeakMap<object, Statement>();
  return (db) => {
    const target = executor(db);
    const { session } = target._;
    let statement = bySession.get(session);
    if (statement === undefined) {
      statement = build(target);
      bySession.set(session, statement);
    }
    return statement;
  };
}
