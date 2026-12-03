// The pure parts of `perf:explain` (spec 05 FR-5, AC-4; ADR-0008): which
// captured queries are replayed, and what a plan says about indexes.
// Tested in scripts/perf/explain-lib.test.mjs.
import { transactionControl } from './attribution.mjs';

/** A sequential scan that discards at least this many rows is a finding. */
export const SEQ_SCAN_REMOVED_ROWS = 1000;

/**
 * The app's queries of the capture visit, in their original order,
 * without the visit's own transaction control (BEGIN, COMMIT, ROLLBACK,
 * SAVEPOINT, …), so the replay stays inside its own transaction. Only
 * records after the last mark and from pooled clients (the app, not the
 * migration runners) count.
 *
 * @param {any[]} records the preload's NDJSON records, in file order
 * @returns {{ n: number, q: string, v: unknown[], skipped: string[] }}[]}
 */
export function replayQueries(records) {
  const markIndex = records.findLastIndex((r) => r.t === 'mark');
  const after = records
    .slice(markIndex + 1)
    .filter((r) => r.t === 'q' && r.p)
    .sort((a, b) => a.n - b.n);
  /** @type {{ n: number, q: string, v: unknown[], skipped: string[] }[]} */
  const out = [];
  /** @type {string[]} */
  let skipped = [];
  for (const r of after) {
    if (transactionControl(r.q ?? '')) {
      skipped.push(r.q);
      continue;
    }
    out.push({ n: r.n, q: r.q, v: r.v ?? [], skipped });
    skipped = [];
  }
  return out;
}

/**
 * Every node of an `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` plan, with
 * estimated against actual rows (actual = rows per loop × loops).
 *
 * @param {any} plan the `Plan` object
 */
export function planNodes(plan) {
  /** @type {{ depth: number, type: string, relation?: string, index?: string, estimated: number, actual: number, loops: number, timeMs: number, filter?: string, removed: number, hit: number, read: number }[]} */
  const out = [];
  const walk = (/** @type {any} */ node, /** @type {number} */ depth) => {
    const loops = node['Actual Loops'] ?? 1;
    out.push({
      depth,
      type: node['Node Type'],
      ...(node['Relation Name'] ? { relation: node['Relation Name'] } : {}),
      ...(node['Index Name'] ? { index: node['Index Name'] } : {}),
      estimated: node['Plan Rows'] ?? 0,
      actual: (node['Actual Rows'] ?? 0) * loops,
      loops,
      timeMs: (node['Actual Total Time'] ?? 0) * loops,
      ...(node.Filter || node['Index Cond'] || node['Recheck Cond']
        ? { filter: node.Filter ?? node['Index Cond'] ?? node['Recheck Cond'] }
        : {}),
      removed: (node['Rows Removed by Filter'] ?? 0) * loops,
      hit: node['Shared Hit Blocks'] ?? 0,
      read: node['Shared Read Blocks'] ?? 0,
    });
    for (const child of node.Plans ?? []) walk(child, depth + 1);
  };
  walk(plan, 0);
  return out;
}

/**
 * Indexes used by the plans, indexes never used, and sequential scans
 * that discard many rows (candidates for a missing index).
 *
 * @param {ReturnType<typeof planNodes>[]} plans
 * @param {{ table: string, index: string }[]} allIndexes
 */
export function indexFindings(plans, allIndexes) {
  /** @type {Map<string, number>} */
  const used = new Map();
  /** @type {{ query: number, relation: string, filter: string, removed: number, actual: number }[]} */
  const missing = [];
  plans.forEach((nodes, i) => {
    for (const node of nodes) {
      if (node.index) used.set(node.index, (used.get(node.index) ?? 0) + 1);
      if (node.type === 'Seq Scan' && node.removed >= SEQ_SCAN_REMOVED_ROWS) {
        missing.push({
          query: i + 1,
          relation: node.relation ?? '?',
          filter: node.filter ?? '',
          removed: node.removed,
          actual: node.actual,
        });
      }
    }
  });
  const unused = allIndexes.filter((x) => !used.has(x.index));
  return { used, unused, missing };
}
