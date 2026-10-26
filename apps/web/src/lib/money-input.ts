// Parses a user-typed decimal amount into bigint minor units (150050n for
// 1500,50 TL) — the wire format minorUnitsSchema (packages/shared) expects.
// Returns null rather than throwing so a form can turn it into a field error.
//
// Accepted:
//   "1500", "1500.5", "1500.50"   dot as the decimal separator (as before)
//   "1500,5", "1500,50"           comma as the decimal separator (tr-TR)
//   "1.500,50", "1.250.000"…      with a comma decimal, dots are thousands
//                                 separators — only in valid 3-digit groups
// Refused (null), never guessed: "1.250" (thousands or 1.25?), "1,2,3",
// "1.50,00", more than two decimals, signs, spaces inside the number.
export const parseMajorAmountToMinorUnits = (input: string): bigint | null => {
  const trimmed = input.trim();
  let whole: string;
  let fraction: string;

  const dotDecimal = /^(\d+)(?:\.(\d{1,2}))?$/.exec(trimmed);
  const commaDecimal = /^(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d{1,2}))?$/.exec(trimmed);
  if (dotDecimal) {
    whole = dotDecimal[1] ?? '0';
    fraction = dotDecimal[2] ?? '';
  } else if (commaDecimal && (trimmed.includes(',') || trimmed.includes('.'))) {
    // Dots without a comma decimal are only accepted as grouping when the
    // groups are unambiguous thousands AND there is more than one of them
    // ("1.250.000") — a lone "1.250" is refused above rather than guessed.
    if (!trimmed.includes(',') && (trimmed.match(/\./g) ?? []).length < 2) return null;
    whole = (commaDecimal[1] ?? '0').replace(/\./g, '');
    fraction = commaDecimal[2] ?? '';
  } else {
    return null;
  }
  return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
};

// The inverse for pre-filling an input: 150050n → "1500,50" — Turkish
// decimal comma like every displayed amount (no grouping, so it round-trips
// through the parser above).
export const minorUnitsToInputValue = (minor: bigint): string => {
  const whole = minor / 100n;
  const fraction = (minor % 100n).toString().padStart(2, '0');
  return `${whole},${fraction}`;
};
