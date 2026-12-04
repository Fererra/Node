// The numbers of the load report (spec 05 FR-3, "Targets", "Tolerance",
// FR-10; ADR-0008), from k6 summary JSON (handleSummary data). Pure
// functions, tested on a fixed fixture in scripts/perf/report-lib.test.mjs.

export const ENDPOINTS = [
  'GET /movies',
  'GET /movies/:id/showtimes',
  'GET /showtimes/:id/seats',
  'POST /bookings',
  'POST /bookings/:id/cancel',
  'GET /me/bookings',
];

/** Spec 05 "Targets": p95 at 50 virtual users, in ms; cancel has none. */
export const TARGET_STEP = 50;
export const TARGETS = /** @type {Record<string, number | undefined>} */ ({
  'GET /movies': 200,
  'GET /movies/:id/showtimes': 200,
  'GET /showtimes/:id/seats': 200,
  'GET /me/bookings': 200,
  'POST /bookings': 500,
});

/** A run is broken above this share of unexpected statuses (FR-3). */
export const MAX_UNEXPECTED = 0.01;

/** The stats of one endpoint, as read from a summary. */
export const STATS = /** @type {const} */ ([
  'p50',
  'p95',
  'p99',
  'max',
  'rps',
  'unexpected',
]);

/**
 * @typedef {{ p50: number, p95: number, p99: number, max: number, count: number, rps: number, unexpected: number }} EndpointStats
 * @typedef {{ metrics: Record<string, { values: Record<string, number> } | undefined> }} Summary
 */

/** @param {Summary} summary @param {string} name */
function values(summary, name) {
  return summary.metrics[name]?.values;
}

/**
 * Per-endpoint stats of the scenario `scenario` of one k6 run; `seconds`
 * is the measured duration (requests per second = count / seconds).
 * Endpoints without requests are left out.
 *
 * @param {Summary} summary
 * @param {{ scenario: string, seconds: number, endpoints?: string[] }} options
 * @returns {Record<string, EndpointStats>}
 */
export function endpointStats(
  summary,
  { scenario, seconds, endpoints = ENDPOINTS },
) {
  /** @type {Record<string, EndpointStats>} */
  const out = {};
  for (const endpoint of endpoints) {
    const tags = `{scenario:${scenario},endpoint:${endpoint}}`;
    const duration = values(summary, `http_req_duration${tags}`);
    const reqs = values(summary, `http_reqs${tags}`);
    const unexpected = values(summary, `unexpected${tags}`);
    const count = reqs?.count ?? 0;
    if (!duration || count === 0) continue;
    out[endpoint] = {
      p50: duration['p(50)'] ?? NaN,
      p95: duration['p(95)'] ?? NaN,
      p99: duration['p(99)'] ?? NaN,
      max: duration.max ?? NaN,
      count,
      rps: count / seconds,
      unexpected: unexpected?.rate ?? 0,
    };
  }
  return out;
}

/**
 * The share of unexpected statuses over all requests of `scenario`, and
 * whether that breaks the run (more than 1 %).
 *
 * @param {Summary} summary
 * @param {string} scenario
 */
export function unexpectedShare(summary, scenario) {
  const share = values(summary, `unexpected{scenario:${scenario}}`)?.rate ?? 0;
  return { share, broken: share > MAX_UNEXPECTED };
}

/** The request mix: each endpoint's share of all requests, in %. */
export function requestMix(/** @type {Record<string, EndpointStats>} */ stats) {
  const total = Object.values(stats).reduce((sum, s) => sum + s.count, 0);
  /** @type {Record<string, number>} */
  const mix = {};
  for (const [endpoint, s] of Object.entries(stats)) {
    mix[endpoint] = total === 0 ? 0 : (s.count / total) * 100;
  }
  return mix;
}

/** The median; the mean of the middle two for an even count. */
export function median(/** @type {number[]} */ list) {
  if (list.length === 0) return NaN;
  const sorted = [...list].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? /** @type {number} */ (sorted[mid])
    : /** @type {number} */ (
        sorted[mid - 1] + /** @type {number} */ (sorted[mid])
      ) / 2;
}

/** The spread of repeats: min, max and its width (max - min). */
export function spread(/** @type {number[]} */ list) {
  if (list.length === 0) return { min: NaN, max: NaN, width: NaN };
  const min = Math.min(...list);
  const max = Math.max(...list);
  return { min, max, width: max - min };
}

/**
 * Spec 05 "Tolerance": max(the baseline spread in ms, 10 % of the
 * baseline median).
 *
 * @param {{ median: number, spread: { width: number } }} baseline
 */
export function tolerance(baseline) {
  return Math.max(baseline.spread.width, 0.1 * baseline.median);
}

/**
 * @typedef {{ median: number, spread: { min: number, max: number, width: number }, repeats: number[] }} Aggregate
 */

/**
 * Median and spread of every stat over the repeats of one step.
 *
 * @param {Record<string, EndpointStats>[]} repeats
 * @returns {Record<string, Record<(typeof STATS)[number], Aggregate>>}
 */
