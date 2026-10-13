// §13.1 phone uniqueness (client, 2026-10). The primary phone is unique
// across all customers, compared by this key rather than as typed, so the
// spellings "0532 123 45 67", "+90 532 123 45 67", "0090 532 123 45 67" and
// "5321234567" are one number: "+905321234567".
//
// The database enforces the same rule with a unique index on the SQL
// function customer_phone_key(phone) (migration
// 20261012150000_customer_identity_uniqueness). The two must agree exactly;
// the API's integration suite checks both on one table of inputs.
//
// Rules, first match wins (d = the digits only):
//   no digits                  → null (never unique-checked)
//   written with a leading +   → "+" + d
//   d starts 00 (intl. prefix) → "+" + d without the 00
//   12 digits starting 90      → "+" + d
//   11 digits starting 0       → "+90" + d without the 0
//   10 digits                  → "+90" + d
//   anything else              → d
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
