// The report's numbers on fixed k6 summaries (scripts/perf/fixtures/):
// medians, spread, tolerance, targets, broken runs and the FR-10
// threshold (spec 05 FR-3, FR-10, "Tolerance").
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as prettier from 'prettier';
import { afterEach, describe, expect, it } from 'vitest';
import { buildReport } from './report.mjs';
import {
  aggregate,
  checkThreshold,
  endpointStats,
  median,
  premiereAggregate,
  premiereStats,
  spread,
  targets,
  thresholdFromBaseline,
  tolerance,
  unexpectedShare,
} from './report-lib.mjs';

const FIXTURES = new URL('./fixtures/', import.meta.url);
/** @param {string} name */
const fixture = (name) =>
  JSON.parse(readFileSync(new URL(name, FIXTURES), 'utf8'));

const SECONDS = 120;
const repeats = [1, 2, 3].map((i) =>
  endpointStats(fixture(`typical-r${String(i)}-50.json`), {
    scenario: 'measure',
    seconds: SECONDS,
  }),
);
const step50 = aggregate(repeats);

describe('median and spread', () => {
  it('take the middle value and min–max', () => {
    expect(median([120, 90, 100])).toBe(100);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(spread([120, 90, 100])).toEqual({ min: 90, max: 120, width: 30 });
  });
});

describe('endpointStats', () => {
  it('reads percentiles, requests per second and unexpected share per endpoint', () => {
    expect(repeats[0]?.['GET /movies']).toEqual({
      p50: 20,
      p95: 100,
      p99: 150,
      max: 300,
      count: 2400,
      rps: 2400 / SECONDS,
      unexpected: 0,
    });
  });

  it('leaves out endpoints without requests', () => {
    expect(repeats[0]?.['POST /bookings/:id/cancel']).toBeUndefined();
  });
});

describe('aggregate', () => {
  it('gives the median of the three repeats and the spread', () => {
    const p95 = step50['GET /movies']?.p95;
    expect(p95?.median).toBe(100);
    expect(p95?.spread).toEqual({ min: 90, max: 120, width: 30 });
    expect(p95?.repeats).toEqual([100, 120, 90]);
    expect(step50['POST /bookings']?.p95.median).toBe(405);
    expect(step50['GET /movies']?.rps.median).toBe(2400 / SECONDS);
  });
});

describe('tolerance', () => {
  it('is the spread when it is larger than 10 % of the median', () => {
    expect(tolerance(/** @type {any} */ (step50['GET /movies']?.p95))).toBe(30);
  });

  it('is 10 % of the median when the spread is smaller', () => {
    expect(
      tolerance(/** @type {any} */ (step50['POST /bookings']?.p95)),
    ).toBeCloseTo(40.5);
  });
});

describe('targets', () => {
  it('marks each endpoint met or not at 50 virtual users', () => {
    const rows = targets(step50);
    expect(rows.find((t) => t.endpoint === 'GET /movies')).toMatchObject({
      target: 200,
      p95: 100,
      p95Met: true,
      noUnexpected: true,
    });
    // 180, 210, 170: median 180 < 200.
    expect(
      rows.find((t) => t.endpoint === 'GET /showtimes/:id/seats')?.p95Met,
    ).toBe(true);
    expect(rows.find((t) => t.endpoint === 'POST /bookings')).toMatchObject({
      target: 500,
      p95Met: true,
      noUnexpected: false,
    });
    expect(
      rows.find((t) => t.endpoint === 'POST /bookings/:id/cancel')?.target,
    ).toBeUndefined();
  });
});

describe('unexpectedShare', () => {
  it('breaks a run above 1 % unexpected statuses', () => {
    expect(unexpectedShare(fixture('typical-r1-50.json'), 'measure')).toEqual({
      share: 0.001,
      broken: false,
    });
    expect(unexpectedShare(fixture('premiere.json'), 'premiere')).toEqual({
      share: 0.02,
      broken: true,
    });
  });
});

describe('premiereStats', () => {
  it('counts 201 and 409 with their latency and the sold-out times', () => {
    const stats = premiereStats(fixture('premiere.json'), 5);
    expect(stats.created).toMatchObject({ count: 375, p95: 120 });
    expect(stats.taken).toMatchObject({ count: 140, p95: 90 });
    expect(stats.soldOutMs).toEqual([4200, 8100, 12500, 16900, null]);
  });

  it('also reads all POST /bookings together', () => {
    const stats = premiereStats(fixture('premiere.json'), 5);
    expect(stats.all).toMatchObject({ count: 515, p50: 28, p95: 110 });
  });
});

