/**
 * Marks an atomic step (ADR-0004). The app's database implementation
 * runs `work` in a transaction with retries and keeps the transaction in
 * its own request context, so its repositories see it; `work` must have
 * no external side effects, because it may run more than once.
 */
export interface UnitOfWork {
  run<T>(work: () => Promise<T>): Promise<T>;
}
