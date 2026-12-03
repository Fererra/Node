// Shared parts of the k6 scenarios (spec 05 "Load model", FR-2; ADR-0008).
// Runs in k6's JavaScript runtime, not in Node.
import http from 'k6/http';
import { Rate } from 'k6/metrics';

export const BASE_URL = __ENV.BASE_URL || 'http://app-perf:3000';

/** The six business endpoints, as the `endpoint` tag of every request. */
export const ENDPOINTS = /** @type {const} */ ([
  'GET /movies',
  'GET /movies/:id/showtimes',
  'GET /showtimes/:id/seats',
  'POST /bookings',
  'POST /bookings/:id/cancel',
  'GET /me/bookings',
]);

/**
 * The summary keeps these trend stats (FR-3: p50, p95, p99, max; min,
 * avg and count help reading it).
 */
export const SUMMARY_TREND_STATS = [
  'p(50)',
  'p(95)',
  'p(99)',
  'max',
  'min',
  'avg',
  'count',
];

/** 1 for a status the spec doesn't expect, 0 otherwise; per endpoint. */
export const unexpected = new Rate('unexpected');

/**
 * Expected statuses (spec 05 "Expected statuses"): `typical` also allows
 * `422 SHOWTIME_STARTED` (a showtime started during the run), the
 * premiere only `201` and `409 SEAT_TAKEN` for bookings.
 *
 * @param {'typical' | 'premiere'} scenario
 * @param {string} endpoint
 * @param {{ status: number, body: string | null }} res
 */
export function isExpected(scenario, endpoint, res) {
  const code = () => {
    try {
      return JSON.parse(res.body ?? '').error?.code;
    } catch {
      return undefined;
    }
  };
  switch (endpoint) {
    case 'POST /bookings':
      if (res.status === 201) return true;
      if (res.status === 409) return code() === 'SEAT_TAKEN';
      if (res.status === 422 && scenario === 'typical') {
        return code() === 'SHOWTIME_STARTED';
      }
      return false;
    case 'POST /bookings/:id/cancel':
      if (scenario !== 'typical') return false;
      if (res.status === 200) return true;
      return res.status === 422 && code() === 'SHOWTIME_STARTED';
    default:
      return res.status === 200;
  }
}

/**
 * One request, tagged with its endpoint, with the unexpected-status
 * metric recorded.
 *
 * @param {'typical' | 'premiere'} scenario
 * @param {string} endpoint
 * @param {'GET' | 'POST'} method
 * @param {string} path
 * @param {{ user?: string, body?: unknown, key?: boolean }} [options]
 */
export function call(scenario, endpoint, method, path, options = {}) {
  /** @type {Record<string, string>} */
  const headers = {};
  if (options.user) headers['X-User-Id'] = options.user;
  if (options.key) headers['Idempotency-Key'] = crypto.randomUUID();
  let body = null;
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(options.body);
  }
  const res = http.request(method, `${BASE_URL}${path}`, body, {
    headers,
    // `name` groups URLs with ids, so k6 keeps one series per endpoint.
    tags: { name: endpoint, endpoint },
    // Statuses are judged by isExpected, not by k6's default (2xx/3xx).
    responseCallback: http.expectedStatuses({ min: 100, max: 599 }),
  });
  unexpected.add(!isExpected(scenario, endpoint, res), { endpoint });
  return res;
}

/** @param {{ status: number, body: string | null }} res */
export function json(res) {
  if (res.status < 200 || res.status >= 300) return undefined;
  try {
    return JSON.parse(res.body ?? '');
  } catch {
    return undefined;
  }
}

/** @template T @param {T[]} list @returns {T | undefined} */
export function pick(list) {
  return list[Math.floor(Math.random() * list.length)];
}

/** `count` different random items. @template T @param {T[]} list */
export function pickMany(list, /** @type {number} */ count) {
  const copy = [...list];
  /** @type {T[]} */
  const out = [];
  while (out.length < count && copy.length > 0) {
    out.push(...copy.splice(Math.floor(Math.random() * copy.length), 1));
  }
  return out;
}

/**
 * Thresholds that are always met: k6 puts a submetric into the summary
 * only if a threshold names it, so this asks for every metric per
 * endpoint of `scenario` (and `status`, for the premiere).
 *
 * @param {string} scenario
 * @param {readonly string[]} endpoints
 * @param {string[]} [extra] more submetric selectors
 */
export function summaryThresholds(scenario, endpoints, extra = []) {
  /** @type {Record<string, string[]>} */
  const thresholds = {};
  for (const endpoint of endpoints) {
    const tags = `{scenario:${scenario},endpoint:${endpoint}}`;
    thresholds[`http_req_duration${tags}`] = ['max>=0'];
    thresholds[`http_reqs${tags}`] = ['count>=0'];
    thresholds[`unexpected${tags}`] = ['rate>=0'];
  }
  thresholds[`http_reqs{scenario:${scenario}}`] = ['count>=0'];
  thresholds[`unexpected{scenario:${scenario}}`] = ['rate>=0'];
  for (const selector of extra) thresholds[selector] = ['max>=0'];
  return thresholds;
}

/**
 * Writes the k6 summary as JSON to `SUMMARY` (a path under /out), plus
 * a one-line note on stdout.
 *
 * @param {unknown} data
 */
export function writeSummary(data) {
  const file = __ENV.SUMMARY || '/out/summary.json';
  return {
    [file]: JSON.stringify(data, null, 2),
    stdout: `summary written to ${file}\n`,
  };
}

/** The users and premieres written by `perf:data` (perf/out/data.json). */
export function loadData() {
  return JSON.parse(open('/out/data.json'));
}

/** A pause of 1 ± 0.5 s between requests. */
export function pause() {
  return 0.5 + Math.random();
}
