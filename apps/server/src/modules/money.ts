/**
 * 金额权威工具。
 *
 * 应用层统一使用“最小货币单位整数”（人民币为分，bigint）：
 * - 主单位（元）与最小单位（分）之间做十进制精确换算；
 * - 加减乘除、求和、比较均基于最小单位整数；
 * - 输出 number 前检查 JS 安全整数，超大金额使用字符串格式化。
 *
 * 数据库列仍为 numeric(18,2)，只在数据库/API 边界转换。
 */

export type MoneyMinor = bigint;
export type MoneyDecimal = number | string;
export type ParseMoneyOptions = { field?: string; allowNegative?: boolean };

export class MoneyError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'MoneyError';
    this.code = code;
  }
}

type ParsedDecimal = { coefficient: bigint; scale: number };

const DECIMAL_PATTERN = /^([+-]?)(\d+)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/;
const INTEGER_PATTERN = /^[+-]?\d+$/;
const MAX_EXPONENT = 100;
const MAX_DECIMAL_DIGITS = 4096;
const MAX_ROUNDING_DIGITS = 12;

export const MINOR_UNIT_SCALE = 2;
export const MINOR_UNIT_FACTOR = 10n ** BigInt(MINOR_UNIT_SCALE);

function invalid(field: string, value: unknown): never {
  throw new MoneyError('MONEY_INVALID', `${field} must be a finite decimal value: ${String(value)}`);
}

function assertNegativeAllowed(value: bigint, field: string, allowNegative: boolean): void {
  if (!allowNegative && value < 0n) {
    throw new MoneyError('MONEY_NEGATIVE_NOT_ALLOWED', `${field} must not be negative`);
  }
}

function parseDecimal(value: MoneyDecimal, field: string): ParsedDecimal {
  if (typeof value !== 'number' && typeof value !== 'string') invalid(field, value);
  if (typeof value === 'number' && !Number.isFinite(value)) invalid(field, value);

  let raw = typeof value === 'number' ? String(value) : value.trim();
  if (!raw) invalid(field, value);
  if (/^[+-]?\.\d/.test(raw)) raw = raw.replace('.', '0.');

  const match = DECIMAL_PATTERN.exec(raw);
  if (!match) invalid(field, value);

  const exponent = Number(match[4] ?? 0);
  if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > MAX_EXPONENT) invalid(field, value);

  const fraction = match[3] ?? '';
  if (match[2].length + fraction.length > MAX_DECIMAL_DIGITS) invalid(field, value);
  const digits = `${match[2]}${fraction}`.replace(/^0+(?=\d)/, '') || '0';
  const sign = match[1] === '-' ? -1n : 1n;
  let coefficient = BigInt(digits) * sign;
  let scale = fraction.length - exponent;
  // 规范化正指数，确保后续乘法/除法的分母指数始终非负。
  if (scale < 0) {
    coefficient *= 10n ** BigInt(-scale);
    scale = 0;
  }
  return { coefficient, scale };
}

function divideHalfAway(numerator: bigint, denominator: bigint): bigint {
  if (denominator <= 0n) throw new MoneyError('MONEY_DIVISION_BY_ZERO', 'denominator must be positive');
  const negative = numerator < 0n;
  const absolute = negative ? -numerator : numerator;
  let quotient = absolute / denominator;
  if ((absolute % denominator) * 2n >= denominator) quotient += 1n;
  return negative ? -quotient : quotient;
}

function roundDecimalToInteger(value: MoneyDecimal, scale: number, field: string): bigint {
  const parsed = parseDecimal(value, field);
  if (parsed.scale <= scale) return parsed.coefficient * 10n ** BigInt(scale - parsed.scale);
  return divideHalfAway(parsed.coefficient, 10n ** BigInt(parsed.scale - scale));
}

function toSafeNumber(value: bigint, field: string): number {
  const converted = Number(value);
  if (!Number.isSafeInteger(converted) || BigInt(converted) !== value) {
    throw new MoneyError('MONEY_UNSAFE_INTEGER', `${field} exceeds Number.MAX_SAFE_INTEGER`);
  }
  return converted;
}

