// PostgreSQL stores microseconds. Prisma exposes Date at millisecond precision.
// Compare the entire represented millisecond and advance even on same-tick edits.
export function entryVersion(previous: Date) {
  const lt = new Date(previous.getTime() + 1);
  return { where: { gte: previous, lt }, next: new Date(Math.max(Date.now(), lt.getTime())) };
}
