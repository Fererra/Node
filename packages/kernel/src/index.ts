// @cinema/kernel: plain types and helpers, no dependencies and no state
// (spec 05 FR-8, NFR-3). Imports nothing but Node built-ins.
export { compareText } from './compare.js';
export type { ErrorCode } from './errors.js';
export { hasStarted } from './time.js';
export { isUuid, UUID_PATTERN } from './uuid.js';
