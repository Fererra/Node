import type { ErrorCode } from '@cinema/kernel';

/**
 * Base class of the library's expected errors. The app's error handler
 * maps `code` to an HTTP status; anything else becomes `500`.
 */
export class BookingsError extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode, message: string) {
    super(message);
    this.name = new.target.name;
    this.code = code;
  }
}

export class NotFoundError extends BookingsError {
  constructor(what: string) {
    super('NOT_FOUND', `${what} not found`);
  }
}

export class SeatTakenError extends BookingsError {
  constructor() {
    super(
      'SEAT_TAKEN',
      'A requested seat is already booked; nothing was booked',
    );
  }
}

export class ShowtimeStartedError extends BookingsError {
  constructor() {
    super('SHOWTIME_STARTED', 'The showtime has already started');
  }
}

export class SeatNotInHallError extends BookingsError {
  constructor() {
    super(
      'SEAT_NOT_IN_HALL',
      "A requested seat doesn't exist or isn't in the showtime's hall",
    );
  }
}

export class IdempotencyKeyReusedError extends BookingsError {
  constructor() {
    super(
      'IDEMPOTENCY_KEY_REUSED',
      'This Idempotency-Key was already used with a different request',
    );
  }
}
