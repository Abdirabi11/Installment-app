

















export const phoneKey = (phone: string): string | null => {
  const d = phone.replace(/[^0-9]/g, '');
  if (d === '') return null;
  if (phone.trim().startsWith('+')) return `+${d}`;
  if (d.startsWith('00')) return `+${d.slice(2)}`;
  if (d.startsWith('90') && d.length === 12) return `+${d}`;
  if (d.startsWith('0') && d.length === 11) return `+90${d.slice(1)}`;
  if (d.length === 10) return `+90${d}`;
  return d;
};
