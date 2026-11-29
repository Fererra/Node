/** Host, port and database of `url`, without the user or the password. */
export function describeTarget(url: string): string {
  const u = new URL(url);
  const database = decodeURIComponent(u.pathname.replace(/^\//, ''));
  return `host ${u.hostname}:${u.port || '5432'}, database ${database || '(default)'}`;
}

export interface SeedGuard {
  /** Printed before anything else, so the target is visible either way. */
  target: string;
  /** Seed replaces all data, so it runs only with `--yes` (spec 04 FR-6). */
  confirmed: boolean;
}

export function seedGuard(args: readonly string[], url: string): SeedGuard {
  return {
    target: `db:seed: target ${describeTarget(url)}`,
    confirmed: args.includes('--yes'),
  };
}
