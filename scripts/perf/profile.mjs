// `npm run perf:profile` (= `make profile`; spec 05 FR-4, AC-3;
// ADR-0008): the 50-user step of the typical scenario against the same
// image and limits as `make load`, with the app started with --cpu-prof
// and the preload (perf/compose.profile.yaml). Writes profile.md and
// profile.json into --out (default: the run folder under perf/out/); the
// .cpuprofile and the raw records stay in that run folder (ignored).
//
//   npm run perf:profile -- [--out=docs/perf/baseline] [--quick]
//   npm run perf:profile -- --scenario=premiere [--out=docs/perf/baseline]
//
// --quick (5 s warm-up, 15 s measured) only checks the tooling.
// --scenario=premiere: one premiere run (no warm-up: the mark is sent
// once the app is ready), with pg_stat_activity of the app's sessions
// sampled from the host for the row-lock waits (scripts/perf/pg-waits.mjs);
// writes profile-premiere.md and profile-premiere.json.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  APP_URL_IN_NETWORK,
  compose,
  fetchVersion,
  OUT_DIR,
  commandLine,
  parseArgs,
  perfDatabaseUrl,
  run,
  sleep,
  step,
  writableDir,
} from './common.mjs';
import { perfData } from './data.mjs';
import { writeFormatted } from './format.mjs';
import { startWaitSampler } from './pg-waits.mjs';
import { premiereStats } from './report-lib.mjs';
import { gitTag, k6, restartApp, stopApp } from './load.mjs';
import { profileMarkdown, summarizeProfile } from './profile-summary.mjs';

const VUS = 50;

/**
 * Starts the app from `file` (a perf/compose.*.yaml override) with its
 * output in a new run folder.
 *
 * @param {string} kind
 * @param {string} file
 */
export async function startInstrumented(kind, file) {
  const url = perfDatabaseUrl();
  const tag = gitTag();
  step(`perf:${kind}: build the image cinema:${tag}`);
  await run('docker', [
    'build',
    '--build-arg',
    `GIT_SHA=${tag}`,
    '-t',
    `cinema:${tag}`,
    '.',
  ]);
  step(`perf:${kind}: perf:data`);
  await perfData({ yes: true });
  const name = `${kind}-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  const dir = writableDir(join(OUT_DIR, name));
  process.env.PERF_PROFILE_DIR = `./${dir}`;
  step(`perf:${kind}: start the app with the preload`);
  await restartApp(url, {
    tag,
    poolMax: process.env.DB_POOL_MAX || '10',
    files: [file],
  });
  const version = await fetchVersion();
  // Background migrations find nothing to do; let them finish first.
  await sleep(3_000);
  return { url, tag, name, dir, version, files: [file] };
}

/** Sends the mark: the preload counts from here. */
export async function mark(/** @type {string[]} */ files) {
  await compose(['kill', '--signal', 'SIGUSR2', 'app-perf'], {
    files,
    quiet: true,
  });
}

/** The single records file and .cpuprofile of a run folder. */
export function outputFiles(/** @type {string} */ dir) {
  const files = readdirSync(dir);
  const records = files.filter((f) => f.startsWith('records-'));
  const profiles = files.filter((f) => f.endsWith('.cpuprofile'));
  if (records.length !== 1) {
    throw new Error(
      `${dir}: expected one records file, found ${String(records.length)}`,
    );
  }
  return {
    recordFile: join(dir, /** @type {string} */ (records[0])),
    ...(profiles[0] ? { profileFile: join(dir, profiles[0]) } : {}),
  };
}

/**
 * Runs k6 against the instrumented app and sends the mark: after the
 * warm-up for the typical step, before k6 starts for the premiere.
 *
 * @param {'typical' | 'premiere'} scenario
 * @param {Awaited<ReturnType<typeof startInstrumented>>} app
 * @param {{ warmup: number, measure: number }} durations
 */
async function runScenario(scenario, app, { warmup, measure }) {
  const summaryFile = `/out/${app.name}/k6-summary.json`;
  if (scenario === 'premiere') {
    step(
      'perf:profile: premiere, 100 VUs, one run, with pg_stat_activity sampled',
    );
    await mark(app.files);
    const sampler = await startWaitSampler(app.url);
    /** @type {Awaited<ReturnType<typeof sampler.stop>> | undefined} */
    let waits;
    try {
      const k6Exit = await k6('premiere.js', {
        BASE_URL: APP_URL_IN_NETWORK,
        SUMMARY: summaryFile,
      });
      if (k6Exit !== 0) throw new Error(`k6 exited with ${String(k6Exit)}`);
    } finally {
      waits = await sampler.stop();
    }
    return { waits };
  }
  step(
    `perf:profile: typical, ${String(VUS)} VUs (${String(warmup)} s warm-up, ${String(measure)} s)`,
  );
  const done = k6('typical.js', {
    BASE_URL: APP_URL_IN_NETWORK,
    SUMMARY: summaryFile,
    VUS: String(VUS),
    WARMUP: `${String(warmup)}s`,
    DURATION: `${String(measure)}s`,
  });
  // k6 needs a few seconds to start its container; the mark lands at
  // about the end of the warm-up.
  await sleep((warmup + 2) * 1000);
  await mark(app.files);
  const k6Exit = await done;
  if (k6Exit !== 0) throw new Error(`k6 exited with ${String(k6Exit)}`);
  return {};
}

if (import.meta.main) {
  const args = parseArgs(process.argv.slice(2));
  const scenario = args.scenario ?? 'typical';
  if (scenario !== 'typical' && scenario !== 'premiere') {
    console.error('perf:profile: --scenario must be typical or premiere');
    process.exit(1);
  }
  const premiere = scenario === 'premiere';
  const quick = args.quick === true;
  if (quick && premiere) {
    console.error(
      'perf:profile: --quick shortens the typical step only; a premiere run is already short',
    );
    process.exit(1);
  }
  const warmup = quick ? 5 : 30;
  const measure = quick ? 15 : 120;
  const command = commandLine('perf:profile');
  const base = premiere ? 'profile-premiere' : 'profile';
  /** @type {string[]} */
  let files = [];
  try {
    const app = await startInstrumented(base, 'perf/compose.profile.yaml');
    files = app.files;
    const { waits } = await runScenario(scenario, app, { warmup, measure });

    step('perf:profile: stop the app (writes the CPU profile and the records)');
    await stopApp(files);
    const summary = summarizeProfile(outputFiles(app.dir));
    const k6Summary = premiere
      ? premiereStats(
          JSON.parse(readFileSync(join(app.dir, 'k6-summary.json'), 'utf8')),
          5,
        )
      : undefined;
    const out = typeof args.out === 'string' ? args.out : app.dir;
    writableDir(out);
    let markdown = profileMarkdown(summary, {
      command,
      version: app.version,
      scenario,
      ...(waits ? { waits } : {}),
      ...(k6Summary ? { premiere: k6Summary } : {}),
    });
    if (quick) {
      markdown = markdown.replace(
        '\n\n',
        '\n\n> **Check run with shortened durations (`--quick`): not a baseline.**\n\n',
      );
    }
    await writeFormatted(join(out, `${base}.md`), markdown);
    await writeFormatted(
      join(out, `${base}.json`),
      `${JSON.stringify(
        premiere ? { ...summary, waits, premiere: k6Summary } : summary,
        null,
        2,
      )}\n`,
    );
    console.log(`\nperf:profile: raw output in ${app.dir}, summary in ${out}`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
    await stopApp(files).catch(() => undefined);
  }
}
