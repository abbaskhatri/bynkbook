type BankRow = {
  name?: string | null;
  merchant_name?: string | null;
  original_description?: string | null;
  posted_date?: string | null;
  amount_cents?: string | number | bigint | null;
};

export function bankDisplayName(row: BankRow) {
  return row.merchant_name?.trim() || row.name?.trim() || row.original_description?.trim() || "Bank transaction";
}

export function bankSearchText(row: BankRow) {
  return [row.posted_date, row.name, row.merchant_name, row.original_description, row.amount_cents].join(" ");
}
