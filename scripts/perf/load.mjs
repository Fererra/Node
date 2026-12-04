// `npm run perf:load` (= `make load`; spec 05 FR-3, NFR-1, NFR-2;
// ADR-0008): builds the image tagged with the short SHA (`-dirty` if the
// tree has changes, also as GIT_SHA), runs perf:data, then three repeats
// of the typical scenario at 10, 50 and 100 virtual users and three
// premiere runs. Before each repeat and each premiere run the app is
// stopped, the perf database is recreated from the template and the app
// is started again and awaited on /ready. Writes the report into --out
// (default: the run folder under perf/out/).
//
//   npm run perf:load -- [--out=docs/perf/baseline] [--quick]
//   npm run perf:load -- --target=staging [--out=...]   (FR-6)
//
// --quick shortens warm-up and measurement (5 s + 15 s) only to check the
// tooling: its numbers are not a baseline and don't go into docs/perf/.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { parseEnvText } from '../test-env.mjs';
import {
  APP_URL_IN_NETWORK,
  commandLine,
  compose,
  fetchVersion,
  OUT_DIR,
  parseArgs,
  perfDatabaseUrl,
  recreateFromTemplate,
  run,
  sleep,
  step,
  waitForReady,
  writableDir,
} from './common.mjs';
import { DATA_FILE, perfData } from './data.mjs';
import { describeTarget } from './report-lib.mjs';
import { buildReport } from './report.mjs';

export const STEPS = [10, 50, 100];
export const REPEATS = 3;
export const PREMIERE_RUNS = 3;
const FULL = { warmup: 30, measure: 120 };
const QUICK = { warmup: 5, measure: 15 };
const CPU_BEFORE_MS = 5_000;
const CPU_SAMPLE_MS = 5_000;

/**
 * The image tag and GIT_SHA: the short SHA, with `-dirty` when
 * `git status --porcelain` lists anything.
 *
 * @param {string} shortSha
 * @param {string} porcelain
 */
export function imageTag(shortSha, porcelain) {
  return porcelain.trim() === '' ? shortSha : `${shortSha}-dirty`;
}

export function gitTag() {
  const git = (/** @type {string[]} */ args) =>
    execFileSync('git', args, { encoding: 'utf8' }).trim();
  return imageTag(
    git(['rev-parse', '--short=7', 'HEAD']),
    git(['status', '--porcelain']),
  );
}

/** Idle and total time of all host CPUs, in ms. */
function cpuTimes() {
  let idle = 0;
  let total = 0;
  for (const { times } of os.cpus()) {
    idle += times.idle;
    total += times.user + times.nice + times.sys + times.idle + times.irq;
  }
  return { idle, total };
}

/** @param {{ idle: number, total: number }} a @param {{ idle: number, total: number }} b */
const busy = (a, b) =>
  b.total === a.total ? 0 : 1 - (b.idle - a.idle) / (b.total - a.total);

/** Host CPU load over `ms` (NFR-2: before each run). */
async function cpuOver(/** @type {number} */ ms) {
  const a = cpuTimes();
  await sleep(ms);
  return busy(a, cpuTimes());
}

/** Samples host CPU load until stopped: average and 5 s peak. */
function cpuDuring() {
  const start = cpuTimes();
  let last = start;
  let max = 0;
  const timer = setInterval(() => {
    const now = cpuTimes();
    max = Math.max(max, busy(last, now));
    last = now;
  }, CPU_SAMPLE_MS);
  return () => {
    clearInterval(timer);
    const end = cpuTimes();
    return { avg: busy(start, end), max: Math.max(max, busy(last, end)) };
  };
}

/**
 * One k6 run in the Compose profile; resolves with its exit code.
 *
 * @param {string} script
 * @param {Record<string, string>} env
 */
export function k6(script, env) {
  const args = ['compose', '--profile', 'perf', 'run', '--rm', '--no-deps'];
  for (const [name, value] of Object.entries(env))
    args.push('-e', `${name}=${value}`);
  args.push('k6', 'run', '--quiet', script);
  return new Promise((resolve, reject) => {
    const child = spawn('docker', args, { stdio: 'inherit' });
    child.on('error', reject);
    child.on('exit', (code) => resolve(code ?? 1));
  });
}

/**
 * Stops the app (SIGTERM; up to 60 s, so a CPU profile can be written)
 * and removes its container.
 *
 * @param {string[]} [files] Compose override files the app was started with
 */
export async function stopApp(files = []) {
  await compose(['stop', '--timeout', '60', 'app-perf'], {
    files,
    quiet: true,
  });
  await compose(['rm', '--force', 'app-perf'], { files, quiet: true });
}

/**
 * Stops the app, recreates the perf database from the template, starts
 * the app and waits for /ready (FR-3).
 *
 * @param {string} url
 * @param {{ tag: string, poolMax: string, files?: string[] }} app
 */
export async function restartApp(url, app) {
  await stopApp(app.files);
  await recreateFromTemplate(url);
  await compose(['up', '--detach', 'app-perf'], app);
  await waitForReady();
}