describe('premiereAggregate', () => {
  /** Three premiere runs: the fixture with p95 of 201 = 120, 130, 100. */
  const runs = [120, 130, 100].map((p95, i) => {
    const s = premiereStats(fixture('premiere.json'), 5);
    return {
      ...s,
      created: { ...s.created, p95 },
      all: { ...s.all, p95: p95 - 10, count: 500 + i },
    };
  });

  it('gives the median and spread over the runs for 201, 409 and all', () => {
    const agg = premiereAggregate(runs);
    expect(agg.created?.p95).toMatchObject({
      median: 120,
      spread: { min: 100, max: 130, width: 30 },
      repeats: [120, 130, 100],
    });
    expect(agg.taken?.p95.median).toBe(90);
    expect(agg.all?.p95.median).toBe(110);
    expect(agg.all?.count.median).toBe(501);
    // The tolerance of a premiere metric comes from its own runs.
    expect(tolerance(/** @type {any} */ (agg.created?.p95))).toBe(30);
  });

  it('leaves out a series the runs do not have (older reports)', () => {
    const old = runs.map(({ created, taken }) => ({ created, taken }));
    const agg = premiereAggregate(old);
    expect(agg.all).toBeUndefined();
    expect(agg.created?.p50.median).toBe(30);
  });
});

describe('the FR-10 threshold', () => {
  const baseline = { steps: { 50: step50 } };

  it('is the baseline median p95 minus the tolerance (typical by default)', () => {
    expect(
      thresholdFromBaseline({ endpoint: 'GET /movies', step: 50 }, baseline),
    ).toEqual({
      scenario: 'typical',
      endpoint: 'GET /movies',
      step: 50,
      baselineMedianP95: 100,
      tolerance: 30,
    });
  });

  it('is met only below that limit', () => {
    const threshold = thresholdFromBaseline(
      { scenario: 'typical', endpoint: 'GET /movies', step: 50 },
      baseline,
    );
    const at = (/** @type {number} */ p95) =>
      checkThreshold(
        { steps: { 50: { 'GET /movies': { p95: { median: p95 } } } } },
        threshold,
      );
    expect(at(69.9)).toMatchObject({ limit: 70, met: true });
    expect(at(70)?.met).toBe(false);
    // The baseline itself doesn't meet it.
    expect(checkThreshold(baseline, threshold)?.met).toBe(false);
  });

  it('is not checked while none is configured', () => {
    expect(checkThreshold(baseline, undefined)).toBeUndefined();
  });

  it('perf/threshold.json: below 332.6 ms, and after-move (363.6) does not meet it', () => {
    const repo = new URL('../../', import.meta.url);
    /** @param {string} path */
    const read = (path) =>
      JSON.parse(readFileSync(new URL(path, repo), 'utf8'));
    const config = read('perf/threshold.json');
    expect(config).toEqual({
      scenario: 'premiere',
      endpoint: 'POST /bookings',
      status: 'all',
      baseline: 'docs/perf/baseline/report.json',
    });
    const threshold = thresholdFromBaseline(config, read(config.baseline));
    const afterMove = checkThreshold(
      read('docs/perf/after-move/report.json'),
      threshold,
    );
    expect(afterMove?.limit).toBeCloseTo(332.6, 1);
    expect(afterMove?.p95).toBeCloseTo(363.6, 1);
    expect(afterMove?.met).toBe(false);
  });

  describe('in the premiere', () => {
    // Three premiere runs, p95 of all POST /bookings 110, 120, 100.
    const runs = [110, 120, 100].map((p95) => {
      const s = premiereStats(fixture('premiere.json'), 5);
      return { ...s, all: { ...s.all, p95 } };
    });
    const premiereBaseline = {
      steps: {},
      premiere: runs,
      premiereAggregate: premiereAggregate(runs),
    };

    it('uses the median p95 of the premiere runs and their own tolerance', () => {
      expect(
        thresholdFromBaseline(
          { scenario: 'premiere', endpoint: 'POST /bookings' },
          premiereBaseline,
        ),
      ).toEqual({
        scenario: 'premiere',
        endpoint: 'POST /bookings',
        status: 'all',
        baselineMedianP95: 110,
        // max(spread 20, 10 % of 110)
        tolerance: 20,
      });
    });

    it("is met only below the limit, on this run's premiere median", () => {
      const threshold = thresholdFromBaseline(
        { scenario: 'premiere', endpoint: 'POST /bookings', status: 'all' },
        premiereBaseline,
      );
      const at = (/** @type {number} */ p95) =>
        checkThreshold(
          { steps: {}, premiereAggregate: { all: { p95: { median: p95 } } } },
          threshold,
        );
      expect(at(89.9)).toMatchObject({ limit: 90, met: true });
      expect(at(90)?.met).toBe(false);
      // The typical steps don't count for a premiere threshold.
      expect(checkThreshold(baseline, threshold)?.met).toBe(false);
    });

    it('can protect the 201s or the 409s on their own', () => {
      expect(
        thresholdFromBaseline(
          { scenario: 'premiere', endpoint: 'POST /bookings', status: 409 },
          premiereBaseline,
        ),
      ).toMatchObject({ status: '409', baselineMedianP95: 90, tolerance: 9 });
    });

    it('computes the premiere medians of a report written before premiereAggregate', () => {
      const old = {
        steps: {},
        premiere: runs.map(({ created, taken }) => ({ created, taken })),
      };
      expect(
        thresholdFromBaseline(
          { scenario: 'premiere', endpoint: 'POST /bookings', status: '201' },
          old,
        ),
      ).toMatchObject({ baselineMedianP95: 120 });
      expect(() =>
        thresholdFromBaseline(
          { scenario: 'premiere', endpoint: 'POST /bookings' },
          old,
        ),
      ).toThrow(/write it again from its run folder/);
    });

    it('rejects another endpoint, scenario or status', () => {
      expect(() =>
        thresholdFromBaseline(
          { scenario: 'premiere', endpoint: 'GET /movies' },
          premiereBaseline,
        ),
      ).toThrow(/only "POST \/bookings"/);
      expect(() =>
        thresholdFromBaseline(
          { scenario: 'peak', endpoint: 'GET /movies' },
          baseline,
        ),
      ).toThrow(/scenario must be/);
      expect(() =>
        thresholdFromBaseline(
          { scenario: 'premiere', endpoint: 'POST /bookings', status: 500 },
          premiereBaseline,
        ),
      ).toThrow(/status must be/);
    });
  });
});

