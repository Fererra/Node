// The preload of `perf:profile` and `perf:explain` (spec 05 FR-4, FR-5;
// ADR-0008), loaded with `node --import /app/perf/preload.mjs`. Mounted
// into the app container only by perf/compose.profile.yaml and
// perf/compose.explain.yaml; the production code and image don't change.
//
// It records, as NDJSON in PERF_RECORD_DIR (default /prof):
// - every statement at pg.Client.prototype.query: connection, order,
//   start, duration, text (and, with PERF_PRELOAD=capture, its values);
// - the wait for a connection at pg.Pool.prototype.connect;
// - every second: RSS, heap, the pools' waiting count (max and mean of
//   100 ms samples);
// - at SIGUSR2 a mark (the scripts send it when measuring starts) and at
//   exit the process CPU time, event loop delay and request count since.
// The summary and the attribution to modules are made on the host
// (scripts/perf/profile.mjs, scripts/perf/attribution.mjs).
import diagnosticsChannel from 'node:diagnostics_channel';
import { appendFileSync, mkdirSync } from 'node:fs';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import pg from 'pg';

const DIR = process.env.PERF_RECORD_DIR || '/prof';
const CAPTURE = process.env.PERF_PRELOAD === 'capture';
const FILE = `${DIR}/records-${String(process.pid)}.ndjson`;

mkdirSync(DIR, { recursive: true });

/** @type {string[]} */
let buffer = [];
function record(/** @type {Record<string, unknown>} */ entry) {
  buffer.push(JSON.stringify(entry));
}
function flush() {
  if (buffer.length === 0) return;
  const lines = buffer;
  buffer = [];
  appendFileSync(FILE, `${lines.join('\n')}\n`);
}
setInterval(flush, 1000).unref();

/** Connection ids, and which clients came from a pool (the app's). */
const ids = new WeakMap();
const pooled = new WeakSet();
let nextId = 1;
let seq = 0;
/** @param {object} client */
function connectionOf(client) {
  let id = ids.get(client);
  if (id === undefined) {
    id = nextId;
    nextId += 1;
    ids.set(client, id);
  }
  return id;
}

/** @type {Set<pg.Pool>} */
const pools = new Set();

const originalConnect = pg.Pool.prototype.connect;
/** @this {pg.Pool} */
function connect(/** @type {unknown[]} */ ...args) {
  pools.add(this);
  const start = performance.now();
  const done = (/** @type {object | undefined} */ client) => {
    if (client) pooled.add(client);
    record({ t: 'w', s: start, d: performance.now() - start });
  };
  const callback = args[0];
  if (typeof callback === 'function') {
    return originalConnect.call(
      this,
      /** @type {any} */ (
        (
          /** @type {unknown} */ err,
          /** @type {object} */ client,
          /** @type {unknown} */ release,
        ) => {
          done(err ? undefined : client);
          callback(err, client, release);
        }
      ),
    );
  }
  return originalConnect.call(this).then((client) => {
    done(client);
    return client;
  });
}
pg.Pool.prototype.connect = /** @type {any} */ (connect);

const originalQuery = pg.Client.prototype.query;
/** @this {pg.Client} */
function query(/** @type {any[]} */ ...args) {
  const [config, values] = args;
  // Cursors and streams (`submit`) are passed through: the app has none.
  if (config && typeof config.submit === 'function') {
    return originalQuery.apply(this, /** @type {any} */ (args));
  }
  const text = typeof config === 'string' ? config : config?.text;
  const params = Array.isArray(values) ? values : config?.values;
  const entry = {
    t: 'q',
    c: connectionOf(this),
    p: pooled.has(this),
    n: (seq += 1),
    s: performance.now(),
    d: 0,
    q: text,
    ...(CAPTURE ? { v: params ?? [] } : {}),
  };
  const done = (/** @type {{ code?: string } | null | undefined} */ err) => {
    entry.d = performance.now() - entry.s;
    record(err ? { ...entry, e: err.code ?? 'error' } : entry);
  };
  const index = args.findIndex((a) => typeof a === 'function');
  if (index >= 0) {
    const callback = args[index];
    args[index] = function (/** @type {any} */ err, /** @type {any} */ res) {
      done(err);
      return callback.call(this, err, res);
    };
    return originalQuery.apply(this, /** @type {any} */ (args));
  }
  return /** @type {Promise<unknown>} */ (
    originalQuery.apply(this, /** @type {any} */ (args))
  ).then(
    (result) => {
      done(undefined);
      return result;
    },
    (error) => {
      done(error);
      throw error;
    },
  );
}
pg.Client.prototype.query = /** @type {any} */ (query);

// Event loop delay, requests, CPU and memory since the last mark.
// Each sample is the time between two ticks of a 10 ms timer, so the
// resolution is subtracted to get the delay itself.
const RESOLUTION_MS = 10;
const loop = monitorEventLoopDelay({ resolution: RESOLUTION_MS });
loop.enable();
let requests = 0;
diagnosticsChannel.subscribe('http.server.request.start', () => {
  requests += 1;
});

let waitingMax = 0;
let waitingSum = 0;
let waitingSamples = 0;
setInterval(() => {
  let waiting = 0;
  for (const pool of pools) waiting += pool.waitingCount;
  waitingMax = Math.max(waitingMax, waiting);
  waitingSum += waiting;
  waitingSamples += 1;
}, 100).unref();

setInterval(() => {
  const memory = process.memoryUsage();
  let total = 0;
  let idle = 0;
  for (const pool of pools) {
    total += pool.totalCount;
    idle += pool.idleCount;
  }
  record({
    t: 's',
    at: performance.now(),
    rss: memory.rss,
    heapUsed: memory.heapUsed,
    heapTotal: memory.heapTotal,
    waitingMax,
    waitingMean: waitingSamples === 0 ? 0 : waitingSum / waitingSamples,
    poolTotal: total,
    poolIdle: idle,
  });
  waitingMax = 0;
  waitingSum = 0;
  waitingSamples = 0;
}, 1000).unref();

/** Monotonic time in µs, the clock of the .cpuprofile's timestamps. */
const micros = () => String(process.hrtime.bigint() / 1000n);

process.on('SIGUSR2', () => {
  loop.reset();
  requests = 0;
  record({
    t: 'mark',
    at: performance.now(),
    us: micros(),
    cpu: process.cpuUsage(),
  });
  flush();
});

/** Nanoseconds between ticks -> ms of delay beyond the timer. */
const delay = (/** @type {number} */ ns) =>
  Math.max(0, ns / 1e6 - RESOLUTION_MS);

process.on('exit', () => {
  record({
    t: 'end',
    at: performance.now(),
    us: micros(),
    cpu: process.cpuUsage(),
    requests,
    eventLoopMs: {
      p50: delay(loop.percentile(50)),
      p99: delay(loop.percentile(99)),
      max: delay(loop.max),
    },
  });
  flush();
});
