import { QueryClient } from "@tanstack/react-query";
import { expect, test, vi } from "vitest";
import { apiFetch } from "@/lib/api/client";
import { listAccountIssuesForEntryIds } from "./api/issues";
import { runLimited, queueStatus } from "./ledger/workQueue";
import { outstandingChecks, scenario30 } from "./monthReview";
import type { CheckPayment } from "./api/checks";

vi.mock("@/lib/api/client", () => ({ apiFetch: vi.fn() }));

test("paging reuses only fresh issue chunks in this account", async () => {
  const cache = new QueryClient();
  const request = vi.mocked(apiFetch);
  request.mockResolvedValue({ ok: true, issues: [] });
  const ids = Array.from({length: 2000}, (_, i) => String(i + 1));
  const load = (entryIds: string[], accountId = "a") =>
    listAccountIssuesForEntryIds({entryIds, cache, businessId: "b", accountId});
  for (let page = 1; page <= 20; page++) await load(ids.slice(0, page * 100));
  expect(request).toHaveBeenCalledTimes(40);
  await load(ids.slice(0, 50), "other");
  expect(request).toHaveBeenCalledTimes(41);
  await cache.invalidateQueries({queryKey: ["entryIssues", "b", "a"]});
  request.mockRejectedValueOnce(new Error("network"));
  await expect(load(ids.slice(0, 50))).rejects.toThrow("network");
  await load(ids.slice(0, 50));
  expect(request).toHaveBeenCalledTimes(43);
  cache.clear();
});

test("partial delete preserves operation results in order and caps concurrent writes", async () => {
  let live = 0, peak = 0;
  const results = await runLimited(Array.from({length:100}, (_, i) => async () => {
    peak = Math.max(peak, ++live);
    await Promise.resolve();
    live--;
    if (i === 17) throw new Error("conflict");
    return i;
  }));
  expect(peak).toBe(4);
  expect(results[17].status).toBe("rejected");
  expect(results[99]).toEqual({status:"fulfilled", value:99});
});

test("only a settled empty queue can announce completion", () => {
  for (const state of [[true,false,false],[false,true,false],[false,false,true]]) {
    expect(queueStatus(0,state[0],state[1],state[2])).not.toContain("No entries");
  }
  expect(queueStatus(0,false,false,false)).toContain("No entries");
});

test("scenario requires complete consecutive months and handles a leap year", () => {
  const months = ["2024-01","2024-02","2024-03"].map(month => ({month,net_cents:"-9100"}));
  expect(scenario30("2024-04-23","10000",months)).toBe(1000n);
  expect(scenario30("2024-04-23","10000",months.slice(1))).toBeNull();
  expect(scenario30("2024-04-23","10000",months.concat(months))).toBeNull();
});

test("outstanding checks exclude other accounts, cleared checks and incomplete lists", () => {
  const rows = ["OUTSTANDING","CLEARED","VOIDED","DRAFT","OUTSTANDING"].map((status,i) =>
    ({status, account_id:i===4?"other":"a", amount_cents:"1299"} as CheckPayment));
  expect(outstandingChecks(rows,"a",false)).toEqual({count:1,cents:1299n});
  expect(outstandingChecks(rows,"a",true)).toBeNull();
  expect(outstandingChecks(rows,"a")).toBeNull();
});
