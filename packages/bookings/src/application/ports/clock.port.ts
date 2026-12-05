/** The source of "now" and of `createdAt` values (NFR-9). */
export interface Clock {
  now(): Date;
}
