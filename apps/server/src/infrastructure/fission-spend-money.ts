const scale = 1_000_000_000_000n;

export function spendAmount(value: unknown): bigint {
  if (typeof value !== 'string' || value.trim() !== value || !/^(0|[1-9][0-9]{0,17})(\.[0-9]{1,12})?$/.test(value))
    throw new Error('FISSION_SPEND_AMOUNT_INVALID');
  const [integer, fraction = ''] = value.split('.');
  return BigInt(integer) * scale + BigInt(fraction.padEnd(12,'0'));
}

export function spendAmountText(value: bigint): string {
  if (value < 0n) throw new Error('FISSION_SPEND_AMOUNT_INVALID');
  return String(value / scale) + '.' + String(value % scale).padStart(12,'0');
}

// SQL sums can exceed any individual authorized amount after several real overruns.
export function spendAggregateAmount(value: unknown): bigint {
  if (typeof value !== 'string' || value.trim() !== value || !/^(0|[1-9][0-9]{0,39})(\.[0-9]{1,12})?$/.test(value))
    throw new Error('FISSION_SPEND_AGGREGATE_INVALID');
  const [integer,fraction='']=value.split('.');
  return BigInt(integer)*scale+BigInt(fraction.padEnd(12,'0'));
}
