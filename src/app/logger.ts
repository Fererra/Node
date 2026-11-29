import type { FastifyBaseLogger } from 'fastify';
import { pino, type Logger as PinoLogger } from 'pino';
import { contextLogFields } from '../shared/logger.js';

export type AppLogger = PinoLogger;

export type LoggerOption =
  | boolean
  | {
      level?: string;
      /** Where JSON lines go (tests capture them); stdout by default. */
      stream?: { write(line: string): void };
    }
  /** A logger made by `createLogger`, e.g. the one main.ts starts with. */
  | AppLogger;

function isLogger(option: LoggerOption): option is AppLogger {
  return typeof option === 'object' && 'child' in option;
}

/**
 * The app's pino logger: every line gets `requestId` and `userId` from
 * the request context (FR-8), whichever layer writes it. main.ts creates
 * it before the schema step, so migration and server lines share a format.
 */
export function createLogger(option: Exclude<LoggerOption, false>): AppLogger {
  if (isLogger(option)) return option;
  const { level = 'info', stream } = option === true ? {} : option;
  const options = { level, mixin: () => contextLogFields() };
  return stream ? pino(options, stream) : pino(options);
}

/** `loggerInstance` for Fastify; `undefined` (no logging) for `false`. */
export function loggerInstance(
  option: LoggerOption,
): FastifyBaseLogger | undefined {
  return option === false ? undefined : createLogger(option);
}
