export function planningMonth(value: unknown): string | null {
  const month = String(value ?? "").trim();
  return /^[1-9]\d{3}-(?:0[1-9]|1[0-2])$/.test(month) ? month : null;
}

// Keep decimal strings exact for API clients that serialize bigint cents.
export function planningCents(value: unknown): bigint | null {
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && value >= 0 ? BigInt(value) : null;
  }
  if (typeof value !== "string" || !/^\d+$/.test(value.trim())) return null;
  const digits = value.trim().replace(/^0+(?=\d)/, "");
  if (digits.length > 19) return null;
  const cents = BigInt(digits);
  return cents <= 9223372036854775807n ? cents : null;
}
