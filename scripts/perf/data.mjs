// `npm run perf:data -- --yes` (spec 05 FR-1, AC-1; ADR-0008): builds the
// template database cinema_perf_template on the server of
// PERF_DATABASE_URL (all three kinds of migrations, then the generated
// data), recreates PERF_DATABASE_URL's database from it and prints the
// counts, seats per booking, occupancy, the past/future split and a
// checksum without dates. The users and premieres for k6 and the stats
// go to perf/out/data.json. `npm run perf:data` builds dist/ first: the
// migrations run through the built migrate CLI.
import { writeFileSync } from 'node:fs';
import pg from 'pg';
import {
  OUT_DIR,
  perfDatabaseUrl,
  quoteIdent,
  recreateFromTemplate,
  run,
  startPerfPostgres,
  step,
  withMaintenance,
  writableDir,
} from './common.mjs';
import { describeTarget, TEMPLATE_DATABASE, urlOfDatabase } from './env.mjs';
import { dataStats, fillDatabase, SEED } from './generate.mjs';

export const DATA_FILE = `${OUT_DIR}/data.json`;

/**
 * @param {{ yes: boolean }} options
 * @returns {Promise<ReturnType<typeof dataStats> extends Promise<infer S> ? S : never>}
 */
export async function perfData({ yes }) {
  const url = perfDatabaseUrl();
  const templateUrl = urlOfDatabase(url, TEMPLATE_DATABASE);
  console.log(`perf:data: target ${describeTarget(url)}`);
  console.log(`perf:data: template ${describeTarget(templateUrl)}`);
  if (!yes) {
    throw new Error(
      'perf:data: refusing to run without --yes: it drops and recreates both databases (npm run perf:data -- --yes)',
    );
  }

  step('perf:data: perf PostgreSQL (Docker Compose, profile perf)');
  await startPerfPostgres();

  step(`perf:data: recreate ${TEMPLATE_DATABASE}`);
  await withMaintenance(url, async (client) => {
    // A copy can't be made while the template has connections, and a
    // template can't be dropped while it is marked as one.
    await client.query(
      `DROP DATABASE IF EXISTS ${quoteIdent(TEMPLATE_DATABASE)} WITH (FORCE)`,
    );
    await client.query(`CREATE DATABASE ${quoteIdent(TEMPLATE_DATABASE)}`);
  });

  step('perf:data: schema, data and index migrations (built migrate CLI)');
  await run(process.execPath, ['dist/app/cli/migrate.js'], {
    env: { ...process.env, DATABASE_URL: templateUrl },
  });

  const now = new Date();
  step(`perf:data: generate (seed ${String(SEED)}, now ${now.toISOString()})`);
  const client = new pg.Client({ connectionString: templateUrl });
  await client.connect();
  let ids;
  try {
    ids = await fillDatabase(client, now);
  } finally {
    await client.end();
  }

  step('perf:data: recreate the perf database from the template');
  await recreateFromTemplate(url);

  const check = new pg.Client({ connectionString: url });
  await check.connect();
  let stats;
  try {
    stats = await dataStats(check, now);
  } finally {
    await check.end();
  }

  writableDir(OUT_DIR);
  writeFileSync(
    DATA_FILE,
    JSON.stringify({
      generatedAt: now.toISOString(),
      seed: SEED,
      ...ids,
      stats,
    }),
  );
  printStats(stats);
  return stats;
}

/** @param {Awaited<ReturnType<typeof dataStats>>} stats */
export function printStats(stats) {
  console.log('\nperf:data: rows');
  for (const [table, n] of Object.entries(stats.counts)) {
    console.log(`  ${table.padEnd(16)} ${String(n).padStart(8)}`);
  }
  console.log('perf:data: seats per reserved booking');
  for (const { seats, bookings } of stats.seatsPerBooking.distribution) {
    console.log(`  ${String(seats)} seat(s): ${String(bookings)}`);
  }
  console.log(`  average: ${stats.seatsPerBooking.average.toFixed(3)}`);
  const pct = (/** @type {number} */ x) => `${(x * 100).toFixed(1)} %`;
  console.log(
    `perf:data: occupancy ${pct(stats.occupancy.overall)} overall, at most ${pct(stats.occupancy.maxPerShowtime)} per showtime`,
  );
  const s = stats.split;
  console.log(
    `perf:data: showtimes ${String(s.pastShowtimes)} past / ${String(s.futureShowtimes)} future (${String(s.unbookedFutureShowtimes)} future without bookings); bookings ${String(s.pastBookings)} past / ${String(s.futureBookings)} future, ${String(s.cancelled)} cancelled`,
  );
  console.log(
    `perf:data: 10 % of users made ${pct(stats.heavyUsersBookingShare)} of the bookings`,
  );
  console.log(`perf:data: checksum without dates ${stats.checksum}`);
}

if (import.meta.main) {
  try {
    await perfData({ yes: process.argv.includes('--yes') });
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