/** @param {string} url */
async function postgresInfo(url) {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const version = (await client.query('SHOW server_version')).rows[0]
      ?.server_version;
    const settings = (
      await client.query(
        `SELECT name, setting, unit FROM pg_settings
          WHERE name = ANY($1) ORDER BY name`,
        [
          [
            'max_connections',
            'shared_buffers',
            'effective_cache_size',
            'work_mem',
            'maintenance_work_mem',
            'random_page_cost',
            'effective_io_concurrency',
            'synchronous_commit',
            'fsync',
            'wal_level',
            'max_wal_size',
            'checkpoint_timeout',
            'jit',
            'default_transaction_isolation',
          ],
        ],
      )
    ).rows;
    return { version: String(version), settings };
  } finally {
    await client.end();
  }
}

/** @param {string} service */
async function containerLimits(service) {
  const id = (
    await compose(['ps', '--quiet', service], { capture: true })
  ).trim();
  if (!id) return 'not running';
  const info = JSON.parse(
    await run('docker', ['inspect', id], { capture: true }),
  )[0];
  const cpus = info.HostConfig.NanoCpus
    ? `${String(info.HostConfig.NanoCpus / 1e9)} CPU`
    : 'no CPU limit';
  const memory = info.HostConfig.Memory
    ? `${String(info.HostConfig.Memory / 1024 / 1024)} MB`
    : 'no memory limit';
  return `${cpus}, ${memory}`;
}

/** What the report records about the machine and the stack (FR-3). */
async function environment(
  /** @type {string} */ url,
  /** @type {string} */ poolMax,
) {
  const cpus = os.cpus();
  const node = (
    await compose(['exec', '-T', 'app-perf', 'node', '--version'], {
      capture: true,
    })
  ).trim();
  const k6Version = (
    await compose(['run', '--rm', '--no-deps', 'k6', 'version'], {
      capture: true,
    })
  ).trim();
  const postgres = await postgresInfo(url);
  return {
    machine: {
      cpu: cpus[0]?.model.trim() ?? 'unknown',
      cores: cpus.length,
      memoryGb: Math.round(os.totalmem() / 1024 ** 3),
      os: `${os.type()} ${os.release()} (${os.arch()})`,
    },
    node,
    postgres: postgres.version,
    k6: k6Version,
    limits: {
      app: await containerLimits('app-perf'),
      postgres: await containerLimits('postgres-perf'),
      k6: 'none',
    },
    postgresSettings: postgres.settings,
    poolMax: Number(poolMax),
  };
}

/** @param {string} path */
function readEnvFile(path) {
  return parseEnvText(
    existsSync(path) ? readFileSync(path, 'utf8') : undefined,
  );
}

