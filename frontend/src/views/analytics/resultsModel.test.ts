import { describe, expect, it } from 'vitest';
import { acceptanceVerdict, nonZero, share, windowTotals } from './resultsModel';

describe('resultsModel', () => {
  it('keeps only non-empty slices, biggest first', () => {
    expect(nonZero([{ name: 'a', value: 1 }, { name: 'b', value: 0 }, { name: 'c', value: 5 }]).map((x) => x.name)).toEqual(['c', 'a']);
    expect(nonZero(undefined)).toEqual([]);
  });

  it('totals the trend window', () => {
    expect(windowTotals([{ date: '', label: '', sent: 3, accepted: 1 }, { date: '', label: '', sent: 2, accepted: 2 }])).toEqual({ sent: 5, accepted: 3 });
  });

  it('explains the acceptance rate in plain words', () => {
    expect(acceptanceVerdict(0, 0)).toMatch(/first invites/);
    expect(acceptanceVerdict(50, 10)).toMatch(/Too early/);
    expect(acceptanceVerdict(45, 100)).toMatch(/Excellent/);
    expect(acceptanceVerdict(28, 100)).toMatch(/Healthy/);
    expect(acceptanceVerdict(18, 100)).toMatch(/bit low/);
    expect(acceptanceVerdict(5, 100)).toMatch(/^Low/);
  });

  it('computes bar shares safely', () => {
    expect(share(1, 4)).toBe(25);
    expect(share(1, 0)).toBe(0);
  });
});
