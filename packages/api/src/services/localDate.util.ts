import type { LocalDate } from '@alacak-takip/domain';

// Prisma reads/writes @db.Date columns as JS Date objects at UTC midnight;
// the domain layer works in the timezone-free LocalDate value type — §4.2.
export const toLocalDate = (d: Date): LocalDate => ({
  year: d.getUTCFullYear(),
  month: d.getUTCMonth() + 1,
  day: d.getUTCDate(),
});

export const localDateToJsDate = (d: LocalDate): Date => new Date(Date.UTC(d.year, d.month - 1, d.day));
