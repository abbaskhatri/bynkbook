// Keep cash-basis totals separate from balance movement (which includes transfers).
export const activeMovement = {
  deleted_at: null,
  status: { notIn: ["DELETED", "SOFT_DELETED", "VOIDED", "REMOVED"] },
  AND: [{
    OR: [
      { payee: null },
      { NOT: { payee: { startsWith: "Opening balance", mode: "insensitive" as const } } },
    ],
  }],
};
