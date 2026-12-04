// `npm run mutation` (= `make mutation`): spec 03 FR-5, NFR-2, ADR-0005.
// Mutants are never hidden: no `// Stryker disable` comments, no
// `mutator.excludedMutations` and no ignorers. Survivors are classified in
// docs/mutation.md.
/** @type {import('@stryker-mutator/api/core').PartialStrykerOptions} */
export default {
  mutate: [
    'packages/bookings/src/domain/**/*.ts',
    'packages/bookings/src/application/**/*.ts',
    'src/shared/retry.ts',
    'packages/kernel/src/**/*.ts',
    '!**/*.test.ts',
  ],
  // The `npm test` set: unit and in-memory tests, no database.
  testRunner: 'vitest',
  vitest: { configFile: 'vitest.config.ts' },
  checkers: ['typescript'],
  tsconfigFile: 'tsconfig.json',
  coverageAnalysis: 'perTest',
  reporters: ['clear-text', 'progress', 'html', 'json'],
  htmlReporter: { fileName: 'reports/mutation/mutation.html' },
  jsonReporter: { fileName: 'reports/mutation/mutation.json' },
  thresholds: { high: 90, low: 80, break: 80 },
  // Generated folders only (standards/checks.md#test-levels).
  ignorePatterns: ['dist', 'coverage', 'reports'],
  // In place, not in a sandbox copy: the workspace packages are linked
  // into node_modules (node_modules/@cinema/* -> packages/*), so from a
  // sandbox the app's tests would import the original, unmutated package
  // files (spec 05 FR-9). Stryker restores the files when it ends; don't
  // run anything else on the checkout meanwhile.
  inPlace: true,
  tempDirName: '.stryker-tmp',
  cleanTempDir: true,
};
