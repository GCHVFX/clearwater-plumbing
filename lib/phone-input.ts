// Phone input formatting for the quote form. No imports, so
// tests/tradepulse-intake.test.mjs can load it with node --test.

/**
 * Formats what the homeowner typed or pasted as (604) 555-0123. A pasted or
 * autofilled +1 number keeps its last ten digits instead of losing the last
 * one to the country code.
 */
export function formatPhoneInput(value: string): string {
  let digits = value.replace(/\D/g, '');
  if (digits.length > 10 && digits.startsWith('1')) digits = digits.slice(1);
  digits = digits.slice(0, 10);
  if (digits.length <= 3) return digits;
  if (digits.length <= 6) return `(${digits.slice(0, 3)}) ${digits.slice(3)}`;
  return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
}
