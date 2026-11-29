// The start sequence's migration settings and background step (ADR-0007).

/** Limit of the schema step on start, the wait for its lock included. */
export const SCHEMA_STEP_LIMIT_MS = 60_000;
