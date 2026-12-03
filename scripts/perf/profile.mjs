// `npm run perf:profile` (= `make profile`; spec 05 FR-4, AC-3;
// ADR-0008): the 50-user step of the typical scenario against the same
// image and limits as `make load`, with the app started with --cpu-prof
// and the preload (perf/compose.profile.yaml). Writes profile.md and
// profile.json into --out (default: the run folder under perf/out/); the
// .cpuprofile and the raw records stay in that run folder (ignored).
//
//   npm run perf:profile -- [--out=docs/perf/baseline] [--quick]
//
// --quick (5 s warm-up, 15 s measured) only checks the tooling.
import { readdirSync, writeFileSync } from 'node:fs';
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

if (import.meta.main) {
  const args = parseArgs(process.argv.slice(2));
  const quick = args.quick === true;
  const warmup = quick ? 5 : 30;
  const measure = quick ? 15 : 120;
  const command = commandLine('perf:profile');
  /** @type {string[]} */
  let files = [];
  try {
    const app = await startInstrumented('profile', 'perf/compose.profile.yaml');
    files = app.files;
    step(
      `perf:profile: typical, ${String(VUS)} VUs (${String(warmup)} s warm-up, ${String(measure)} s)`,
    );
    const done = k6('typical.js', {
      BASE_URL: APP_URL_IN_NETWORK,
      SUMMARY: `/out/${app.name}/k6-summary.json`,
      VUS: String(VUS),
      WARMUP: `${String(warmup)}s`,
      DURATION: `${String(measure)}s`,
    });
    // k6 needs a few seconds to start its container; the mark lands at
    // about the end of the warm-up.
    await sleep((warmup + 2) * 1000);
    await mark(files);
    const k6Exit = await done;
    if (k6Exit !== 0) throw new Error(`k6 exited with ${String(k6Exit)}`);

    step('perf:profile: stop the app (writes the CPU profile and the records)');
    await stopApp(files);
    const summary = summarizeProfile(outputFiles(app.dir));
    const out = typeof args.out === 'string' ? args.out : app.dir;
    writableDir(out);
    let markdown = profileMarkdown(summary, { command, version: app.version });
    if (quick) {
      markdown = markdown.replace(
        '\n\n',
        '\n\n> **Check run with shortened durations (`--quick`): not a baseline.**\n\n',
      );
    }
    writeFileSync(join(out, 'profile.md'), markdown);
    writeFileSync(
      join(out, 'profile.json'),
      `${JSON.stringify(summary, null, 2)}\n`,
    );
    console.log(`\nperf:profile: raw output in ${app.dir}, summary in ${out}`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
    await stopApp(files).catch(() => undefined);
  }
}
