export function normalizeDateOnly(input: unknown): string {
  if (input === undefined || input === null) return "";

  if (input instanceof Date) {
    if (Number.isNaN(input.getTime())) return "";
    return input.toISOString().slice(0, 10);
  }

  const s = String(input).trim();
  if (!s) return "";

  const prefix = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (prefix) {
    const day = prefix[0];
    const parsed = new Date(day + "T00:00:00Z");
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === day ? day : "";
  }

  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return "";
  return d.toISOString().slice(0, 10);
}

export function formatDateOnlyShort(input: unknown): string {
  const ymd = normalizeDateOnly(input);
  const m = ymd.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return "";

  return `${m[2]}/${m[3]}/${m[1].slice(-2)}`;
}

export function localTodayDateOnly(now = new Date()): string {
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 10);
}

export function isFutureDateOnly(input: unknown, today = localTodayDateOnly()): boolean {
  const value = normalizeDateOnly(input);
  const comparison = normalizeDateOnly(today);
  return Boolean(value && comparison && value > comparison);
}
