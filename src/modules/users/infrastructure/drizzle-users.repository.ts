import { eq, sql } from 'drizzle-orm';
import type { Database } from '../../../shared/db/database.js';
import { prepared } from '../../../shared/db/prepared.js';
import { users } from '../../../shared/db/schema/users.js';
import type { UsersRepository } from '../application/ports/users.repository.js';
import type { UserSummary } from '../application/users.types.js';

/** The user lookup of every authenticated request (spec 05 FR-10). */
const userById = prepared((db) =>
  db
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(eq(users.id, sql.placeholder('id')))
    .prepare('users_by_id'),
);

export class DrizzleUsersRepository implements UsersRepository {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  async getById(id: string): Promise<UserSummary | null> {
    const [user] = await userById(this.#db).execute({ id });
    return user ?? null;
  }
}
