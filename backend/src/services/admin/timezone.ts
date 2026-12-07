/** True for a timezone the runtime's Intl database accepts (IANA names such as Asia/Kolkata). */
export function isValidTimezone(value: string): boolean {
  if (!value || value.length > 100) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}
