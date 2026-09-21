// Parses a user-typed decimal amount ("1500", "1500.5", "1500.50") into
// bigint minor units (150000n) — the exact inverse of toMajorUnitsString
// (@alacak-takip/shared) and the wire format minorUnitsSchema
// (packages/shared) expects everywhere on this API. Returns null rather
// than throwing so a form can turn that into a field error.
export const parseMajorAmountToMinorUnits = (input: string): bigint | null => {
  const trimmed = input.trim();
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) {
    return null;
  }
  const parts = trimmed.split('.');
  const whole = parts[0] ?? '0';
  const fraction = (parts[1] ?? '').padEnd(2, '0').slice(0, 2);
  return BigInt(whole) * 100n + BigInt(fraction);
};
