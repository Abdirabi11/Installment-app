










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
    
    
    
    if (!trimmed.includes(',') && (trimmed.match(/\./g) ?? []).length < 2) return null;
    whole = (commaDecimal[1] ?? '0').replace(/\./g, '');
    fraction = commaDecimal[2] ?? '';
  } else {
    return null;
  }
  return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
};




export const minorUnitsToInputValue = (minor: bigint): string => {
  const whole = minor / 100n;
  const fraction = (minor % 100n).toString().padStart(2, '0');
  return `${whole},${fraction}`;
};