export function aggregate(repeats) {
  /** @type {Record<string, Record<string, Aggregate>>} */
  const out = {};
  for (const endpoint of ENDPOINTS) {
    const present = repeats
      .map((r) => r[endpoint])
      .filter((s) => s !== undefined);
    if (present.length === 0) continue;
    /** @type {Record<string, Aggregate>} */
    const stats = {};
    for (const stat of STATS) {
      const list = present.map((s) => s[stat]);
      stats[stat] = {
        median: median(list),
        spread: spread(list),
        repeats: list,
      };
    }
    out[endpoint] = stats;
  }
  return /** @type {Record<string, Record<(typeof STATS)[number], Aggregate>>} */ (
    out
  );
}

/**
 * Spec 05 "Targets" at 50 virtual users: the median p95 of each endpoint
 * against its target, and no unexpected statuses in any repeat.
 *
 * @param {ReturnType<typeof aggregate>} step50
 */
export function targets(step50) {
  return ENDPOINTS.map((endpoint) => {
    const stats = step50[endpoint];
    const target = TARGETS[endpoint];
    const p95 = stats?.p95.median ?? NaN;
    const unexpectedMax = stats?.unexpected.spread.max ?? NaN;
    return {
      endpoint,
      target,
      p95,
      p95Met: target === undefined ? undefined : p95 < target,
      noUnexpected: unexpectedMax === 0,
    };
  });
}

/**
 * The endpoints of one repeat ordered by p95, slowest first (NFR-1: the
 * top 3 at 50 virtual users should be the same in every repeat).
 *
 * @param {Record<string, EndpointStats>} stats
 */
export function byP95(stats) {
  return Object.entries(stats)
    .sort(([, a], [, b]) => b.p95 - a.p95)
    .map(([endpoint, s]) => ({ endpoint, p95: s.p95 }));
}

/**
 * Whether the top 3 by p95 are the same in every repeat, counting
 * endpoints whose p95 values are within each other's spread as tied.
 *
 * @param {Record<string, EndpointStats>[]} repeats
 * @param {ReturnType<typeof aggregate>} aggregated
 */
export function sameTop3(repeats, aggregated) {
  const tops = repeats.map((r) =>
    byP95(r)
      .slice(0, 3)
      .map((e) => e.endpoint),
  );
  const overlaps = (/** @type {string} */ a, /** @type {string} */ b) => {
    const x = aggregated[a]?.p95.spread;
    const y = aggregated[b]?.p95.spread;
    return (
      x !== undefined && y !== undefined && x.min <= y.max && y.min <= x.max
    );
  };
  const first = tops[0] ?? [];
  const same = tops.every((top) =>
    top.every(
      (endpoint) =>
        first.includes(endpoint) || first.some((f) => overlaps(f, endpoint)),
    ),
  );
  return { tops, same };
}

/**
 * @typedef {{ scenario: 'typical', endpoint: string, step: number } | { scenario: 'premiere', endpoint: 'POST /bookings', status: 'all' | '201' | '409' }} ThresholdTarget
 * @typedef {ThresholdTarget & { baselineMedianP95: number, tolerance: number }} Threshold
 */

/** The premiere series of a `status` in perf/threshold.json. */
const SERIES_OF_STATUS = /** @type {const} */ ({
  all: 'all',
  201: 'created',
  409: 'taken',
});

/**
 * What a threshold config (perf/threshold.json) protects: the 50-user
 * step of the typical scenario (the default) or the premiere runs, where
 * only `POST /bookings` is measured by status (FR-10).
 *
 * @param {{ scenario?: string, endpoint: string, step?: number, status?: string | number }} config
 * @returns {ThresholdTarget}
 */
export function thresholdTarget(config) {
  const scenario = config.scenario ?? 'typical';
  if (scenario === 'typical') {
    return {
      scenario,
      endpoint: config.endpoint,
      step: config.step ?? TARGET_STEP,
    };
  }
  if (scenario !== 'premiere') {
    throw new Error(
      `threshold: scenario must be "typical" or "premiere", got ${JSON.stringify(scenario)}`,
    );
  }
  if (config.endpoint !== 'POST /bookings') {
    throw new Error(
      'threshold: in the premiere only "POST /bookings" has a threshold',
    );
  }
  const status = String(config.status ?? 'all');
  if (status !== 'all' && status !== '201' && status !== '409') {
    throw new Error(
      `threshold: status must be "all", "201" or "409", got ${JSON.stringify(config.status)}`,
    );
  }
  return { scenario, endpoint: 'POST /bookings', status };
}

/**
 * The aggregate p95 a threshold looks at, in a report's JSON; for the
 * premiere it is computed from the runs when the report predates
 * `premiereAggregate`.
 *
 * @param {any} report report.json
 * @param {ThresholdTarget} target
 * @returns {Aggregate | undefined}
 */
