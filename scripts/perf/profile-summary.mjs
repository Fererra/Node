// The summary of a `perf:profile` run (spec 05 FR-4, AC-3): from the
// .cpuprofile and the preload's records, everything after the mark sent
// when measuring started.
import { readFileSync } from 'node:fs';
import {
  attribute,
  databaseTime,
  moduleOfFrame,
  tableOwners,
} from './attribution.mjs';
import { median } from './report-lib.mjs';

/** @param {number[]} sorted @param {number} p */
function percentile(sorted, p) {
  if (sorted.length === 0) return NaN;
  const index = Math.min(
    sorted.length - 1,
    Math.ceil((p / 100) * sorted.length) - 1,
  );
  return /** @type {number} */ (sorted[Math.max(0, index)]);
}

/**
 * Time per statement text (as sent, with $n placeholders), summed over
 * its executions: a statement that waits for a row lock is slow here.
 *
 * @param {{ q: string, d: number }[]} queries
 */
export function statementTimes(queries) {
  /** @type {Map<string, number[]>} */
  const by = new Map();
  for (const { q, d } of queries) {
    const key = q.replace(/\s+/g, ' ').trim().slice(0, 120);
    const list = by.get(key) ?? [];
    list.push(d);
    by.set(key, list);
  }
  return [...by.entries()]
    .map(([statement, list]) => {
      const sorted = [...list].sort((a, b) => a - b);
      return {
        statement,
        count: list.length,
        totalMs: list.reduce((a, b) => a + b, 0),
        p50: percentile(sorted, 50),
        p95: percentile(sorted, 95),
        max: sorted[sorted.length - 1] ?? NaN,
      };
    })
    .sort((a, b) => b.totalMs - a.totalMs);
}

/**
 * Self time per function and per module from a V8 CPU profile, counting
 * only samples at or after `fromMicros` (the mark), if it falls inside
 * the profile.
 *
 * @param {{ nodes: { id: number, callFrame: { functionName: string, url: string, lineNumber: number } }[], samples: number[], timeDeltas: number[], startTime: number, endTime: number }} profile
 * @param {number | undefined} fromMicros
 */
