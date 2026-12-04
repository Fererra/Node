// The load report (spec 05 FR-3, FR-6, FR-10): turns a run folder of
// `perf:load` (meta.json and the k6 summaries) into report.md and
// report.json in the folder given with --out (e.g. docs/perf/baseline/).
//
//   node scripts/perf/report.mjs --run=perf/out/load-<time> --out=<folder>
//
// The FR-10 threshold is checked only when perf/threshold.json exists
// (after the fix), for the typical 50-user step or the premiere runs:
//   { "scenario": "typical", "endpoint": "GET /movies", "step": 50,
//     "baseline": "docs/perf/baseline/report.json" }
//   { "scenario": "premiere", "endpoint": "POST /bookings",
//     "status": "all", "baseline": "docs/perf/baseline/report.json" }
// ("scenario" defaults to "typical"; "status" is "all", "201" or "409").
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from './common.mjs';
import { writeFormatted } from './format.mjs';
import {
  aggregate,
  byP95,
  checkThreshold,
  describeTarget,
  endpointStats,
  ENDPOINTS,
  premiereAggregate,
  premiereStats,
  requestMix,
  sameTop3,
  TARGET_STEP,
  targets,
  thresholdFromBaseline,
  unexpectedShare,
} from './report-lib.mjs';

export const THRESHOLD_FILE = 'perf/threshold.json';

/** @param {string} path */
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));

/** @param {number} n */
const ms = (n) => (Number.isFinite(n) ? n.toFixed(1) : '—');
/** @param {number} n */
const pct = (n) => (Number.isFinite(n) ? `${(n * 100).toFixed(2)} %` : '—');
/** @param {boolean | undefined} ok */
const met = (ok) => (ok === undefined ? '—' : ok ? 'met' : 'not met');

/**
 * `median (min–max)` of an aggregate.
 *
 * @param {import('./report-lib.mjs').Aggregate | undefined} a
 * @param {(n: number) => string} format
 */
function cell(a, format = ms) {
  if (!a) return '—';
  return `${format(a.median)} (${format(a.spread.min)}–${format(a.spread.max)})`;
}

/** @param {string[]} header @param {string[][]} rows */
function table(header, rows) {
  return [
    `| ${header.join(' | ')} |`,
    `| ${header.map(() => '---').join(' | ')} |`,
    ...rows.map((r) => `| ${r.join(' | ')} |`),
  ].join('\n');
}

/** @param {any} meta */
function hostCpuSection(meta) {
  return [
    '### Host CPU load',
    '',
    'Busy share of all host CPUs: 5 s before each run, and the average and peak (5 s samples) during it.',
    '',
    table(
      ['Run', 'Before', 'During (avg)', 'During (peak)'],
      meta.runs.map((/** @type {any} */ r) => [
        r.label,
        pct(r.cpuBefore),
        pct(r.cpuDuring?.avg),
        pct(r.cpuDuring?.max),
      ]),
    ),
  ].join('\n');
}

/**
 * The staging control run measures the deployed service, so only the
 * load generator's side is described: no Compose, container limits or
 * local PostgreSQL (FR-6).
 *
 * @param {any} meta
 */
function stagingEnvironmentSection(meta) {
  const e = meta.environment;
  return [
    '## Environment',
    '',
    `- Measured instance: staging, \`/version\` = \`${meta.version}\``,
    `- k6 ran on: ${e.machine.cpu} (${String(e.machine.cores)} logical CPUs), ${String(e.machine.memoryGb)} GB RAM, ${e.machine.os}`,
    `- k6: ${e.k6}`,
    '',
    hostCpuSection(meta),
  ].join('\n');
}

/** @param {any} meta */
function environmentSection(meta) {
  if (meta.kind === 'staging') return stagingEnvironmentSection(meta);
  const e = meta.environment;
  const lines = [
    '## Environment',
    '',
    `- Measured instance: \`/version\` = \`${meta.version}\``,
    `- Machine: ${e.machine.cpu} (${String(e.machine.cores)} logical CPUs), ${String(e.machine.memoryGb)} GB RAM, ${e.machine.os}`,
    `- k6 and the app ran on the same machine (Docker Compose profile \`perf\`, one network).`,
    `- Versions: Node ${e.node} (image), PostgreSQL ${e.postgres}, ${e.k6}`,
  ];
  if (e.limits) {
    lines.push(
      `- Container limits: app ${e.limits.app}; PostgreSQL ${e.limits.postgres}; k6 ${e.limits.k6}`,
    );
  }
  if (e.poolMax)
    lines.push(`- Pool size (\`DB_POOL_MAX\`): ${String(e.poolMax)}`);
  if (e.data) {
    lines.push(
      `- Data: ${Object.entries(e.data.counts)
        .map(([t, n]) => `${t} ${String(n)}`)
        .join(', ')}; checksum without dates \`${e.data.checksum}\``,
    );
  }
  if (e.postgresSettings?.length) {
    lines.push(
      '',
      '### PostgreSQL settings',
      '',
      table(
        ['Setting', 'Value'],
        e.postgresSettings.map(
          (
            /** @type {{ name: string, setting: string, unit: string | null }} */ s,
          ) => [`\`${s.name}\``, `${s.setting}${s.unit ? ` ${s.unit}` : ''}`],
        ),
      ),
    );
  }
  lines.push('', hostCpuSection(meta));
  return lines.join('\n');
}

