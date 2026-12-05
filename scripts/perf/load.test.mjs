import { describe, expect, it } from 'vitest';
import { imageTag } from './load.mjs';

describe('imageTag', () => {
  it('is the short SHA on a clean tree', () => {
    expect(imageTag('abc1234', '')).toBe('abc1234');
    expect(imageTag('abc1234', '\n')).toBe('abc1234');
  });

  it('gets -dirty when git status lists changes', () => {
    expect(imageTag('abc1234', ' M src/app/app.ts\n?? new.txt\n')).toBe(
      'abc1234-dirty',
    );
  });
});
