// Writes the perf scripts' summaries (report, profile and explain;
// .md and .json) formatted by Prettier, so they pass `prettier --check`
// and the pre-commit hook as they are written, wherever they go
// (spec 05 NFR-6).
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as prettier from 'prettier';

/**
 * The repository's Prettier config, resolved from this file rather than
 * from the output folder, which may be outside the repository.
 */
const config = prettier.resolveConfig(fileURLToPath(import.meta.url));

/**
 * `text` formatted as the file type of `path` (by its extension).
 *
 * @param {string} path
 * @param {string} text
 */
export async function formatFor(path, text) {
  return prettier.format(text, { ...(await config), filepath: path });
}

/**
 * Writes `text` to `path`, formatted by Prettier.
 *
 * @param {string} path
 * @param {string} text
 */
export async function writeFormatted(path, text) {
  writeFileSync(path, await formatFor(path, text));
}
