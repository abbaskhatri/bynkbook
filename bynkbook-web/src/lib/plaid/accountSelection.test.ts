import { describe, expect, test } from "vitest";

import {
  missingRequiredPlaidAccount,
  plaidAccountSelectionMatches,
  resolveTargetPlaidAccount,
  splitPlaidAccountsByExistingMapping,
} from "./accountSelection";

describe("Plaid update-mode account retention", () => {
  test("one matching mask cannot satisfy two existing ledgers", () => {
    const required = [{ plaidAccountId: "a", mask: "1111" }, { plaidAccountId: "b", mask: "1111" }];
    expect(missingRequiredPlaidAccount(required, [{ id: "b", mask: "1111" }])).toBe(required[0]);
    const returned = [{ id: "replacement", mask: "1111" }, { id: "a", mask: "1111" }];
    expect(missingRequiredPlaidAccount(required, returned)).toBeUndefined();
    expect(splitPlaidAccountsByExistingMapping(returned, required).existing)
      .toContainEqual({ account: returned[1], mapping: required[0] });
  });

  test("accepts a replacement account id when mask and account identity are unchanged", () => {
    expect(plaidAccountSelectionMatches(
      { plaidAccountId: "old-id", mask: "1751", plaidType: "depository", plaidSubtype: "checking" },
      { id: "new-id", mask: "1751", type: "depository", subtype: "checking" },
    )).toBe(true);
  });

  test("does not treat a different account with the same mask but incompatible type as retained", () => {
    expect(plaidAccountSelectionMatches(
      { plaidAccountId: "old-id", mask: "1751", plaidType: "depository", plaidSubtype: "checking" },
      { id: "new-id", mask: "1751", type: "credit", subtype: "credit card" },
    )).toBe(false);
  });

  test("reports only genuinely omitted preserved accounts", () => {
    const missing = missingRequiredPlaidAccount(
      [
        { plaidAccountId: "old-frisco", mask: "1751", plaidType: "depository", plaidSubtype: "checking", name: "Frisco" },
        { plaidAccountId: "old-led", mask: "3290", plaidType: "depository", plaidSubtype: "checking", name: "LED World" },
      ],
      [
        { id: "new-frisco", mask: "1751", type: "depository", subtype: "checking" },
      ],
    );

    expect(missing?.name).toBe("LED World");
  });

  test("separates accounts BynkBook can reconnect automatically from new unmatched accounts", () => {
    const result = splitPlaidAccountsByExistingMapping(
      [
        { id: "new-frisco", mask: "1751", type: "depository", subtype: "checking" },
        { id: "new-led", mask: "3290", type: "depository", subtype: "checking" },
        { id: "new-savings", mask: "2468", type: "depository", subtype: "savings" },
      ],
      [
        { accountId: "acct-frisco", plaidAccountId: "old-frisco", mask: "1751", plaidType: "depository", plaidSubtype: "checking", name: "Frisco" },
        { accountId: "acct-led", plaidAccountId: "old-led", mask: "3290", plaidType: "depository", plaidSubtype: "checking", name: "LED World" },
      ],
    );

    expect(result.existing.map(({ mapping }) => mapping.accountId)).toEqual(["acct-frisco", "acct-led"]);
    expect(result.unmatched.map((account) => account.id)).toEqual(["new-savings"]);
  });

  test("resolves the target ledger from its remembered mapping after Plaid changes account ids", () => {
    const returnedAccounts = [
      { id: "new-frisco", mask: "1751", type: "depository", subtype: "checking" },
      { id: "new-dallas", mask: "0358", type: "depository", subtype: "checking" },
    ];
    const relatedAccounts = [
      { accountId: "acct-frisco", plaidAccountId: "old-frisco", mask: "1751", plaidType: "depository", plaidSubtype: "checking" },
      { accountId: "acct-dallas", plaidAccountId: "old-dallas", mask: "0358", plaidType: "depository", plaidSubtype: "checking" },
    ];

    const result = resolveTargetPlaidAccount({
      returnedAccounts,
      requiredAccounts: relatedAccounts,
      relatedAccounts,
      targetBynkbookAccountId: "acct-dallas",
      targetMask: "0358",
    });

    expect(result).toMatchObject({ account: { id: "new-dallas" }, certain: true, reason: "existing_mapping" });
  });

  test("keeps the target certain when Plaid also returns an unmatched selected account", () => {
    const returnedAccounts = [
      { id: "new-frisco", mask: "1751", type: "depository", subtype: "checking" },
      { id: "new-dallas", mask: "0358", type: "depository", subtype: "checking" },
      { id: "new-savings", mask: "2468", type: "depository", subtype: "savings" },
    ];
    const relatedAccounts = [
      { accountId: "acct-frisco", plaidAccountId: "old-frisco", mask: "1751", plaidType: "depository", plaidSubtype: "checking" },
      { accountId: "acct-dallas", plaidAccountId: "old-dallas", mask: "0358", plaidType: "depository", plaidSubtype: "checking" },
    ];

    const result = resolveTargetPlaidAccount({
      returnedAccounts,
      requiredAccounts: relatedAccounts,
      relatedAccounts,
      targetBynkbookAccountId: "acct-dallas",
      targetMask: "0358",
    });

    expect(result).toMatchObject({ account: { id: "new-dallas" }, certain: true });
  });

  test("requires review only when the target ledger cannot be identified safely", () => {
    const result = resolveTargetPlaidAccount({
      returnedAccounts: [
        { id: "checking-a", type: "depository", subtype: "checking" },
        { id: "checking-b", type: "depository", subtype: "checking" },
      ],
      requiredAccounts: [],
      relatedAccounts: [],
      targetBynkbookAccountId: "acct-without-bank-identity",
      targetMask: null,
    });

    expect(result).toMatchObject({ account: { id: "checking-a" }, certain: false, reason: "ambiguous" });
  });

  test("identifies a new target ledger when only one returned account has its type", () => {
    const result = resolveTargetPlaidAccount({
      returnedAccounts: [
        { id: "checking", type: "depository", subtype: "checking" },
        { id: "credit", type: "credit", subtype: "credit card" },
      ],
      requiredAccounts: [],
      relatedAccounts: [],
      targetBynkbookAccountId: "acct-credit",
      targetMask: null,
      targetType: "CREDIT_CARD",
    });

    expect(result).toMatchObject({ account: { id: "credit" }, certain: true, reason: "unique_type" });
  });
});
