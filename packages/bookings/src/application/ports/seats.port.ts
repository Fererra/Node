/** A seat of a hall, for the seat map. */
export interface HallSeat {
  id: string;
  row: number;
  number: number;
  type: 'STANDARD' | 'VIP';
}

/** A seat by id, with its hall. */
export interface SeatSummary {
  id: string;
  hallId: string;
  row: number;
  number: number;
}

/** What `bookings` needs from `seats`. */
export interface SeatsPort {
  /** Seats of the hall by row and number. */
  getByHall(hallId: string): Promise<HallSeat[]>;
  /** Seats with the given ids, by row and number; unknown ids are skipped. */
  getByIds(ids: readonly string[]): Promise<SeatSummary[]>;
}
