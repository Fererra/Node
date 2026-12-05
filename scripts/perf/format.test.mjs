import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as prettier from 'prettier';
import { afterEach, describe, expect, it } from 'vitest';
import { formatFor, writeFormatted } from './format.mjs';

describe('writeFormatted', () => {
  /** @type {string | undefined} */
  let dir;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it.each([
    ['report.md', '# Report\n\n| a | b |\n| - | - |\n| long value | x |\n'],
    ['report.json', `${JSON.stringify({ p95: [1, 2, 3] }, null, 2)}\n`],
  ])(
    'writes %s so that prettier --check passes, outside the repository too',
    async (name, text) => {
      dir = mkdtempSync(join(tmpdir(), 'perf-format-'));
      const path = join(dir, name);
      expect(await prettier.check(text, { filepath: path })).toBe(false);

      await writeFormatted(path, text);

      const written = readFileSync(path, 'utf8');
      expect(await prettier.check(written, { filepath: path })).toBe(true);
      expect(written).toBe(await formatFor(path, text));
    },
  );

  it('keeps the data of a JSON file', async () => {
    const data = { steps: { 50: { p95: { median: 23.5 } } }, list: [1, 2] };
    const text = await formatFor('report.json', JSON.stringify(data));
    expect(JSON.parse(text)).toEqual(data);
  });
});
