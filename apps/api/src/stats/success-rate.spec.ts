import { successRate } from '@eventflow/shared';

describe('successRate (stats maths)', () => {
  it('is succeeded / (succeeded + dead)', () => {
    expect(successRate(3, 1)).toBe(0.75);
    expect(successRate(1, 0)).toBe(1);
    expect(successRate(0, 4)).toBe(0);
  });

  it('is null, not NaN, when nothing has finished', () => {
    expect(successRate(0, 0)).toBeNull();
  });
});
