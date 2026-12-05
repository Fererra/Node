/** A user as `bookings` reads it from `users`. */
export interface UserSummary {
  id: string;
  name: string;
}

/** What `bookings` needs from `users`: user loading for FR-4…FR-6. */
export interface UsersPort {
  /** The user, or `null` if there is none with this id. */
  getById(id: string): Promise<UserSummary | null>;
}
