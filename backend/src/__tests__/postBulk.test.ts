import { describe, expect, it } from 'vitest';
import { BULK_POST_MAX, parseBulkIds } from '../services/postBulk';

describe('parseBulkIds', () => {
  it('trims, drops non-strings and duplicates', () => {
    expect(parseBulkIds({ ids: [' a ', 'b', 'a', 3, null, ''] })).toEqual({ ids: ['a', 'b'] });
  });
  it('rejects a missing, empty or oversized list', () => {
    expect(parseBulkIds({})).toHaveProperty('error');
    expect(parseBulkIds(null)).toHaveProperty('error');
    expect(parseBulkIds({ ids: [] })).toHaveProperty('error');
    expect(parseBulkIds({ ids: Array.from({ length: BULK_POST_MAX + 1 }, (_, i) => `id${i}`) })).toHaveProperty('error');
  });
  it('ignores absurdly long ids', () => {
    expect(parseBulkIds({ ids: ['x'.repeat(65)] })).toHaveProperty('error');
  });
});
