import { expect, it } from "vitest";
import { bankDisplayName, bankSearchText } from "./bankDescription";

it("shows the enriched merchant and keeps statement descriptions searchable", () => {
  const txn = { merchant_name: "Coffee Shop", name: "POS 123", original_description: "DALLAS 678" };
  expect(bankDisplayName(txn)).toBe("Coffee Shop");
  for (const value of Object.values(txn)) expect(bankSearchText(txn)).toContain(value);
  expect(bankDisplayName({ ...txn, merchant_name: " " })).toBe("POS 123");
  expect(bankDisplayName({})).toBe("Bank transaction");
});
