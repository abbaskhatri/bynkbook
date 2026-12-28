export async function runLimited<T>(tasks: Array<() => Promise<T>>, width = 4) {
  let next = 0;
  const results: PromiseSettledResult<T>[] = [];
  await Promise.all(Array.from({ length: Math.min(width, tasks.length) }, async () => {
    while (next < tasks.length) {
      const i = next++;
      try { results[i] = { status: "fulfilled", value: await tasks[i]() }; }
      catch (reason) { results[i] = { status: "rejected", reason }; }
    }
  }));
  return results;
}

export function queueStatus(count: number, loading: boolean, more: boolean, failed: boolean) {
  if (failed) return "Could not refresh this queue. Results may be incomplete.";
  if (loading && !count) return "Finding entries to reconcile…";
  if (loading || more) return count + " matching entries loaded · " + (loading ? "Updating…" : "More entries available");
  return count ? count + (count === 1 ? " entry to reconcile" : " entries to reconcile") : "No entries need reconciliation for these filters.";
}