/** 元 -> 分，允许负数；超过两位小数按四舍五入。 */
export function majorUnitsToMinor(value: MoneyDecimal, options: ParseMoneyOptions = {}): MoneyMinor {
  const field = options.field ?? 'amount';
  const minor = roundDecimalToInteger(value, MINOR_UNIT_SCALE, field);
  assertNegativeAllowed(minor, field, options.allowNegative ?? false);
  return minor;
}

/** 宽容版元 -> 分：非法/空值返回 fallback，用于数据库脏值降级。 */
export function tryMajorUnitsToMinor(value: unknown, fallback: MoneyMinor = 0n): MoneyMinor {
  try {
    if (value === null || value === undefined) return fallback;
    return majorUnitsToMinor(value as MoneyDecimal, { allowNegative: true });
  } catch {
    return fallback;
  }
}

/** 分 -> 分 bigint；number 仅允许安全整数，string 支持超安全范围值。 */
export function parseMinorUnits(value: unknown, options: ParseMoneyOptions = {}): MoneyMinor {
  const field = options.field ?? 'minorAmount';
  let minor: bigint;
  if (typeof value === 'bigint') minor = value;
  else if (typeof value === 'number') {
    if (!Number.isFinite(value) || !Number.isSafeInteger(value)) {
      throw new MoneyError('MONEY_INVALID_MINOR_UNITS', `${field} must be a safe integer number`);
    }
    minor = BigInt(value);
  } else if (typeof value === 'string') {
    const raw = value.trim();
    if (!INTEGER_PATTERN.test(raw)) {
      throw new MoneyError('MONEY_INVALID_MINOR_UNITS', `${field} must be an integer minor-unit string`);
    }
    minor = BigInt(raw);
  } else {
    throw new MoneyError('MONEY_INVALID_MINOR_UNITS', `${field} must be an integer minor-unit value`);
  }
  assertNegativeAllowed(minor, field, options.allowNegative ?? false);
  return minor;
}

export function tryParseMinorUnits(value: unknown, fallback: MoneyMinor = 0n, options: ParseMoneyOptions = {}): MoneyMinor {
  try {
    return parseMinorUnits(value, options);
  } catch {
    return fallback;
  }
}

/** 分 -> 主单位字符串，例如 1234n -> "12.34"，不做 number 转换。 */
export function formatMinorUnits(value: MoneyMinor): string {
  const negative = value < 0n;
  const absolute = negative ? -value : value;
  const digits = absolute.toString().padStart(MINOR_UNIT_SCALE + 1, '0');
  const integer = digits.slice(0, -MINOR_UNIT_SCALE);
  const fraction = digits.slice(-MINOR_UNIT_SCALE);
  return `${negative ? '-' : ''}${integer}.${fraction}`;
}

/** 分 -> number（分），超安全整数显式抛错，绝不静默丢精度。 */
export function minorUnitsToNumber(value: MoneyMinor): number {
  return toSafeNumber(value, 'minor-unit amount');
}

/** 分 -> 元 number；超大金额请使用 formatMinorUnits。 */
export function minorUnitsToMajorNumber(value: MoneyMinor): number {
  return minorUnitsToNumber(value) / Number(MINOR_UNIT_FACTOR);
}

export function addMinorUnits(...values: MoneyMinor[]): MoneyMinor {
  return values.reduce((sum, value) => sum + value, 0n);
}

export function subtractMinorUnits(left: MoneyMinor, right: MoneyMinor): MoneyMinor {
  return left - right;
}

export function sumMinorUnits(values: Iterable<MoneyMinor>): MoneyMinor {
  let total = 0n;
  for (const value of values) total += value;
  return total;
}

