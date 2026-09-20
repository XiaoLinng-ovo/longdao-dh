import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  MoneyError,
  addMinorUnits,
  compareMinorUnits,
  divideMinorUnits,
  formatMinorUnits,
  fromMinorUnits,
  majorUnitsToMinor,
  minorUnitsToMajorNumber,
  multiplyMinorUnits,
  netAmount,
  percentageFromMinorUnits,
  ratioFromMinorUnits,
  refundRate,
  refundRateFromMinorUnits,
  roundMoney,
  subtractMinorUnits,
  sumMinorUnits,
  toMinorUnits,
  toMinorUnitsExact,
  tryMajorUnitsToMinor,
} from '../apps/server/src/modules/money.ts';

test('majorUnitsToMinor and formatMinorUnits round-trip exactly', () => {
  assert.equal(majorUnitsToMinor('0.00'), 0n);
  assert.equal(majorUnitsToMinor('0.01'), 1n);
  assert.equal(majorUnitsToMinor('12.34'), 1234n);
  assert.equal(majorUnitsToMinor('0.1'), 10n);
  assert.equal(majorUnitsToMinor('0.2'), 20n);
  assert.equal(majorUnitsToMinor('1.005'), 101n);
  assert.equal(majorUnitsToMinor('-12.34', { allowNegative: true }), -1234n);
  assert.equal(formatMinorUnits(1234n), '12.34');
  assert.equal(formatMinorUnits(1n), '0.01');
  assert.equal(formatMinorUnits(-1234n), '-12.34');
});

test('0.1 + 0.2 is represented as exact minor units', () => {
  const total = addMinorUnits(majorUnitsToMinor('0.1'), majorUnitsToMinor('0.2'));
  assert.equal(total, 30n);
  assert.equal(formatMinorUnits(total), '0.30');
  assert.equal(minorUnitsToMajorNumber(total), 0.3);
});

test('money helpers reject invalid decimal and unsafe minor integer input', () => {
  assert.throws(() => majorUnitsToMinor('abc'), (error: unknown) => error instanceof MoneyError && error.code === 'MONEY_INVALID');
  assert.throws(() => majorUnitsToMinor(Number.NaN), MoneyError);
  assert.throws(() => majorUnitsToMinor(Number.POSITIVE_INFINITY), MoneyError);
  assert.throws(() => majorUnitsToMinor('-1'), (error: unknown) => error instanceof MoneyError && error.code === 'MONEY_NEGATIVE_NOT_ALLOWED');
  assert.throws(() => toMinorUnits(Number.MAX_SAFE_INTEGER), (error: unknown) => error instanceof MoneyError && error.code === 'MONEY_UNSAFE_INTEGER');
});

test('large amounts remain exact beyond Number safe integer in minor units', () => {
  const amount = majorUnitsToMinor('100000000000000.01');
  assert.equal(amount, 10_000_000_000_000_001n);
  assert.equal(amount > BigInt(Number.MAX_SAFE_INTEGER), true);
  assert.equal(formatMinorUnits(amount), '100000000000000.01');
  assert.throws(() => minorUnitsToMajorNumber(amount), (error: unknown) => error instanceof MoneyError && error.code === 'MONEY_UNSAFE_INTEGER');
});

test('minor unit arithmetic, comparison and scaling are exact', () => {
  assert.equal(sumMinorUnits([100n, 200n, 300n]), 600n);
  assert.equal(addMinorUnits(100n, 200n, 300n), 600n);
  assert.equal(subtractMinorUnits(1000n, 250n), 750n);
  assert.equal(compareMinorUnits(100n, 100n), 0);
  assert.equal(compareMinorUnits(99n, 100n), -1);
  assert.equal(compareMinorUnits(101n, 100n), 1);
  assert.equal(multiplyMinorUnits(1000n, '1.5'), 1500n);
  assert.equal(multiplyMinorUnits(101n, '0.5'), 51n);
  assert.equal(divideMinorUnits(1000n, 3), 333n);
  assert.equal(divideMinorUnits(1000n, '0.5'), 2000n);
  assert.equal(multiplyMinorUnits(1000n, '1e2'), 100000n);
  assert.equal(divideMinorUnits(100000n, '1e2'), 1000n);
  assert.equal(divideMinorUnits(1000n, '-2'), -500n);
  assert.throws(() => divideMinorUnits(1000n, 0), (error: unknown) => error instanceof MoneyError && error.code === 'MONEY_DIVISION_BY_ZERO');
});

test('netAmount clamps refunded orders at zero using exact minor units', () => {
  assert.equal(netAmount(1000, 250), 750);
  assert.equal(netAmount(0.3, 0.1), 0.2);
  assert.equal(netAmount(100, 150), 0);
  assert.equal(netAmount(500, 0), 500);
});

test('refund rates and ratios are calculated from exact minor units', () => {
  assert.equal(refundRate(25, 100), 25);
  assert.equal(refundRate(100, 0), 0);
  assert.equal(refundRateFromMinorUnits(2_500n, 10_000n), 25);
  assert.equal(refundRateFromMinorUnits(1_000n, 30_000n), 3.33);
  assert.equal(percentageFromMinorUnits(333n, 1_000n), 33.3);
  assert.equal(ratioFromMinorUnits(2_400n, 1_000n), 2.4);
  assert.equal(ratioFromMinorUnits(2_400n, 0n), 0);
});

test('legacy number helpers preserve behavior and precision guards', () => {
  assert.equal(roundMoney(12.345), 12.35);
  assert.equal(roundMoney(12.344), 12.34);
  assert.equal(roundMoney(Number.NaN), 0);
  assert.equal(toMinorUnits(12.34), 1234);
  assert.equal(fromMinorUnits(1234), 12.34);
  assert.equal(toMinorUnitsExact('1e2'), 10_000n);
  assert.equal(tryMajorUnitsToMinor('bad', 77n), 77n);
  assert.equal(tryMajorUnitsToMinor('-1', 88n), -100n);
});
