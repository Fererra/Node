/**
 * The slot of a showtime: when and where. All the seat map, the booking
 * and the cancellation need (spec 05 FR-10, ADR-0009).
 */
export interface ShowtimeSlot {
  id: string;
  startsAt: Date;
  hallId: string;
}

/** A showtime as `GET /me/bookings` shows it: the slot, movie and hall. */
export interface ShowtimeSummary extends ShowtimeSlot {
  hallNumber: number;
  movieTitle: string;
}

/** What `bookings` needs from `showtimes`. */
export interface ShowtimesPort {
  /**
   * The showtime's slot, or `null` if there is none with this id. Lean:
   * the implementation reads only the showtime, not its movie or hall.
   */
  getSlot(id: string): Promise<ShowtimeSlot | null>;
  /** Showtimes with the given ids, with movie and hall; unknown skipped. */
  getByIds(ids: readonly string[]): Promise<ShowtimeSummary[]>;
}
