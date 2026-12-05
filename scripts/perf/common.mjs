// Shared I/O of the perf scripts: environment, Docker Compose, the perf
// database and waiting for the app (spec 05, ADR-0008).
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import pg from 'pg';
import { databaseOf, parseEnvText } from '../test-env.mjs';
import {
  describeTarget,
  perfDatabaseConflict,
  perfUrls,
  TEMPLATE_DATABASE,
  urlOfDatabase,
} from './env.mjs';

/** Where raw output goes; ignored by git (NFR-6). */
export const OUT_DIR = 'perf/out';
/** The app as seen from the host (compose.yaml, app-perf). */
export const APP_URL = 'http://127.0.0.1:3300';
/** The app as seen from k6 on the Compose network. */
export const APP_URL_IN_NETWORK = 'http://app-perf:3000';

/** @param {string} path */
function readEnvFile(path) {
  return parseEnvText(
    existsSync(path) ? readFileSync(path, 'utf8') : undefined,
  );
}

/**
 * PERF_DATABASE_URL, checked against the other database URLs; exits
 * with a message if it names one of them.
 */
export function perfDatabaseUrl() {
  const urls = perfUrls(readEnvFile('.env'), readEnvFile('.env.example'));
  const conflict = perfDatabaseConflict(urls);
  if (conflict) throw new Error(`refusing to run: ${conflict}`);
  return /** @type {string} */ (urls.PERF_DATABASE_URL);
}

/** @param {string} message */
export function step(message) {
  console.log(`\n=== ${new Date().toISOString()} ${message}`);
}

/**
 * Runs a command; rejects on a non-zero exit. Output is inherited unless
 * `capture`, then it is returned.
 *
 * @param {string} command
 * @param {string[]} args
 * @param {{ env?: NodeJS.ProcessEnv, capture?: boolean, quiet?: boolean }} [options]
 * @returns {Promise<string>}
 */
export function run(
  command,
  args,
  { env = process.env, capture = false, quiet = false } = {},
) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      env,
      stdio: capture || quiet ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    });
    let out = '';
    let err = '';
    child.stdout?.on('data', (d) => (out += String(d)));
    child.stderr?.on('data', (d) => (err += String(d)));
    child.on('error', reject);
    child.on('exit', (code) => {
      if (code === 0) resolve(out);
      else {
        reject(
          new Error(
            `${[command, ...args].join(' ')} failed (exit ${String(code)})${err ? `\n${err}` : ''}`,
          ),
        );
      }
    });
  });
}

/**
 * `docker compose --profile perf …` with the image tag and pool size.
 *
 * @param {string[]} args
 * @param {{ tag?: string, poolMax?: string, files?: string[], capture?: boolean, quiet?: boolean }} [options]
 */
export function compose(
  args,
  { tag, poolMax, files = [], capture, quiet } = {},
) {
  const fileArgs = files.length
    ? ['-f', 'compose.yaml', ...files.flatMap((f) => ['-f', f])]
    : [];
  return run('docker', ['compose', ...fileArgs, '--profile', 'perf', ...args], {
    env: {
      ...process.env,
      ...(tag ? { PERF_IMAGE_TAG: tag } : {}),
      ...(poolMax ? { DB_POOL_MAX: poolMax } : {}),
    },
    ...(capture ? { capture } : {}),
    ...(quiet ? { quiet } : {}),
  });
}

/** Starts the perf PostgreSQL and waits for its health check. */
export async function startPerfPostgres() {
  await compose(['up', '--detach', '--wait', 'postgres-perf']);
}

/** @param {number} ms */
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Runs `task` with a client of the `postgres` database on the server of
 * `url`, retrying while the server starts.
 *
 * @template T
 * @param {string} url
 * @param {(client: pg.Client) => Promise<T>} task
 * @returns {Promise<T>}
 */
export async function withMaintenance(url, task) {
  const deadline = Date.now() + 30_000;
  for (;;) {
    const client = new pg.Client({
      connectionString: urlOfDatabase(url, 'postgres'),
    });
    try {
      await client.connect();
    } catch (error) {
      await client.end().catch(() => undefined);
      if (Date.now() > deadline) throw error;
      await sleep(500);
      continue;
    }
    try {
      return await task(client);
    } finally {
      await client.end();
    }
  }
}

/** @param {string} name */
export const quoteIdent = (name) => `"${name.replaceAll('"', '""')}"`;

/**
 * Drops PERF_DATABASE_URL's database and creates it again from the
 * template (FR-3). The app must be stopped or it is disconnected.
 *
 * @param {string} url
 */
export async function recreateFromTemplate(url) {
  const { name } = databaseOf(url);
  await withMaintenance(url, async (client) => {
    await client.query(
      `DROP DATABASE IF EXISTS ${quoteIdent(name)} WITH (FORCE)`,
    );
    await client.query(
      `CREATE DATABASE ${quoteIdent(name)} TEMPLATE ${quoteIdent(TEMPLATE_DATABASE)}`,
    );
  });
  console.log(`recreated ${describeTarget(url)} from ${TEMPLATE_DATABASE}`);
}

/**
 * Waits until `GET /ready` returns 200.
 *
 * @param {string} [base]
 * @param {number} [timeoutMs]
 */
export async function waitForReady(base = APP_URL, timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${base}/ready`);
      if (res.status === 200) return;
    } catch {
      // not listening yet
    }
    await sleep(500);
  }
  throw new Error(
    `${base}/ready did not return 200 within ${String(timeoutMs / 1000)} s`,
  );
}

/** @param {string} [base] */
export async function fetchVersion(base = APP_URL) {
  const res = await fetch(`${base}/version`);
  const body = /** @type {{ sha?: string }} */ (await res.json());
  return body.sha ?? 'unknown';
}

/**
 * A directory for output, writable by any user: the containers run as
 * `node` (the app) and as k6's own user.
 *
 * @param {string} dir
 */
export function writableDir(dir) {
  mkdirSync(dir, { recursive: true });
  if (process.platform !== 'win32') chmodSync(dir, 0o777);
  return dir;
}

/** `--name=value` and `--flag` arguments. */
export function parseArgs(/** @type {string[]} */ argv) {
  /** @type {Record<string, string | true>} */
  const args = {};
  for (const arg of argv) {
    const match = /^--([^=]+)(?:=(.*))?$/.exec(arg);
    if (match?.[1]) args[match[1]] = match[2] ?? true;
  }
  return args;
}

/** How this script was started, for the report: `npm run <script> -- …`. */
export function commandLine(/** @type {string} */ script) {
  const args = process.argv.slice(2);
  return `npm run ${script}${args.length ? ` -- ${args.join(' ')}` : ''}`;
}
