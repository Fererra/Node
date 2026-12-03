import { describe, expect, it } from 'vitest';
import { perfDatabaseConflict, perfUrls } from './env.mjs';

const example = {
  DATABASE_URL: 'postgres://cinema:cinema@localhost:55432/cinema',
  TEST_DATABASE_URL: 'postgres://cinema:cinema@localhost:55432/cinema_test',
  E2E_DATABASE_URL: 'postgres://cinema:cinema@localhost:55432/cinema_e2e',
  PERF_DATABASE_URL: 'postgres://cinema:cinema@localhost:55433/cinema_perf',
};

describe('perfUrls', () => {
  it('takes each URL from .env, else from .env.example', () => {
    const urls = perfUrls(
      { PERF_DATABASE_URL: 'postgres://u:p@db:5432/other' },
      example,
    );
    expect(urls.PERF_DATABASE_URL).toBe('postgres://u:p@db:5432/other');
    expect(urls.DATABASE_URL).toBe(example.DATABASE_URL);
  });

  it('fails without PERF_DATABASE_URL', () => {
    expect(() => perfUrls({}, {})).toThrow(/PERF_DATABASE_URL/);
  });
});

describe('perfDatabaseConflict', () => {
  it('accepts the perf database of .env.example', () => {
    expect(perfDatabaseConflict(example)).toBeUndefined();
  });

  it.each(['DATABASE_URL', 'TEST_DATABASE_URL', 'E2E_DATABASE_URL'])(
    'refuses the database of %s',
    (name) => {
      const urls = {
        ...example,
        // Another spelling of the same database: 127.0.0.1, other user.
        PERF_DATABASE_URL: example[
          /** @type {keyof typeof example} */ (name)
        ].replace('cinema:cinema@localhost', 'other:secret@127.0.0.1'),
      };
      expect(perfDatabaseConflict(urls)).toMatch(new RegExp(name));
    },
  );

  it('allows the same name on another server', () => {
    expect(
      perfDatabaseConflict({
        ...example,
        PERF_DATABASE_URL: 'postgres://cinema:cinema@localhost:55433/cinema',
      }),
    ).toBeUndefined();
  });

  it('refuses the template itself', () => {
    expect(
      perfDatabaseConflict({
        ...example,
        PERF_DATABASE_URL:
          'postgres://cinema:cinema@localhost:55433/cinema_perf_template',
      }),
    ).toMatch(/template/);
  });
});
