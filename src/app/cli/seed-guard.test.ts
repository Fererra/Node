import { describe, expect, it } from 'vitest';
import { describeTarget, seedGuard } from './seed-guard.js';

const URL = 'postgres://cinema:secret@db.example.com:6543/cinema_staging';

describe('db:seed guard (spec 04 FR-6, AC-7)', () => {
  it('refuses without --yes', () => {
    expect(seedGuard([], URL).confirmed).toBe(false);
    expect(seedGuard(['--force', 'yes'], URL).confirmed).toBe(false);
  });

  it('runs with --yes', () => {
    expect(seedGuard(['--yes'], URL).confirmed).toBe(true);
  });

  it('prints the host and the database, never the password', () => {
    const { target } = seedGuard([], URL);

    expect(target).toBe(
      'db:seed: target host db.example.com:6543, database cinema_staging',
    );
    expect(target).not.toContain('secret');
    expect(describeTarget('postgres://u@localhost/x')).toBe(
      'host localhost:5432, database x',
    );
  });
});