export function selfTimes(profile, fromMicros) {
  const nodes = new Map(profile.nodes.map((n) => [n.id, n]));
  const from =
    fromMicros !== undefined &&
    fromMicros >= profile.startTime &&
    fromMicros <= profile.endTime
      ? fromMicros
      : profile.startTime;
  /** @type {Map<string, { module: string, name: string, at: string, ms: number }>} */
  const functions = new Map();
  let time = profile.startTime;
  profile.samples.forEach((id, i) => {
    const delta = profile.timeDeltas[i] ?? 0;
    time += delta;
    if (time < from) return;
    const node = nodes.get(id);
    if (!node) return;
    const { functionName, url, lineNumber } = node.callFrame;
    const name = functionName || '(anonymous)';
    const file = url.replace(/^file:\/\/\/app\//, '');
    const key = `${name}@${url}:${String(lineNumber)}`;
    const entry = functions.get(key) ?? {
      module: moduleOfFrame(url, name),
      name,
      at: url ? `${file}:${String(lineNumber + 1)}` : '',
      ms: 0,
    };
    entry.ms += delta / 1000;
    functions.set(key, entry);
  });
  /** @type {Record<string, number>} */
  const modules = {};
  for (const f of functions.values())
    modules[f.module] = (modules[f.module] ?? 0) + f.ms;
  return {
    functions: [...functions.values()].sort((a, b) => b.ms - a.ms),
    modules,
    fromProfileStart: from === profile.startTime,
  };
}

/**
 * @param {{ profileFile?: string, recordFile: string, owners?: Record<string, string> }} files
 */
export function summarizeProfile({
  profileFile,
  recordFile,
  owners = tableOwners(),
}) {
  /** @type {any[]} */
  const all = readFileSync(recordFile, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  const markIndex = all.findLastIndex((r) => r.t === 'mark');
  const mark = all[markIndex];
  const end = all.findLast((r) => r.t === 'end');
  if (!mark || !end)
    throw new Error(`${recordFile} has no mark or no end record`);
  const records = all.slice(markIndex + 1);

  const requests = end.requests;
  const wallMs = end.at - mark.at;
  const cpuMs =
    (end.cpu.user - mark.cpu.user + end.cpu.system - mark.cpu.system) / 1000;

  // Only the app's queries (pooled clients), not the migration runners'.
  const queries = records.filter((r) => r.t === 'q' && r.p);
  const db = databaseTime(attribute(queries, owners));

  const connectWaits = records.filter((r) => r.t === 'w');
  const waits = connectWaits.map((r) => r.d).sort((a, b) => a - b);
  const samples = records.filter((r) => r.t === 's');

  const cpu = profileFile
    ? selfTimes(JSON.parse(readFileSync(profileFile, 'utf8')), Number(mark.us))
    : undefined;

  return {
    requests,
    wallMs,
    cpuMs,
    cpuShare: cpuMs / wallMs,
    eventLoopMs: end.eventLoopMs,
    connectionWaitMs: {
      count: waits.length,
      totalMs: waits.reduce((a, b) => a + b, 0),
      p50: percentile(waits, 50),
      p95: percentile(waits, 95),
      max: waits[waits.length - 1] ?? NaN,
    },
    poolWaiting: {
      max: Math.max(0, ...samples.map((s) => s.waitingMax)),
      mean: samples.length
        ? samples.reduce((x, s) => x + s.waitingMean, 0) / samples.length
        : 0,
    },
    memory: samples.map((s) => ({
      seconds: (s.at - mark.at) / 1000,
      rssMb: s.rss / 1024 ** 2,
      heapUsedMb: s.heapUsed / 1024 ** 2,
      heapTotalMb: s.heapTotal / 1024 ** 2,
    })),
    database: db,
    statements: statementTimes(queries).slice(0, 15),
    statementMs: queries.reduce((a, r) => a + r.d, 0),
    cpu,
  };
}

/**
 * @param {ReturnType<typeof summarizeProfile>} s
 * @param {{ command: string, version: string, scenario?: 'typical' | 'premiere', waits?: ReturnType<typeof import('./pg-waits.mjs').summarizeWaits>, premiere?: ReturnType<typeof import('./report-lib.mjs').premiereStats> }} meta
 */
export function profileMarkdown(s, meta) {
  const premiere = meta.scenario === 'premiere';
  const f = (/** @type {number} */ n, digits = 2) =>
    Number.isFinite(n) ? n.toFixed(digits) : '—';
  const perRequest = (/** @type {number} */ ms) => f(ms / s.requests, 3);
  const lines = [
    premiere
      ? '# CPU and database profile of the premiere'
      : '# CPU and database profile',
    '',
    premiere
      ? `Generated by \`${meta.command}\`: one premiere run (100 virtual users, as in \`make load\`) against \`/version\` = \`${meta.version}\`, with \`--cpu-prof\` and the preload, a diagnostic of the peak. Everything below counts from the mark, sent once the app was ready and before k6 started (so the first seconds, while the k6 container starts, have no requests), to the end of the run (${f(s.wallMs / 1000, 1)} s, ${String(s.requests)} requests). The profiler and the preload add overhead: these latencies are not compared with \`make load\`.`
      : `Generated by \`${meta.command}\`: the 50-user step of the typical scenario against \`/version\` = \`${meta.version}\`, with \`--cpu-prof\` and the preload. Everything below counts from the end of the warm-up to the end of the run (${f(s.wallMs / 1000, 1)} s, ${String(s.requests)} requests). The profiler and the preload add overhead: these latencies are not compared with \`make load\`.`,
    '',
    '## CPU against waiting',
    '',
    `- Process CPU time ${f(s.cpuMs / 1000, 1)} s over ${f(s.wallMs / 1000, 1)} s wall time: ${f(s.cpuShare * 100, 1)} % of one CPU (the container has 1).`,
    `- Event loop delay (beyond the 10 ms sampling timer): p50 ${f(s.eventLoopMs.p50)} ms, p99 ${f(s.eventLoopMs.p99)} ms, max ${f(s.eventLoopMs.max)} ms.`,
    `- Connection wait at \`pool.connect\` (${String(s.connectionWaitMs.count)} waits): p50 ${f(s.connectionWaitMs.p50, 3)} ms, p95 ${f(s.connectionWaitMs.p95, 3)} ms, max ${f(s.connectionWaitMs.max, 3)} ms; requests waiting for a connection: max ${String(s.poolWaiting.max)}, mean ${f(s.poolWaiting.mean)}.`,
  ];

  if (meta.premiere) {
    const p = meta.premiere;
    lines.push(
      '',
      `This run: ${String(p.created.count)} \`201\` and ${String(p.taken.count)} \`409 SEAT_TAKEN\` from \`POST /bookings\` (p50 ${f(p.created.p50, 1)} and ${f(p.taken.p50, 1)} ms with the profiler on); premieres sold out after ${p.soldOutMs.map((n) => (n === null ? 'never' : `${f(n / 1000, 1)} s`)).join(', ')}.`,
    );
  }
  if (meta.waits) lines.push('', waitingSection(s, meta.waits, f));

  lines.push(
    '',
    '## Database time per module per request',
    '',
    'By the owner of the first table after FROM / INTO / UPDATE / DELETE FROM; transaction control counts for the module of the first other statement of its transaction, else for "transaction control". COMMIT is on its own line.',
    '',
    '| Module | Statements / request | Statement ms / request | BEGIN, ROLLBACK, SAVEPOINT ms / request | COMMIT ms / request | COMMITs |',
    '| --- | --- | --- | --- | --- | --- |',
    ...Object.entries(s.database)
      .sort(([, a], [, b]) => b.queryMs + b.commitMs - (a.queryMs + a.commitMs))
      .map(
        ([m, d]) =>
          `| ${m} | ${f(d.queries / s.requests, 3)} | ${perRequest(d.queryMs)} | ${perRequest(d.controlMs)} | ${perRequest(d.commitMs)} | ${String(d.commits)} |`,
      ),
  );

  if (s.cpu) {
    const modules = Object.entries(s.cpu.modules).sort(([, a], [, b]) => b - a);
    lines.push(
      '',
      '## CPU time by module (self time)',
      '',
      s.cpu.fromProfileStart
        ? 'The mark was outside the profile, so this covers the whole process run.'
        : 'Samples after the mark only.',
      '',
      '| Module (by file path) | Self ms | ms / request |',
      '| --- | --- | --- |',
      ...modules.map(([m, ms]) => `| ${m} | ${f(ms, 1)} | ${perRequest(ms)} |`),
      '',
      '## Top functions by self time, grouped by module',
    );
    for (const [module] of modules
      .filter(([m]) => m !== '(idle)')
      .slice(0, 12)) {
      const top = s.cpu.functions
        .filter((fn) => fn.module === module)
        .slice(0, 5);
      lines.push(
        '',
        `### ${module}`,
        '',
        '| Function | Where | Self ms |',
        '| --- | --- | --- |',
        ...top.map(
          (fn) => `| \`${fn.name}\` | ${fn.at || '—'} | ${f(fn.ms, 1)} |`,
        ),
      );
    }
  }

  // A premiere run lasts seconds: every second rather than every 10.
  const every = premiere ? 1 : 10;
  const rss = s.memory.map((m) => m.rssMb);
  const heap = s.memory.map((m) => m.heapUsedMb);
  lines.push(
    '',
    '## Memory over the run',
    '',
    `RSS ${f(Math.min(...rss), 1)}–${f(Math.max(...rss), 1)} MB (median ${f(median(rss), 1)}); heap used ${f(Math.min(...heap), 1)}–${f(Math.max(...heap), 1)} MB (median ${f(median(heap), 1)}). Every ${every === 1 ? 'second' : `${String(every)} s`}:`,
    '',
    '| s | RSS MB | Heap used MB | Heap total MB |',
    '| --- | --- | --- | --- |',
    ...s.memory
      .filter((_, i) => i % every === 0)
      .map(
        (m) =>
          `| ${f(m.seconds, 0)} | ${f(m.rssMb, 1)} | ${f(m.heapUsedMb, 1)} | ${f(m.heapTotalMb, 1)} |`,
      ),
  );
  return `${lines.join('\n')}\n`;
}

/**
 * What the waiting consists of (FR-4 for the premiere): the wait for a
 * connection at pool.connect and the pool's queue (the preload), the time
 * of each statement at Client.query (the preload: a statement waiting for
 * a row lock is slow there), and the server-side wait events of the app's
 * sessions (pg_stat_activity sampled from the host).
 *
 * @param {ReturnType<typeof summarizeProfile>} s
 * @param {ReturnType<typeof import('./pg-waits.mjs').summarizeWaits>} w
 * @param {(n: number, digits?: number) => string} f
 */
function waitingSection(s, w, f) {
  const share = (/** @type {number} */ ms) =>
    w.durationMs > 0 ? `${f((ms / w.durationMs) * 100, 1)} %` : '—';
  const sessionMs = w.byState.reduce((a, x) => a + x.ms, 0);
  const lines = [
    '## What the waiting consists of',
    '',
    "Sources: the preload times every `pool.connect` (connection wait), samples the pool's waiting count every 100 ms and times every statement at `Client.query`; row-lock waits are seen from the server, by sampling `pg_stat_activity` (state, `wait_event_type`, `wait_event`, statement) of the app's sessions from the host on a connection of its own, " +
      `${String(w.samples)} samples every ${f(w.intervalMs, 0)} ms over ${f(w.durationMs / 1000, 1)} s. A sample counts for the interval it stands for, so the session times are estimates.`,
    '',
    `- Connection wait at \`pool.connect\`: ${String(s.connectionWaitMs.count)} waits, ${f(s.connectionWaitMs.totalMs / 1000, 1)} s in total (${f(s.connectionWaitMs.totalMs / s.requests, 2)} ms / request); p50 ${f(s.connectionWaitMs.p50, 2)} ms, p95 ${f(s.connectionWaitMs.p95, 2)} ms, max ${f(s.connectionWaitMs.max, 2)} ms.`,
    `- Requests waiting for a connection (pool's waiting count): max ${String(s.poolWaiting.max)}, mean ${f(s.poolWaiting.mean)}.`,
    `- Statements at \`Client.query\`: ${f(s.statementMs / 1000, 1)} s in total (${f(s.statementMs / s.requests, 2)} ms / request), including any lock wait inside them.`,
    `- Row-lock waits seen by the server (\`wait_event_type\` = \`Lock\`): about ${f(w.lockMs / 1000, 1)} s of session time, ${share(w.lockMs)} of the sampled run in session-seconds per second; app sessions open on average: ${f(w.meanSessions, 1)}.`,
    '',
    '### App sessions by state and wait event',
    '',
    `Estimated session time over the sampled run (${f(sessionMs / 1000, 1)} s in all states).`,
    '',
    '| State or wait event (active sessions) | Session s | Mean sessions |',
    '| --- | --- | --- |',
    ...w.byState.map(
      (x) =>
        `| ${x.name} | ${f(x.ms / 1000, 1)} | ${f(w.durationMs ? x.ms / w.durationMs : NaN, 2)} |`,
    ),
    ...w.byEvent.map(
      (x) =>
        `| active: ${x.name} | ${f(x.ms / 1000, 1)} | ${f(w.durationMs ? x.ms / w.durationMs : NaN, 2)} |`,
    ),
  ];
  if (w.lockByStatement.length > 0) {
    lines.push(
      '',
      '### Statements seen waiting for a lock',
      '',
      '| Statement (first 100 characters) | Session s waiting |',
      '| --- | --- |',
      ...w.lockByStatement
        .slice(0, 8)
        .map((x) => `| \`${x.name}\` | ${f(x.ms / 1000, 2)} |`),
    );
  }
  lines.push(
    '',
    '### Statements by total time at `Client.query`',
    '',
    '| Statement (first 120 characters) | Count | Total s | p50 ms | p95 ms | max ms |',
    '| --- | --- | --- | --- | --- | --- |',
    ...s.statements
      .slice(0, 10)
      .map(
        (x) =>
          `| \`${x.statement.replaceAll('|', '\\|')}\` | ${String(x.count)} | ${f(x.totalMs / 1000, 2)} | ${f(x.p50, 2)} | ${f(x.p95, 2)} | ${f(x.max, 2)} |`,
      ),
  );
  return lines.join('\n');
}
