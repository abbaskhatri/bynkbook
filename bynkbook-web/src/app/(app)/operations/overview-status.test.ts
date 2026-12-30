import { expect, test } from "vitest";
import { overviewNotice, retryOverview } from "./overview-status";

test("retries a transient overview read once", () => {
  for (const error of [new TypeError("offline"), { code: "TIMEOUT" }, { status: 503 }, { status: 408 }]) {
    expect(retryOverview(0, error)).toBe(true);
    expect(retryOverview(1, error)).toBe(false);
  }
  for (const status of [400, 401, 403, 429]) expect(retryOverview(0, { status })).toBe(false);
});

test("distinguishes initial failure, stale results and denied access", () => {
  expect(overviewNotice({}, false).title).toContain("did not load");
  expect(overviewNotice({}, true).message).toContain("outdated");
  for (const status of [401, 403]) expect(overviewNotice({ status }, true).hideSnapshot).toBe(true);
});