describe('buildReport', () => {
  /** @type {string | undefined} */
  let dir;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  /**
   * A written report.md with runs of spaces collapsed: Prettier pads the
   * table cells to the column width.
   *
   * @param {string} path
   */
  function readMarkdown(path) {
    return readFileSync(path, 'utf8').replaceAll(/ {2,}/g, ' ');
  }

  /** @param {Record<string, unknown>} [extra] */
  function runFolder(extra = {}) {
    dir = mkdtempSync(join(tmpdir(), 'perf-report-'));
    for (const name of [
      'typical-r1-50.json',
      'typical-r2-50.json',
      'typical-r3-50.json',
      'premiere.json',
    ]) {
      writeFileSync(
        join(dir, name),
        readFileSync(new URL(name, FIXTURES), 'utf8'),
      );
    }
    const run = (/** @type {number} */ i) => ({
      label: `typical, repeat ${String(i)}, 50 VUs`,
      kind: 'typical',
      vus: 50,
      file: `typical-r${String(i)}-50.json`,
      cpuBefore: 0.05,
      cpuDuring: { avg: 0.4, max: 0.6 },
      k6Exit: 0,
    });
    writeFileSync(
      join(dir, 'meta.json'),
      JSON.stringify({
        kind: 'load',
        command: 'npm run perf:load',
        startedAt: 'start',
        finishedAt: 'end',
        version: 'abc1234',
        warmupSeconds: 30,
        measureSeconds: SECONDS,
        premieres: 5,
        environment: {
          machine: { cpu: 'CPU', cores: 8, memoryGb: 16, os: 'Linux' },
          node: 'v26.0.0',
          postgres: '18.1',
          k6: 'k6 v1.8.3',
          poolMax: 10,
        },
        runs: [
          run(1),
          run(2),
          run(3),
          {
            label: 'premiere, run 1',
            kind: 'premiere',
            vus: 100,
            file: 'premiere.json',
            k6Exit: 0,
          },
        ],
        ...extra,
      }),
    );
    return dir;
  }

  it('writes the medians, targets, premiere and environment; the 2 % premiere breaks the run', async () => {
    const folder = runFolder();
    const out = join(folder, 'report');
    const result = await buildReport(folder, out, {
      thresholdFile: join(folder, 'none.json'),
    });
    expect(result.broken).toEqual([
      'premiere, run 1: 2.00 % unexpected statuses',
    ]);
    expect(result.threshold).toBeUndefined();
    const json = JSON.parse(readFileSync(join(out, 'report.json'), 'utf8'));
    expect(json.steps['50']['GET /movies'].p95.median).toBe(100);
    expect(json.top3.tops[0]).toEqual([
      'POST /bookings',
      'GET /showtimes/:id/seats',
      'GET /movies',
    ]);
    const md = readMarkdown(join(out, 'report.md'));
    expect(md).toContain(
      '| `GET /movies` | 20.0 (18.0–22.0) | 100.0 (90.0–120.0) |',
    );
    expect(md).toContain('`/version` = `abc1234`');
    expect(md).toContain('None configured');
    expect(md).toContain(
      '| `201` | 375 (375–375) | 30.0 (30.0–30.0) | 120.0 (120.0–120.0) |',
    );
    expect(json.premiereAggregate.all.p95.median).toBe(110);
    // Written as Prettier formats them, so a direct report.mjs call
    // passes the pre-commit hook.
    for (const name of ['report.md', 'report.json']) {
      const path = join(out, name);
      expect(
        await prettier.check(readFileSync(path, 'utf8'), { filepath: path }),
      ).toBe(true);
    }
  });

  it('checks a configured threshold against a baseline report', async () => {
    const folder = runFolder();
    const baselineOut = join(folder, 'baseline');
    await buildReport(folder, baselineOut, {
      thresholdFile: join(folder, 'none.json'),
    });
    const thresholdFile = join(folder, 'threshold.json');
    writeFileSync(
      thresholdFile,
      JSON.stringify({
        endpoint: 'GET /movies',
        step: 50,
        baseline: join(baselineOut, 'report.json'),
      }),
    );
    const result = await buildReport(folder, join(folder, 'after'), {
      thresholdFile,
    });
    expect(result.threshold).toMatchObject({ limit: 70, p95: 100, met: false });
  });

  it('checks a premiere threshold against a baseline report', async () => {
    const folder = runFolder();
    const baselineOut = join(folder, 'baseline');
    await buildReport(folder, baselineOut, {
      thresholdFile: join(folder, 'none.json'),
    });
    const thresholdFile = join(folder, 'threshold.json');
    writeFileSync(
      thresholdFile,
      JSON.stringify({
        scenario: 'premiere',
        endpoint: 'POST /bookings',
        baseline: join(baselineOut, 'report.json'),
      }),
    );
    const result = await buildReport(folder, join(folder, 'after'), {
      thresholdFile,
    });
    // One premiere run: spread 0, so the tolerance is 10 % of 110.
    expect(result.threshold).toMatchObject({
      scenario: 'premiere',
      baselineMedianP95: 110,
      p95: 110,
      met: false,
    });
    expect(result.threshold?.limit).toBeCloseTo(99);
    const md = readMarkdown(join(folder, 'after', 'report.md'));
    expect(md).toContain(
      '`POST /bookings` (all responses) in the premiere runs: median p95 110.0 must be below 110.0 - 11.0 = 99.0 ms: not met.',
    );
  });

  it('describes only the load generator for the staging control run', async () => {
    const folder = runFolder({
      kind: 'staging',
      environment: {
        machine: { cpu: 'CPU', cores: 8, memoryGb: 16, os: 'Linux' },
        k6: 'k6 v1.8.3',
        // Even if the meta had them, the local stack is not described.
        limits: { app: '1 CPU', postgres: '2 CPU', k6: 'none' },
        poolMax: 10,
        postgresSettings: [{ name: 'work_mem', setting: '4096', unit: 'kB' }],
      },
    });
    await buildReport(folder, join(folder, 'out'), {
      thresholdFile: join(folder, 'none.json'),
    });
    const md = readMarkdown(join(folder, 'out', 'report.md'));
    expect(md).toContain('# Staging control run');
    expect(md).toContain('staging, `/version` = `abc1234`');
    expect(md).toContain('- k6 ran on: CPU (8 logical CPUs), 16 GB RAM, Linux');
    expect(md).toContain('### Host CPU load');
    for (const local of [
      'Docker Compose',
      'same machine',
      'Container limits',
      'DB_POOL_MAX',
      'PostgreSQL settings',
      'Node ',
      'Threshold (FR-10)',
      'Targets at',
    ]) {
      expect(md).not.toContain(local);
    }
  });

  it('counts a k6 error as a broken run', async () => {
    const folder = runFolder();
    const meta = JSON.parse(readFileSync(join(folder, 'meta.json'), 'utf8'));
    meta.runs[0].k6Exit = 107;
    writeFileSync(join(folder, 'meta.json'), JSON.stringify(meta));
    const { broken } = await buildReport(folder, join(folder, 'out'), {
      thresholdFile: join(folder, 'none.json'),
    });
    expect(broken).toContain('typical, repeat 1, 50 VUs: k6 exited with 107');
  });
});
