import { describe, expect, it } from "vitest";
import { amountChange, columnFor, filterCents, layouts, pageMovements, readLayout, signedDecimal, transferEdit } from "./columns";
import { parseMoneyToCents } from "../money";

describe("Ledger layouts", () => {
  it("sends the same two accounts and sign when editing from either ledger", () => {
    const expected = { scope: "A", destination: "B", cents: -1500 };
    expect(transferEdit("A", "B", "OUT", -1500)).toEqual(expected);
    expect(transferEdit("B", "A", "IN", 1500)).toEqual(expected);
    expect(transferEdit("B", "A", "IN", -1500)).toEqual({ ...expected, cents: 1500 });
    expect(transferEdit("A", "A", "OUT", -1500)).toBeNull();
    expect(transferEdit("B", null, "IN", 1500)).toBeNull();
  });
  it("filters absolute cents including pasted ledger currency and rejects invalid filters", () => {
    expect(filterCents(" ($1,234.56) ")).toBe(123456);
    expect(filterCents("-25.01")).toBe(2501);
    expect(filterCents(" ")).toBeNull();
    expect(filterCents("45x")).toBeNaN();
    expect(filterCents("1,2")).toBeNaN();
  });
  it("defaults to simple, preserving only supported preferences", () => {
    expect([null, "legacy", "simple", "accounting", "compact"].map(readLayout))
      .toEqual(["simple", "simple", "simple", "accounting", "compact"]);
  });

  it("places checking deposits and card repayments on the debit side", () => {
    expect(layouts.accounting[columnFor(1550n, "accounting")]).toBe("Debit");
    expect(layouts.accounting[columnFor(-1550n, "accounting")]).toBe("Credit");
    expect(columnFor(-1550n, "compact")).toBe(0);
  });

  it.each(["simple", "accounting"] as const)("infers ordinary types in %s", layout => {
    expect(amountChange("EXPENSE", layout, 0, "$1,234.56")).toEqual({ type: "INCOME", amountStr: "1234.56" });
    expect(amountChange("INCOME", layout, 1, ".50")).toEqual({ type: "EXPENSE", amountStr: "-0.50" });
    expect(amountChange("INCOME", layout, 1, "")?.amountStr).toBe("");
    expect(amountChange("EXPENSE", layout, 0, "-20")).toBeNull();
    expect(amountChange("EXPENSE", layout, 1, "1.234")).toBeNull();
  });

  it("preserves the sign when editing or copying cents instead of parsing display strings", () => {
    for (const cents of ["-1", "-125099", "0", "300"]) {
      expect(parseMoneyToCents(signedDecimal(cents))).toBe(Number(cents));
    }
    expect(signedDecimal("9007199254740993")).toBe("90071992547409.93");
  });

  it.each(["TRANSFER", "ADJUSTMENT"] as const)("preserves %s in either direction", type => {
    expect(amountChange(type, "accounting", 1, "9.50")).toEqual({ type, amountStr: "-9.50" });
    expect(amountChange(type, "compact", 0, "-9.50")).toEqual({ type, amountStr: "-9.50" });
    expect(amountChange(type, "simple", 0, "9.50")).toEqual({ type, amountStr: "9.50" });
  });

  it("switches direction in compact mode", () => {
    expect(amountChange("INCOME", "compact", 0, "-25")?.type).toBe("EXPENSE");
    expect(amountChange("EXPENSE", "compact", 0, "+25")?.type).toBe("INCOME");
  });

  it("includes transfers and adjustments but excludes deleted and opening rows from activity", () => {
    const transfer = { isDeleted: false, isOpeningBalanceEntry: false, amountCents: "-3000", balanceStr: "$81.00", balanceNeg: false };
    const opening = { ...transfer, isOpeningBalanceEntry: true, amountCents: "10000", balanceStr: "$100.00" };
    expect(pageMovements([
      { ...transfer, isDeleted: true, balanceStr: "-" }, transfer,
      { ...transfer, amountCents: "100", balanceStr: "$111.00" },
      { ...transfer, amountCents: "1000", balanceStr: "$110.00" }, opening,
    ])).toEqual({ incoming: 1100n, outgoing: 3000n, net: -1900n, balanceStr: "$81.00", balanceNeg: false });
    expect(pageMovements([opening])).toMatchObject({ incoming: 0n, net: 0n, balanceStr: "$100.00" });
    expect(pageMovements([]).balanceStr).toBe("-");
  });
});
