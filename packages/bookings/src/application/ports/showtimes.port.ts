/** A showtime as `bookings` reads it from `showtimes`. */
export interface ShowtimeSummary {
  id: string;
  startsAt: Date;
  hallId: string;
  hallNumber: number;
  movieTitle: string;
}

/** What `bookings` needs from `showtimes`. */
export interface ShowtimesPort {
  /** Showtimes with the given ids; unknown ids are skipped. */
  getByIds(ids: readonly string[]): Promise<ShowtimeSummary[]>;
}
