/** The log levels the library uses; the app's logger satisfies it. */
export interface Logger {
  info(fields: object, message?: string): void;
}