function stamp() {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

/**
 * The typical and premiere runs against the local perf stack.
 *
 * @param {{ out?: string, quick: boolean, command: string }} options
 */
async function loadLocal({ out, quick, command }) {
  const durations = quick ? QUICK : FULL;
  const url = perfDatabaseUrl();
  const poolMax = process.env.DB_POOL_MAX || '10';
  const startedAt = new Date().toISOString();

  const tag = gitTag();
  step(`perf:load: build the image cinema:${tag} (GIT_SHA=${tag})`);
  await run('docker', [
    'build',
    '--build-arg',
    `GIT_SHA=${tag}`,
    '-t',
    `cinema:${tag}`,
    '.',
  ]);

  step('perf:load: perf:data');
  const stats = await perfData({ yes: true });
  const data = JSON.parse(readFileSync(DATA_FILE, 'utf8'));

  const name = `load-${stamp()}`;
  const runDir = writableDir(join(OUT_DIR, name));
  const app = { tag, poolMax };
  /** @type {any[]} */
  const runs = [];
  let env;
  let version = 'unknown';

  /**
   * @param {{ label: string, kind: string, vus: number, file: string, script: string, env: Record<string, string> }} r
   */
  const measure = async (r) => {
    step(`perf:load: ${r.label}`);
    const cpuBefore = await cpuOver(CPU_BEFORE_MS);
    const stopCpu = cpuDuring();
    const runStarted = new Date().toISOString();
    const k6Exit = await k6(r.script, {
      BASE_URL: APP_URL_IN_NETWORK,
      SUMMARY: `/out/${name}/${r.file}`,
      ...r.env,
    });
    runs.push({
      label: r.label,
      kind: r.kind,
      vus: r.vus,
      file: r.file,
      startedAt: runStarted,
      finishedAt: new Date().toISOString(),
      cpuBefore,
      cpuDuring: stopCpu(),
      k6Exit,
    });
  };

  try {
    for (let repeat = 1; repeat <= REPEATS; repeat += 1) {
      step(
        `perf:load: repeat ${String(repeat)}: restart the app on a fresh copy of the template`,
      );
      await restartApp(url, app);
      if (!env) {
        version = await fetchVersion();
        env = await environment(url, poolMax);
      }
      for (const vus of STEPS) {
        await measure({
          label: `typical, repeat ${String(repeat)}, ${String(vus)} VUs`,
          kind: 'typical',
          vus,
          file: `typical-r${String(repeat)}-${String(vus)}.json`,
          script: 'typical.js',
          env: {
            VUS: String(vus),
            WARMUP: `${String(durations.warmup)}s`,
            DURATION: `${String(durations.measure)}s`,
          },
        });
      }
    }
    for (let i = 1; i <= PREMIERE_RUNS; i += 1) {
      step(
        `perf:load: premiere ${String(i)}: restart the app on a fresh copy of the template`,
      );
      await restartApp(url, app);
      await measure({
        label: `premiere, run ${String(i)}`,
        kind: 'premiere',
        vus: 100,
        file: `premiere-r${String(i)}.json`,
        script: 'premiere.js',
        env: {},
      });
    }
  } finally {
    await stopApp();
  }

  writeFileSync(
    join(runDir, 'meta.json'),
    JSON.stringify(
      {
        kind: 'load',
        command,
        quick,
        startedAt,
        finishedAt: new Date().toISOString(),
        version,
        warmupSeconds: durations.warmup,
        measureSeconds: durations.measure,
        premieres: data.premieres.length,
        environment: {
          ...env,
          data: { counts: stats.counts, checksum: stats.checksum },
        },
        runs,
      },
      null,
      2,
    ),
  );
  return { runDir, outDir: out ?? runDir };
}

/**
 * The staging control run (FR-6, NFR-5): read-only, 10 virtual users for
 * 1 minute against STAGING_URL (from the environment or .env).
 *
 * @param {{ out?: string, quick: boolean, command: string }} options
 */
async function loadStaging({ out, quick, command }) {
  const base = process.env.STAGING_URL || readEnvFile('.env').STAGING_URL;
  if (!base) {
    throw new Error(
      'perf:load --target=staging needs STAGING_URL (the public staging URL)',
    );
  }
  const stagingUrl = base.replace(/\/+$/, '');
  const measureSeconds = quick ? QUICK.measure : 60;
  const name = `staging-${stamp()}`;
  const runDir = writableDir(join(OUT_DIR, name));
  const startedAt = new Date().toISOString();
  step(`perf:load: staging control run against ${stagingUrl}`);
  const cpuBefore = await cpuOver(CPU_BEFORE_MS);
  const stopCpu = cpuDuring();
  const k6Exit = await k6('staging.js', {
    BASE_URL: stagingUrl,
    SUMMARY: `/out/${name}/staging.json`,
    DURATION: `${String(measureSeconds)}s`,
  });
  const cpu = stopCpu();
  const version = await fetchVersion(stagingUrl);
  const k6Version = (
    await compose(['run', '--rm', '--no-deps', 'k6', 'version'], {
      capture: true,
    })
  ).trim();
  const cpus = os.cpus();
  writeFileSync(
    join(runDir, 'meta.json'),
    JSON.stringify(
      {
        kind: 'staging',
        command,
        quick,
        startedAt,
        finishedAt: new Date().toISOString(),
        version,
        warmupSeconds: 0,
        measureSeconds,
        environment: {
          machine: {
            cpu: cpus[0]?.model.trim() ?? 'unknown',
            cores: cpus.length,
            memoryGb: Math.round(os.totalmem() / 1024 ** 3),
            os: `${os.type()} ${os.release()} (${os.arch()})`,
          },
          node: 'staging image',
          postgres: 'Render Postgres',
          k6: k6Version,
        },
        runs: [
          {
            label: 'staging, 10 VUs',
            kind: 'staging',
            vus: 10,
            file: 'staging.json',
            startedAt,
            finishedAt: new Date().toISOString(),
            cpuBefore,
            cpuDuring: cpu,
            k6Exit,
          },
        ],
      },
      null,
      2,
    ),
  );
  return { runDir, outDir: out ?? runDir };
}

if (import.meta.main) {
  const args = parseArgs(process.argv.slice(2));
  const options = {
    ...(typeof args.out === 'string' ? { out: args.out } : {}),
    quick: args.quick === true,
    command: commandLine('perf:load'),
  };
  try {
    if (args.target !== undefined && args.target !== 'staging') {
      throw new Error(
        `perf:load: unknown --target=${String(args.target)} (only staging)`,
      );
    }
    const { runDir, outDir } =
      args.target === 'staging'
        ? await loadStaging(options)
        : await loadLocal(options);
    const { broken, threshold } = buildReport(runDir, outDir);
    console.log(`\nperf:load: raw k6 output in ${runDir}, report in ${outDir}`);
    if (broken.length > 0) {
      console.error(
        `perf:load: failed:\n${broken.map((b) => `  ${b}`).join('\n')}`,
      );
      process.exitCode = 1;
    }
    if (threshold?.met === false) {
      console.error(
        `perf:load: the threshold on ${describeTarget(threshold).replaceAll('`', '')} is not met (${threshold.p95.toFixed(1)} >= ${threshold.limit.toFixed(1)} ms)`,
      );
      process.exitCode = 1;
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
