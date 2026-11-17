import { describe, expect, it } from 'vitest';
import { formatCny } from './format-cny';
describe('formatCny', () => {
  it('uses yuan, wan and yi at explicit boundaries', () => {
    expect(formatCny(0)).toBe('0元');
    expect(formatCny(9999)).toBe('9,999元');
    expect(formatCny(10000)).toBe('1万元');
    expect(formatCny(123456)).toBe('12.35万元');
    expect(formatCny(100000000)).toBe('1亿元');
    expect(formatCny(-10000)).toBe('-1万元');
    expect(formatCny(123456, false)).toBe('123,456元');
  });
  it('never presents missing data as zero', () => {
    for (const value of [null, undefined, NaN, Infinity]) expect(formatCny(value)).toBe('暂无数据');
  });
});