function thresholdP95(report, target) {
  if (target.scenario === 'typical') {
    return report.steps?.[String(target.step)]?.[target.endpoint]?.p95;
  }
  const aggregated =
    report.premiereAggregate ?? premiereAggregate(report.premiere ?? []);
  return aggregated[SERIES_OF_STATUS[target.status]]?.p95;
}

/** @param {ThresholdTarget} target */
export function describeTarget(target) {
  return target.scenario === 'typical'
    ? `\`${target.endpoint}\` at ${String(target.step)} virtual users (typical)`
    : `\`POST /bookings\` (${target.status === 'all' ? 'all responses' : target.status}) in the premiere runs`;
}

/**
 * The threshold of FR-10, from a baseline report's JSON (report.json):
 * the median p95 of the three repeats or premiere runs must be below the
 * baseline median p95 minus the tolerance, both from the same scenario.
 *
 * @param {{ scenario?: string, endpoint: string, step?: number, status?: string | number }} config
 * @param {any} baselineReport
 * @returns {Threshold}
 */
export function thresholdFromBaseline(config, baselineReport) {
  const target = thresholdTarget(config);
  const stats = thresholdP95(baselineReport, target);
  if (!stats) {
    const hint =
      target.scenario === 'premiere' && target.status === 'all'
        ? ': it was written before all POST /bookings were aggregated; write it again from its run folder (node scripts/perf/report.mjs --run=<run folder> --out=<baseline folder>) or use status 201 or 409'
        : '';
    throw new Error(
      `the baseline has no p95 for ${describeTarget(target)}${hint}`,
    );
  }
  return {
    ...target,
    baselineMedianP95: stats.median,
    tolerance: tolerance(stats),
  };
}

/**
 * Checks the FR-10 threshold on this run's report JSON. `undefined`
 * while no threshold is configured (before the fix).
 *
 * @param {any} report this run's report.json (steps, premiereAggregate)
 * @param {Threshold | undefined} threshold
 */
export function checkThreshold(report, threshold) {
  if (!threshold) return undefined;
  const limit = threshold.baselineMedianP95 - threshold.tolerance;
  const p95 = thresholdP95(report, threshold)?.median ?? NaN;
  return { ...threshold, limit, p95, met: p95 < limit };
}

/** Latency stats of one premiere series (201, 409, or all bookings). */
export const PREMIERE_STATS = /** @type {const} */ ([
  'count',
  'p50',
  'p95',
  'p99',
  'max',
]);

/** The premiere series: by status, and all `POST /bookings` together. */
export const PREMIERE_SERIES = /** @type {const} */ ([
  'created',
  'taken',
  'all',
]);

/**
 * The premiere numbers of one run: counts and latency of 201, of 409 and
 * of all `POST /bookings`, and when each premiere was first seen sold
 * out (ms from the start).
 *
 * @param {Summary} summary
 * @param {number} premieres
 */
export function premiereStats(summary, premieres) {
  const bookings =
    'http_req_duration{scenario:premiere,endpoint:POST /bookings';
  /** @param {string} name */
  const series = (name) => {
    const v = values(summary, name);
    return {
      count: v?.count ?? 0,
      p50: v?.['p(50)'] ?? NaN,
      p95: v?.['p(95)'] ?? NaN,
      p99: v?.['p(99)'] ?? NaN,
      max: v?.max ?? NaN,
    };
  };
  const soldOutMs = Array.from({ length: premieres }, (_, i) => {
    const v = values(summary, `premiere_sold_out{premiere:${String(i + 1)}}`);
    return v && (v.count ?? 0) > 0 ? (v.min ?? NaN) : null;
  });
  return {
    created: series(`${bookings},status:201}`),
    taken: series(`${bookings},status:409}`),
    all: series(`${bookings}}`),
    soldOutMs,
    unexpected: unexpectedShare(summary, 'premiere'),
  };
}

/**
 * Median and spread over the premiere runs of every series and stat
 * (FR-10, AC-9, "Tolerance": the three premiere runs for a premiere
 * metric). A series a run doesn't have (e.g. `all` in a report written
 * before it existed) is left out.
 *
 * @param {Partial<Record<(typeof PREMIERE_SERIES)[number], Record<(typeof PREMIERE_STATS)[number], number>>>[]} runs
 * @returns {Partial<Record<(typeof PREMIERE_SERIES)[number], Record<(typeof PREMIERE_STATS)[number], Aggregate>>>}
 */
export function premiereAggregate(runs) {
  /** @type {Record<string, Record<string, Aggregate>>} */
  const out = {};
  for (const name of PREMIERE_SERIES) {
    const present = runs.map((r) => r[name]).filter((s) => s !== undefined);
    if (present.length === 0) continue;
    /** @type {Record<string, Aggregate>} */
    const stats = {};
    for (const stat of PREMIERE_STATS) {
      const list = present.map((s) => s[stat]);
      stats[stat] = {
        median: median(list),
        spread: spread(list),
        repeats: list,
      };
    }
    out[name] = stats;
  }
  return out;
}
