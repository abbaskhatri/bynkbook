function statusOf(error: unknown) {
  return Number((error as { status?: number } | null)?.status || 0);
}

export function retryOverview(attempt: number, error: unknown) {
  const status = statusOf(error);
  return attempt === 0 && (status === 408 || status >= 500 ||
    (!status && (error instanceof TypeError || (error as { code?: string })?.code === "TIMEOUT")));
}

export function overviewNotice(error: unknown, cached: boolean) {
  const status = statusOf(error);
  if (status === 401 || status === 403) return {
    title: "Financial operations unavailable",
    message: status === 401 ? "Sign in again to view this overview." : "Check your access to this business.",
    hideSnapshot: true,
  };
  return {
    title: cached ? "Overview refresh failed" : "Financial operations did not load",
    message: (cached ? "Showing the last successful overview. Figures may be outdated. " : "") +
      "Retry reloads the overview without requesting another bank sync.",
    hideSnapshot: false,
  };
}
