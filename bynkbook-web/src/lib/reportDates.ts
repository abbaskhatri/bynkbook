export function yearToDateEnd(year: string, today: string) {
  const month = today.slice(5, 7);
  const lastDay = new Date(Date.UTC(Number(year), Number(month), 0)).getUTCDate();
  return year + "-" + month + "-" + String(Math.min(lastDay, Number(today.slice(8, 10)))).padStart(2, "0");
}
