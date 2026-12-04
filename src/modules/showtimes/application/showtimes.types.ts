/** `GET /movies/:id/showtimes` item (docs/api.md). */
export interface MovieShowtimeDto {
  id: string;
  startsAt: Date;
  hall: { id: string; number: number };
}

/** What other modules get through `showtimes.getByIds`. */
export interface ShowtimeSummary {
  id: string;
  startsAt: Date;
  hallId: string;
  hallNumber: number;
  movieTitle: string;
}

/**
 * What other modules get through `showtimes.getSlot`: the showtime
 * alone, without the movie and the hall (spec 05 FR-10, ADR-0009).
 */
export interface ShowtimeSlot {
  id: string;
  startsAt: Date;
  hallId: string;
}

export interface ShowtimesService {
  /** Future showtimes of a movie by `startsAt`; unknown movie -> 404. */
  listForMovie(movieId: string): Promise<MovieShowtimeDto[]>;
  /** Showtimes with the given ids; unknown ids are skipped. */
  getByIds(ids: readonly string[]): Promise<ShowtimeSummary[]>;
  /** The showtime's slot, or `null` if there is none with this id. */
  getSlot(id: string): Promise<ShowtimeSlot | null>;
}
