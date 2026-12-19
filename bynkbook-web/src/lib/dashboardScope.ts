export function dashboardScopeKey(business: string, account: string, range: {mode: string; from: string; to: string}) {
  return "bynkbook.askAi.v2." + JSON.stringify([business, account, range.mode, range.from, range.to]);
}

export function readyForInsights(queries: ReadonlyArray<{
  isSuccess: boolean; isFetching: boolean; isPlaceholderData: boolean; data: unknown;
}>) {
  return queries.length > 0 && queries.every(q => q.isSuccess && !q.isFetching && !q.isPlaceholderData && q.data != null);
}
