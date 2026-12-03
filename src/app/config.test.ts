import { describe, expect, it } from 'vitest';
import { loadConfig, parseStorage } from './config.js';

describe('STORAGE', () => {
  it('defaults to postgres', () => {
    expect(loadConfig({}).storage).toBe('postgres');
    expect(parseStorage('')).toBe('postgres');
  });

  it.each(['memory', 'postgres'] as const)('accepts %s', (value) => {
    expect(parseStorage(value)).toBe(value);
  });

  it('rejects anything else', () => {
    expect(() => parseStorage('mysql')).toThrow(/STORAGE must be/);
  });
});

describe('HOST and PORT', () => {
  it('default to 127.0.0.1:3000', () => {
    expect(loadConfig({})).toMatchObject({ host: '127.0.0.1', port: 3000 });
    expect(loadConfig({ HOST: '', PORT: '' })).toMatchObject({
      host: '127.0.0.1',
      port: 3000,
    });
  });

  it('come from the environment (Render sets PORT)', () => {
    expect(loadConfig({ HOST: '0.0.0.0', PORT: '10000' })).toMatchObject({
      host: '0.0.0.0',
      port: 10000,
    });
  });

  it.each(['abc', '-1', '3.5', '65536'])('rejects PORT=%s', (value) => {
    expect(() => loadConfig({ PORT: value })).toThrow(/PORT must be/);
  });
});

describe('DATA_MIGRATION_BATCH_SIZE', () => {
  it('defaults to 500', () => {
    expect(loadConfig({}).dataMigrationBatchSize).toBe(500);
    expect(
      loadConfig({ DATA_MIGRATION_BATCH_SIZE: '' }).dataMigrationBatchSize,
    ).toBe(500);
  });

  it('comes from the environment', () => {
    expect(
      loadConfig({ DATA_MIGRATION_BATCH_SIZE: '2' }).dataMigrationBatchSize,
    ).toBe(2);
  });

  it.each(['0', 'x', '1e3'])('rejects %s', (value) => {
    expect(() => loadConfig({ DATA_MIGRATION_BATCH_SIZE: value })).toThrow(
      /DATA_MIGRATION_BATCH_SIZE must be/,
    );
  });
});

describe('DB_POOL_MAX', () => {
  it('defaults to 10, the pool size before it was configurable', () => {
    expect(loadConfig({}).dbPoolMax).toBe(10);
    expect(loadConfig({ DB_POOL_MAX: '' }).dbPoolMax).toBe(10);
  });

  it('comes from the environment', () => {
    expect(loadConfig({ DB_POOL_MAX: '25' }).dbPoolMax).toBe(25);
  });

  it.each(['0', '-1', 'x', '2.5', '1001'])('rejects %s', (value) => {
    expect(() => loadConfig({ DB_POOL_MAX: value })).toThrow(
      /DB_POOL_MAX must be/,
    );
  });
});

describe('GIT_SHA', () => {
  it('is "unknown" when unset or empty', () => {
    expect(loadConfig({}).gitSha).toBe('unknown');
    expect(loadConfig({ GIT_SHA: '' }).gitSha).toBe('unknown');
    expect(loadConfig({ GIT_SHA: 'abc1234' }).gitSha).toBe('abc1234');
  });
});
