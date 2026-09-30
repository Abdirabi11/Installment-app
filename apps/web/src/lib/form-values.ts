// A plain HTML form submits "" for an untouched optional text input, not
// "missing". Left as-is, "" fails the shared schemas' rules for optional
// fields (phoneAlt's min(5), email's format, an ID number's digits) even
// though the user never touched them. Folding '' back to undefined before
// validation lets a form reuse the exact same shared schema instead of a
// second, form-only copy of its rules.
export const blankToUndefined = (values: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(values).map(([k, v]) => [k, v === '' ? undefined : v]));
