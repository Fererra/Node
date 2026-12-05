/** Error codes from docs/api.md#errors. */
export type ErrorCode =
  | 'VALIDATION_ERROR'
  | 'UNAUTHORIZED'
  | 'NOT_FOUND'
  | 'SEAT_TAKEN'
  | 'SHOWTIME_STARTED'
  | 'SEAT_NOT_IN_HALL'
  | 'IDEMPOTENCY_KEY_REUSED'
  | 'SERVICE_UNAVAILABLE'
  | 'INTERNAL_ERROR';
