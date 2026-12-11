import { expect, test, vi } from "vitest";
import { apiFetch } from "./client";
import { getChunkedMatchGroupPlacementSummary } from "./match-groups";

vi.mock("./client", () => ({ apiFetch: vi.fn() }));

test("pairs bank and ledger pages without losing overflow IDs", async () => {
  const bankTransactionIds = ["bank"];
  const entryIds = Array.from({ length: 501 }, (_, i) => String(i));
  vi.mocked(apiFetch).mockResolvedValue({ activeBankLinks: [], activeEntryLinks: [], partial: false });

  await getChunkedMatchGroupPlacementSummary({ businessId: "business", accountId: "account", bankTransactionIds, entryIds });

  const bodies = vi.mocked(apiFetch).mock.calls.map(([, options]) => JSON.parse(String(options?.body)));
  expect(bodies).toEqual([
    { bankTransactionIds, entryIds: entryIds.slice(0, 500) },
    { bankTransactionIds: [], entryIds: ["500"] },
  ]);
});
