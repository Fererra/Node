// `npm run db:seed -- --yes`: replaces all data in DATABASE_URL with
// buildSeed(now). Never run on start; refuses without --yes and prints
// the target host and database first (spec 04 FR-6).
import { systemClock } from '../../shared/clock.js';
import { loadSeed } from '../db-seed.js';
import { buildSeed } from '../seed.js';
import { runWithDatabase } from './cli.js';
import { seedGuard } from './seed-guard.js';

const url = process.env.DATABASE_URL;
if (url) {
  const guard = seedGuard(process.argv.slice(2), url);
  console.log(guard.target);
  if (!guard.confirmed) {
    console.error(
      'db:seed: refusing to run without --yes: it replaces all data in that database (npm run db:seed -- --yes)',
    );
    process.exit(1);
  }
}

await runWithDatabase('db:seed', ({ db }) =>
  loadSeed(db, buildSeed(systemClock.now())),
);
