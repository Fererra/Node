// PERF_DATABASE_URL and its guard (spec 05 FR-1). Pure helpers, tested in
// scripts/perf/env.test.mjs.
import { DATABASE_URL_NAMES, databaseOf } from '../test-env.mjs';

/** The template every perf database is recreated from (FR-1). */
export const TEMPLATE_DATABASE = 'cinema_perf_template';

/**
 * Each of PERF_DATABASE_URL and the three test URLs from `.env`, or from
 * `.env.example` when `.env` or that variable is missing.
 *
 * @param {Record<string, string | undefined>} dotEnv
 * @param {Record<string, string | undefined>} example
 */
export function perfUrls(dotEnv, example) {
  /** @type {Record<string, string>} */
  const urls = {};
  for (const name of ['PERF_DATABASE_URL', ...DATABASE_URL_NAMES]) {
    const value = dotEnv[name] || example[name];
    if (value) urls[name] = value;
  }
  if (!urls.PERF_DATABASE_URL) {
    throw new Error(
      'PERF_DATABASE_URL is set neither in .env nor in .env.example',
    );
  }
  return urls;
}

/**
 * Why the perf scripts must not touch PERF_DATABASE_URL's database, or
 * `undefined` if they may: they drop and recreate it, so it must not be
 * the database of DATABASE_URL, TEST_DATABASE_URL or E2E_DATABASE_URL,
 * nor the template itself.
 *
 * @param {Record<string, string>} urls
 * @returns {string | undefined}
 */
export function perfDatabaseConflict(urls) {
  const perfUrl = urls.PERF_DATABASE_URL;
  if (!perfUrl) return 'PERF_DATABASE_URL is not set';
  const perf = databaseOf(perfUrl);
  if (perf.name === TEMPLATE_DATABASE) {
    return `PERF_DATABASE_URL names the template ${TEMPLATE_DATABASE} itself`;
  }
  const same = DATABASE_URL_NAMES.filter((name) => {
    const url = urls[name];
    if (!url) return false;
    const other = databaseOf(url);
    return (
      other.host === perf.host &&
      other.port === perf.port &&
      other.name === perf.name
    );
  });
  if (same.length === 0) return undefined;
  return `PERF_DATABASE_URL names the same database as ${same.join(', ')}: perf:data drops and recreates it`;
}

/** The URL of database `name` on the server of `url`. */
export function urlOfDatabase(
  /** @type {string} */ url,
  /** @type {string} */ name,
) {
  const u = new URL(url);
  u.pathname = `/${name}`;
  return u.toString();
}

/** `host:port, database name` of `url`, without user or password. */
export function describeTarget(/** @type {string} */ url) {
  const { host, port, name } = databaseOf(url);
  return `host ${host}:${port}, database ${name}`;
}
