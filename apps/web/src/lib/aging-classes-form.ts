import { AGING_CLASS_CODES, agingClassProblems, type AgingClass, type AgingClassCode } from '@alacak-takip/shared';

// Sistem Ayarları §20 form: the admin types each class's END day; the
// class starts the day after the previous one ends (the first on day 1) and
// the last is open-ended — so a gap or an overlap cannot even be entered.
// Returns the classes, or the problems (Turkish) when an end day is
// missing, not a whole number, or not after the class's start.
export const buildAgingClasses = (ends: readonly string[]): { classes: AgingClass[]; problems: string[] } => {
  const classes: AgingClass[] = [];
  const problems: string[] = [];
  let start = 1;
  AGING_CLASS_CODES.forEach((code: AgingClassCode, i) => {
    const last = i === AGING_CLASS_CODES.length - 1;
    if (last) {
      classes.push({ code, minDays: start, maxDays: null });
      return;
    }
    const raw = (ends[i] ?? '').trim();
    const n = Number(raw);
    if (raw === '' || !Number.isInteger(n)) {
      problems.push(`${i + 1}. sınıf için bitiş günü girin.`);
      classes.push({ code, minDays: start, maxDays: start });
      start += 1;
      return;
    }
    classes.push({ code, minDays: start, maxDays: n });
    start = n + 1;
  });
  return { classes, problems: problems.length > 0 ? problems : agingClassProblems(classes) };
};

// The form's initial end days from saved classes.
export const agingClassEnds = (classes: readonly AgingClass[]): string[] => classes.map((c) => (c.maxDays === null ? '' : String(c.maxDays)));
