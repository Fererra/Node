import { defaultServerConditions } from 'vite';
import type { ViteUserConfig } from 'vitest/config';

/**
 * Workspace packages resolve to their TypeScript sources (the "source"
 * export condition), next to Vite's default server conditions, so tests
 * run on a clean checkout before anything is built (spec 05 FR-9).
 */
export const sourceConditions = {
  resolve: { conditions: ['source', ...defaultServerConditions] },
  ssr: { resolve: { conditions: ['source', ...defaultServerConditions] } },
} satisfies ViteUserConfig;