/**
 * Builds the report of a run folder, formatted by Prettier; returns what
 * decides the exit code.
 *
 * @param {string} runDir
 * @param {string} outDir
 * @param {{ thresholdFile?: string }} [options]
 */
export async function buildReport(
  runDir,
  outDir,
  { thresholdFile = THRESHOLD_FILE } = {},
) {
  const meta = readJson(join(runDir, 'meta.json'));
  /** @type {string[]} */
  const broken = [];
  for (const r of meta.runs) {
    if (r.k6Exit !== 0)
      broken.push(`${r.label}: k6 exited with ${String(r.k6Exit)}`);
  }

  const sections = [
    `# ${meta.kind === 'staging' ? 'Staging control run' : 'Load report'}`,
    '',
    `Generated by \`${meta.command}\` from ${meta.startedAt} to ${meta.finishedAt}.`,
  ];
  if (meta.quick) {
    sections.push(
      '',
      '> **Check run with shortened durations (`--quick`): not a baseline, not comparable.**',
    );
  }
  sections.push(
    '',
    meta.kind === 'staging'
      ? `Read-only (GET requests only), against the public staging URL; latencies in ms. The waking request was sent before the run and is not counted; measured: ${String(meta.measureSeconds)} s.`
      : `Each cell is the median of the repeats with the spread (min–max) in brackets; latencies in ms. Warm-up: ${String(meta.warmupSeconds)} s, not counted; measured: ${String(meta.measureSeconds)} s per run.`,
  );

  /** @type {Record<string, any>} */
  const json = { version: meta.version, quick: Boolean(meta.quick), steps: {} };

  const typical = meta.runs.filter(
    (/** @type {any} */ r) => r.kind !== 'premiere',
  );
  const steps = [...new Set(typical.map((/** @type {any} */ r) => r.vus))].sort(
    (a, b) => a - b,
  );
  /** @type {Record<string, Record<string, import('./report-lib.mjs').EndpointStats>[]>} */
  const repeatsByStep = {};
  for (const vus of steps) {
    const runs = typical.filter((/** @type {any} */ r) => r.vus === vus);
    const repeats = runs.map((/** @type {any} */ r) => {
      const summary = readJson(join(runDir, r.file));
      const share = unexpectedShare(summary, 'measure');
      if (share.broken)
        broken.push(`${r.label}: ${pct(share.share)} unexpected statuses`);
      return endpointStats(summary, {
        scenario: 'measure',
        seconds: meta.measureSeconds,
      });
    });
    repeatsByStep[String(vus)] = repeats;
    const agg = aggregate(repeats);
    json.steps[String(vus)] = agg;

    sections.push(
      '',
      `## ${String(vus)} virtual users (${String(repeats.length)} repeat${repeats.length === 1 ? '' : 's'})`,
      '',
      table(
        ['Endpoint', 'p50', 'p95', 'p99', 'max', 'req/s', 'unexpected'],
        ENDPOINTS.filter((e) => agg[e]).map((e) => {
          const s = /** @type {NonNullable<(typeof agg)[string]>} */ (agg[e]);
          return [
            `\`${e}\``,
            cell(s.p50),
            cell(s.p95),
            cell(s.p99),
            cell(s.max),
            cell(s.rps, (n) => n.toFixed(2)),
            cell(s.unexpected, pct),
          ];
        }),
      ),
      '',
      `Actual mix (share of requests, per repeat): ${repeats
        .map((r) =>
          Object.entries(requestMix(r))
            .map(([e, p]) => `${e} ${p.toFixed(1)} %`)
            .join(', '),
        )
        .join('; ')}`,
    );
  }

  const step50 = json.steps[String(TARGET_STEP)];
  if (step50 && meta.kind !== 'staging') {
    const rows = targets(step50);
    json.targets = rows;
    sections.push(
      '',
      `## Targets at ${String(TARGET_STEP)} virtual users`,
      '',
      'Reference values: the baseline may miss them.',
      '',
      table(
        [
          'Endpoint',
          'Target p95',
          'Median p95',
          'p95',
          'No unexpected statuses',
        ],
        rows.map((t) => [
          `\`${t.endpoint}\``,
          t.target === undefined ? '—' : `< ${String(t.target)}`,
          ms(t.p95),
          met(t.p95Met),
          met(t.noUnexpected),
        ]),
      ),
    );
    const repeats = repeatsByStep[String(TARGET_STEP)] ?? [];
    const top = sameTop3(repeats, step50);
    json.top3 = top;
    sections.push(
      '',
      `### Top 3 by p95 at ${String(TARGET_STEP)} virtual users, per repeat (NFR-1)`,
      '',
      ...repeats.map(
        (r, i) =>
          `${String(i + 1)}. ${byP95(r)
            .slice(0, 3)
            .map((e) => `\`${e.endpoint}\` ${ms(e.p95)}`)
            .join(', ')}`,
      ),
      '',
      `Same top 3 in every repeat (ties within the spread allowed): ${top.same ? 'yes' : 'no'}`,
    );
  }

  const premiereRuns = meta.runs.filter(
    (/** @type {any} */ r) => r.kind === 'premiere',
  );
  if (premiereRuns.length > 0) {
    const stats = premiereRuns.map((/** @type {any} */ r) => {
      const s = premiereStats(
        readJson(join(runDir, r.file)),
        meta.premieres ?? 5,
      );
      if (s.unexpected.broken) {
        broken.push(
          `${r.label}: ${pct(s.unexpected.share)} unexpected statuses`,
        );
      }
      return s;
    });
    json.premiere = stats;
    const agg = premiereAggregate(stats);
    json.premiereAggregate = agg;
    /** @type {[keyof typeof agg, string][]} */
    const series = [
      ['created', '`201`'],
      ['taken', '`409 SEAT_TAKEN`'],
      ['all', 'all `POST /bookings`'],
    ];
    const sec = (/** @type {number | null} */ n) =>
      n === null ? 'not sold out' : `${(n / 1000).toFixed(1)} s`;
    sections.push(
      '',
      '## Premiere',
      '',
      table(
        [
          'Run',
          '201',
          '409',
          '201 p50 / p95 / p99 / max',
          '409 p50 / p95 / p99 / max',
          'Sold out after (premieres 1–5)',
        ],
        stats.map((s, i) => [
          String(i + 1),
          String(s.created.count),
          String(s.taken.count),
          [s.created.p50, s.created.p95, s.created.p99, s.created.max]
            .map(ms)
            .join(' / '),
          [s.taken.p50, s.taken.p95, s.taken.p99, s.taken.max]
            .map(ms)
            .join(' / '),
          s.soldOutMs.map(sec).join(', '),
        ]),
      ),
      '',
      'Sold out: the first time a virtual user saw fewer than 2 free seats, from the start of the run.',
      '',
      `### \`POST /bookings\` over the ${String(stats.length)} premiere run${stats.length === 1 ? '' : 's'}`,
      '',
      'Median of the runs with the spread (min–max); the tolerance of a premiere metric comes from these runs.',
      '',
      table(
        ['Responses', 'count', 'p50', 'p95', 'p99', 'max'],
        series.flatMap(([key, label]) => {
          const a = agg[key];
          if (!a) return [];
          return [
            [
              label,
              cell(a.count, (n) => n.toFixed(0)),
              cell(a.p50),
              cell(a.p95),
              cell(a.p99),
              cell(a.max),
            ],
          ];
        }),
      ),
    );
  }

  /** @type {ReturnType<typeof checkThreshold>} */
  let threshold;
  if (meta.kind !== 'staging' && existsSync(thresholdFile)) {
    const config = readJson(thresholdFile);
    threshold = checkThreshold(
      json,
      thresholdFromBaseline(config, readJson(config.baseline)),
    );
  }
  json.threshold = threshold ?? null;
  if (meta.kind !== 'staging') {
    sections.push(
      '',
      '## Threshold (FR-10)',
      '',
      threshold
        ? `${describeTarget(threshold)}: median p95 ${ms(threshold.p95)} must be below ${ms(threshold.baselineMedianP95)} - ${ms(threshold.tolerance)} = ${ms(threshold.limit)} ms: ${met(threshold.met)}.`
        : `None configured (\`${thresholdFile}\` doesn't exist): not checked.`,
    );
  }

  sections.push('', environmentSection(meta));
  json.broken = broken;
  sections.push(
    '',
    '## Run status',
    '',
    broken.length === 0
      ? 'All runs completed.'
      : broken.map((b) => `- ${b}`).join('\n'),
  );

  mkdirSync(outDir, { recursive: true });
  await writeFormatted(join(outDir, 'report.md'), `${sections.join('\n')}\n`);
  await writeFormatted(
    join(outDir, 'report.json'),
    `${JSON.stringify(json, null, 2)}\n`,
  );
  return { broken, threshold, outDir };
}

if (import.meta.main) {
  const args = parseArgs(process.argv.slice(2));
  if (typeof args.run !== 'string' || typeof args.out !== 'string') {
    console.error(
      'usage: node scripts/perf/report.mjs --run=<run folder> --out=<folder>',
    );
    process.exit(1);
  }
  const { broken, threshold } = await buildReport(args.run, args.out);
  console.log(`report written to ${args.out}`);
  if (broken.length > 0 || threshold?.met === false) process.exitCode = 1;
}
