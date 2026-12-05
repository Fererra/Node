// Query attribution for `perf:profile` and `perf:explain` (spec 05 FR-4,
// FR-5; ADR-0008). Pure functions, tested in
// scripts/perf/attribution.test.mjs.
//
// A query belongs to the module that owns the first table after FROM,
// INTO, UPDATE or DELETE FROM, by src/shared/db/schema/<module>.ts. A
// transaction-control statement (BEGIN, COMMIT, ROLLBACK, SAVEPOINT, …)
// has no table: it counts for the module of the first other statement of
// its transaction on the same connection, or, if there is none, for the
// "transaction control" bucket.
import { readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';

export const NO_TABLE = 'no table';
export const TRANSACTION_CONTROL = 'transaction control';

/**
 * Table name -> owning module, from the schema files' `pgTable('name'`.
 *
 * @param {Record<string, string>} sources file name -> its text
 */
export function ownersFromSources(sources) {
  /** @type {Record<string, string>} */
  const owners = {};
  for (const [file, text] of Object.entries(sources)) {
    const module = basename(file).replace(/\.[cm]?[jt]s$/, '');
    if (module === 'index') continue;
    for (const match of text.matchAll(/pgTable\(\s*['"]([^'"]+)['"]/g)) {
      if (match[1]) owners[match[1]] = module;
    }
  }
  return owners;
}

/** The owners from src/shared/db/schema/. */
export function tableOwners(dir = 'src/shared/db/schema') {
  /** @type {Record<string, string>} */
  const sources = {};
  for (const file of readdirSync(dir)) {
    if (file.endsWith('.ts'))
      sources[file] = readFileSync(join(dir, file), 'utf8');
  }
  return ownersFromSources(sources);
}

/**
 * The first table after FROM, INTO, UPDATE or DELETE FROM, without
 * quotes or schema; `undefined` if there is none (e.g. `select now()`).
 *
 * @param {string} sql
 */
export function firstTable(sql) {
  const ident = String.raw`(?:"(?:[^"]|"")+"|[A-Za-z_][\w$]*)`;
  const pattern = new RegExp(
    String.raw`\b(?:from|into|update)\s+(${ident}(?:\s*\.\s*${ident})?)`,
    'i',
  );
  const match = pattern.exec(sql.replace(/--[^\n]*/g, ' '));
  if (!match?.[1]) return undefined;
  const parts = match[1].split(/\s*\.\s*/);
  const last = parts[parts.length - 1] ?? '';
  return last.startsWith('"')
    ? last.slice(1, -1).replaceAll('""', '"')
    : last.toLowerCase();
}

/**
 * The transaction-control keyword of `sql`, or `undefined` if it is not
 * one: BEGIN (also START TRANSACTION), COMMIT (also END), ROLLBACK (also
 * ABORT and ROLLBACK TO SAVEPOINT), SAVEPOINT, RELEASE.
 *
 * @param {string} sql
 * @returns {'BEGIN' | 'COMMIT' | 'ROLLBACK' | 'SAVEPOINT' | 'RELEASE' | undefined}
 */
export function transactionControl(sql) {
  const word = /^\s*([A-Za-z]+)(?:\s+([A-Za-z]+))?/.exec(sql);
  const first = word?.[1]?.toUpperCase();
  switch (first) {
    case 'BEGIN':
      return 'BEGIN';
    case 'START':
      return word?.[2]?.toUpperCase() === 'TRANSACTION' ? 'BEGIN' : undefined;
    case 'COMMIT':
    case 'END':
      return 'COMMIT';
    case 'ROLLBACK':
    case 'ABORT':
      return 'ROLLBACK';
    case 'SAVEPOINT':
      return 'SAVEPOINT';
    case 'RELEASE':
      return 'RELEASE';
    default:
      return undefined;
  }
}

/** Opens a transaction: BEGIN; closes one: COMMIT or a plain ROLLBACK. */
const opens = (/** @type {string} */ sql) =>
  transactionControl(sql) === 'BEGIN';
const closes = (/** @type {string} */ sql) => {
  const control = transactionControl(sql);
  return (
    control === 'COMMIT' || (control === 'ROLLBACK' && !/\bto\b/i.test(sql))
  );
};

/**
 * @typedef {{ c: number, n: number, d: number, q: string }} QueryRecord
 * @typedef {QueryRecord & { module: string, table?: string, control?: string }} Attributed
 */

/**
 * Attributes each query to a module (see the top of this file). Records
 * are grouped by connection and kept in their original order (`n`).
 *
 * @param {QueryRecord[]} records
 * @param {Record<string, string>} owners
 * @returns {Attributed[]}
 */
export function attribute(records, owners) {
  /** @type {Map<number, QueryRecord[]>} */
  const byConnection = new Map();
  for (const r of [...records].sort((a, b) => a.n - b.n)) {
    const list = byConnection.get(r.c) ?? [];
    list.push(r);
    byConnection.set(r.c, list);
  }

  /** @type {Attributed[]} */
  const out = [];
  for (const list of byConnection.values()) {
    /** @type {{ owner?: string, control: QueryRecord[] } | undefined} */
    let transaction;
    const settle = () => {
      if (!transaction) return;
      for (const r of transaction.control) {
        out.push({
          ...r,
          module: transaction.owner ?? TRANSACTION_CONTROL,
          control: transactionControl(r.q) ?? 'BEGIN',
        });
      }
      transaction = undefined;
    };
    for (const r of list) {
      const control = transactionControl(r.q ?? '');
      if (control) {
        if (opens(r.q)) {
          settle();
          transaction = { control: [r] };
        } else if (transaction) {
          transaction.control.push(r);
          if (closes(r.q)) settle();
        } else {
          out.push({ ...r, module: TRANSACTION_CONTROL, control });
        }
        continue;
      }
      const table = firstTable(r.q ?? '');
      const module =
        table === undefined
          ? NO_TABLE
          : (owners[table] ?? `unknown table ${table}`);
      if (transaction && transaction.owner === undefined)
        transaction.owner = module;
      out.push({ ...r, module, ...(table ? { table } : {}) });
    }
    settle();
  }
  return out.sort((a, b) => a.n - b.n);
}

/**
 * Database time per module: statements, the other transaction control,
 * and COMMIT on its own line (FR-4).
 *
 * @param {Attributed[]} attributed
 */
export function databaseTime(attributed) {
  /** @type {Record<string, { queries: number, queryMs: number, controlMs: number, commitMs: number, commits: number }>} */
  const out = {};
  for (const r of attributed) {
    const m = (out[r.module] ??= {
      queries: 0,
      queryMs: 0,
      controlMs: 0,
      commitMs: 0,
      commits: 0,
    });
    if (r.control === 'COMMIT') {
      m.commitMs += r.d;
      m.commits += 1;
    } else if (r.control) {
      m.controlMs += r.d;
    } else {
      m.queries += 1;
      m.queryMs += r.d;
    }
  }
  return out;
}

/**
 * The workspace packages (spec 05 FR-8) and the module they count for:
 * the bookings library is the `bookings` module, and the kernel is the
 * former `src/shared/kernel`, so the baseline and later profiles group
 * the same code the same way.
 */
const PACKAGE_MODULES = new Map([
  ['bookings', 'bookings'],
  ['kernel', 'shared'],
]);

/**
 * The module of a CPU profile frame, by its file path: a module under
 * dist/modules/<module>/ (or src/modules/), a workspace package under
 * packages/<name>/ (or node_modules/@cinema/<name>/), `app`, `shared`,
 * an npm package, Node internals, or a V8 pseudo-frame like
 * `(garbage collector)`.
 *
 * @param {string} url
 * @param {string} functionName
 */
export function moduleOfFrame(url, functionName) {
  if (!url) return functionName.startsWith('(') ? functionName : '(native)';
  const path = url.replace(/^file:\/\//, '');
  const own = /\/(?:dist|src)\/(modules)\/([^/]+)\//.exec(path);
  if (own?.[2]) return own[2];
  const workspace = /\/(?:packages|node_modules\/@cinema)\/([^/]+)\//.exec(
    path,
  );
  const packageModule = workspace?.[1] && PACKAGE_MODULES.get(workspace[1]);
  if (packageModule) return packageModule;
  const area = /\/(?:dist|src)\/(app|shared)\//.exec(path);
  if (area?.[1]) return area[1];
  const pkg = /\/node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(path);
  if (pkg?.[1]) return `npm: ${pkg[1]}`;
  if (path.startsWith('node:')) return 'node internals';
  if (path.includes('/perf/')) return 'perf preload';
  return 'other';
}
