import { defineConfig } from 'vitest/config';
import { sourceConditions } from '../../vitest.shared.js';

// `npm test --workspace @cinema/bookings`: the library's own tests, with
// fakes for its ports. The root configs run them too (standards/checks.md).
export default defineConfig({
  ...sourceConditions,
  test: { include: ['test/**/*.test.ts'] },
});