export function compareMinorUnits(left: MoneyMinor, right: MoneyMinor): -1 | 0 | 1 {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

/** 金额乘以十进制因子，按分四舍五入。 */
export function multiplyMinorUnits(value: MoneyMinor, factor: MoneyDecimal): MoneyMinor {
  const parsed = parseDecimal(factor, 'factor');
  return divideHalfAway(value * parsed.coefficient, 10n ** BigInt(parsed.scale));
}

/** 金额除以十进制因子，按分四舍五入。 */
export function divideMinorUnits(value: MoneyMinor, divisor: MoneyDecimal): MoneyMinor {
  const parsed = parseDecimal(divisor, 'divisor');
  if (parsed.coefficient === 0n) throw new MoneyError('MONEY_DIVISION_BY_ZERO', 'divisor must not be zero');
  const negativeDivisor = parsed.coefficient < 0n;
  const denominator = negativeDivisor ? -parsed.coefficient : parsed.coefficient;
  const numerator = value * 10n ** BigInt(parsed.scale) * (negativeDivisor ? -1n : 1n);
  return divideHalfAway(numerator, denominator);
}

function assertRoundingDigits(digits: number): void {
  if (!Number.isInteger(digits) || digits < 0 || digits > MAX_ROUNDING_DIGITS) {
    throw new MoneyError('MONEY_INVALID_DIGITS', `digits must be an integer between 0 and ${MAX_ROUNDING_DIGITS}`);
  }
}

function scaledNumber(value: bigint, digits: number): number {
  return Number(value) / 10 ** digits;
}

/** 百分比，输入均为分；返回 11.11 表示 11.11%。 */
export function percentageFromMinorUnits(numerator: MoneyMinor, denominator: MoneyMinor, digits = 2): number {
  if (denominator <= 0n) return 0;
  assertRoundingDigits(digits);
  return scaledNumber(divideHalfAway(numerator * 100n * 10n ** BigInt(digits), denominator), digits);
}

/** 比率，输入均为分；返回 2.399 表示 ROI 2.399。 */
export function ratioFromMinorUnits(numerator: MoneyMinor, denominator: MoneyMinor, digits = 3): number {
  if (denominator <= 0n) return 0;
  assertRoundingDigits(digits);
  return scaledNumber(divideHalfAway(numerator * 10n ** BigInt(digits), denominator), digits);
}

/** 通用十进制四舍五入；金额应优先使用分整数接口。 */
export function roundMoney(value: number, digits = 2): number {
  if (!Number.isFinite(value)) return 0;
  assertRoundingDigits(digits);
  return scaledNumber(roundDecimalToInteger(value, digits, 'value'), digits);
}

/**
 * 旧接口兼容：元 number -> 分 number。
 * 大于安全整数范围会抛 MONEY_UNSAFE_INTEGER，调用方应改用 majorUnitsToMinor。
 */
export function toMinorUnits(amount: number): number {
  if (!Number.isFinite(amount)) return 0;
  return minorUnitsToNumber(majorUnitsToMinor(amount, { allowNegative: true, field: 'amount' }));
}

/** 旧接口兼容：分 number -> 元 number。 */
export function fromMinorUnits(minor: number): number {
  if (!Number.isFinite(minor)) return 0;
  return minorUnitsToMajorNumber(parseMinorUnits(minor, { allowNegative: true, field: 'minorAmount' }));
}

/** 显式允许负数的元 -> 分，用于退款差额等中间值。 */
export function toMinorUnitsExact(amount: MoneyDecimal): MoneyMinor {
  return majorUnitsToMinor(amount, { allowNegative: true });
}

/** 净额 = 订单金额 - 退款金额，最低为 0。 */
export function netMinorUnits(amountMinor: MoneyMinor, refundMinor: MoneyMinor): MoneyMinor {
  return amountMinor > refundMinor ? amountMinor - refundMinor : 0n;
}

export function netAmount(amount: number, refund: number): number {
  return minorUnitsToMajorNumber(netMinorUnits(toMinorUnitsExact(amount), toMinorUnitsExact(refund)));
}

export function refundRateFromMinorUnits(refundMinor: MoneyMinor, grossGmvMinor: MoneyMinor): number {
  if (grossGmvMinor <= 0n || refundMinor <= 0n) return 0;
  return percentageFromMinorUnits(refundMinor, grossGmvMinor, 2);
}

export function refundRate(refundAmount: number, grossGmv: number): number {
  return refundRateFromMinorUnits(toMinorUnitsExact(refundAmount), toMinorUnitsExact(grossGmv));
}
