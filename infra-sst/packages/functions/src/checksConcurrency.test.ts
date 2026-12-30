import { beforeEach, expect, it, vi } from "vitest";
import { handler, incrementCheckNumber } from "./checks";
import { parseDateOnlyToUtcDate } from "./lib/dateOnly";

const db = vi.hoisted(() => ({
  userBusinessRole: { findFirst: vi.fn() },
  businessRolePolicy: { findFirst: vi.fn() },
  entry: { create: vi.fn() },
  checkPrintSetting: { findMany: vi.fn(), findFirst: vi.fn() },
  checkPayment: { findMany: vi.fn(), findFirst: vi.fn(), update: vi.fn() },
  $transaction: vi.fn(),
}));
vi.mock("./lib/db", () => ({ getPrisma: async () => db }));
vi.mock("./lib/activityLog", () => ({ logActivity: vi.fn() }));
vi.mock("./lib/authz", async importOriginal => ({ ...await importOriginal<typeof import("./lib/authz")>(), authorizeWrite: async () => ({ allowed: true }) }));
vi.mock("./lib/closedPeriods", () => ({ assertNotClosedPeriod: async () => ({ ok: true }) }));

const businessId = "11111111-1111-4111-8111-111111111111";
const checkId = "22222222-2222-4222-8222-222222222222";
const draft = { id: checkId, status: "DRAFT", entry_id: null, account_id: "a" };
function ledgerDrafts(draftAccountId: string) {
  return handler({
    requestContext: { authorizer: { jwt: { claims: { sub: "user" } } },
      http: { method: "GET", path: "/v1/businesses/" + businessId + "/checks" } },
    pathParameters: { businessId }, queryStringParameters: { draftAccountId },
  });
}
it("limits ledger attention to unposted drafts in the requested account before pagination", async () => {
  const account = "33333333-3333-4333-8333-333333333333";
  db.checkPayment.findMany.mockResolvedValue([{ ...draft, business_id: businessId, account_id: account,
    issued_date: new Date("2026-12-31T00:00:00Z"), amount_cents: 850n, check_number: "00012" }]);
  const response = JSON.parse((await ledgerDrafts(account)).body);
  expect(db.checkPayment.findMany.mock.calls[0][0].where).toEqual({
    business_id: businessId, account_id: account, status: "DRAFT", confirmed_at: null, entry_id: null, voided_at: null,
  });
  expect(response.can_write).toBe(true);
  expect(response.drafts[0]).toMatchObject({ amount_cents: "850", check_number: "00012", issued_date: "2026-12-31" });
  expect(db.checkPrintSetting.findMany).not.toHaveBeenCalled();
  expect(db.entry.create).not.toHaveBeenCalled();
});
it("rejects invalid draft scopes without falling back to all accounts", async () => {
  expect((await ledgerDrafts("invalid")).statusCode).toBe(400);
  expect(db.checkPayment.findMany).not.toHaveBeenCalled();
});
function submit(action: string, expected_print_count?: number) {
  return handler({
    requestContext: { authorizer: { jwt: { claims: { sub: "user" } } },
      http: { method: "POST", path: `/v1/businesses/${businessId}/checks/${checkId}/${action}` } },
    pathParameters: { businessId, checkId },
    body: JSON.stringify({ reason: "Spoiled", expected_print_count }),
  });
}
beforeEach(() => {
  vi.resetAllMocks();
  db.userBusinessRole.findFirst.mockResolvedValue({ role: "OWNER" });
  db.checkPayment.findFirst.mockResolvedValue(draft);
  db.$transaction.mockImplementation(run => run(db));
});
it("does not void a draft confirmed in another tab", async () => {
  db.checkPayment.findFirst.mockResolvedValueOnce(draft).mockResolvedValueOnce({ ...draft, status: "PRINTED", entry_id: "e" });
  expect((await submit("void")).statusCode).toBe(409);
  expect(db.checkPayment.update).not.toHaveBeenCalled();
});
it("checks again for clearance during void", async () => {
  const printed = { ...draft, status: "PRINTED", entry_id: "e", entry: { bankMatches: [], matchGroupEntries: [] } };
  db.checkPayment.findFirst.mockResolvedValueOnce(printed).mockResolvedValueOnce({ ...printed, entry: { bankMatches: [{}] } });
  expect((await submit("void")).statusCode).toBe(409);
  expect(db.checkPayment.update).not.toHaveBeenCalled();
});
it.each(["P2034", "P2025"])("reports a concurrent print conflict %s", async code => {
  db.$transaction.mockRejectedValueOnce({ code });
  expect((await submit("confirm-print")).statusCode).toBe(409);
  expect(db.$transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: "Serializable", timeout: 15000 });
});
it("blocks read-only roles", async () => {
  db.userBusinessRole.findFirst.mockResolvedValueOnce({ role: "VIEWER" });
  expect((await submit("confirm-print")).statusCode).toBe(403);
  expect(db.$transaction).not.toHaveBeenCalled();
});
it("rejects impossible calendar dates and overlong next numbers", () => {
  expect(parseDateOnlyToUtcDate("2026-02-29")).toBeNull();
  expect(parseDateOnlyToUtcDate("2024-02-29")?.getUTCDate()).toBe(29);
  expect(incrementCheckNumber("999999999999999999")).toBeNull();
});

it.each(["NONE", "VIEW", "FULL"])("respects %s ledger access for checks", async ledger => {
  db.businessRolePolicy.findFirst.mockResolvedValue({ policy_json: { ledger } });
  db.checkPayment.findMany.mockResolvedValue([]);
  db.checkPrintSetting.findMany.mockResolvedValue([]);
  const result = await handler({
    requestContext: { authorizer: { jwt: { claims: { sub: "user" } } },
      http: { method: "GET", path: `/v1/businesses/${businessId}/checks` } },
    pathParameters: { businessId },
  });
  if (ledger === "NONE") {
    expect(result.statusCode).toBe(403);
    expect(db.checkPayment.findMany).not.toHaveBeenCalled();
    expect(db.checkPrintSetting.findMany).not.toHaveBeenCalled();
  } else {
    expect(result.statusCode).toBe(200);
    expect(JSON.parse(result.body).can_write).toBe(ledger === "FULL");
  }
});

const sample = { ...draft, business_id: businessId, account: { name: "Checking" },
  business: { name: "Example" }, check_number: "001234", issued_date: new Date("2026-01-04"),
  payee_name: "Sample", memo: "Office", amount_cents: 12345n, bill_allocations: [] };
const printed = { ...sample, status: "PRINTED", entry_id: "e", entry: { id: "e", deleted_at: null }, print_count: 1, confirmed_at: new Date("2026-01-05") };
function getCopy() {
  return handler({
    requestContext: { authorizer: { jwt: { claims: { sub: "user" } } },
      http: { method: "GET", path: "/v1/businesses/" + businessId + "/checks/" + checkId + "/archive" } },
    pathParameters: { businessId, checkId },
  });
}

it("attaches a Letter PDF to the same conditional update that issues the payment", async () => {
  db.checkPayment.findFirst.mockResolvedValue(sample);
  db.checkPayment.update.mockResolvedValue(printed);
  expect((await submit("confirm-print")).statusCode).toBe(200);
  const { where, data } = db.checkPayment.update.mock.calls[0][0];
  expect(where).toEqual({ business_id: businessId, id: checkId, status: "DRAFT" });
  expect(data.entry_id).toBe(db.entry.create.mock.calls[0][0].data.id);
  expect(data.archive.create.saved_at).toEqual(data.confirmed_at);
  const pdf = data.archive.create.pdf.toString("ascii");
  expect(pdf.startsWith("%PDF-")).toBe(true);
  for (const value of [data.entry_id, "001234", "Sample", "$123.45", "NON-NEGOTIABLE"]) {
    expect(pdf.toLowerCase()).toContain(Buffer.from(value).toString("hex"));
  }
  expect(pdf.slice(Number(pdf.split("startxref")[1].split("%%")[0]))).toMatch(/^xref/);
});

it("returns a completed issuance on retry without counting another print", async () => {
  db.checkPayment.findFirst.mockResolvedValue(printed);
  const response = await submit("confirm-print", 0);
  expect(JSON.parse(response.body)).toMatchObject({ already_confirmed: true, check: { entry_id: "e" } });
  expect(db.checkPayment.update).not.toHaveBeenCalled();
  expect(db.entry.create).not.toHaveBeenCalled();
});

it("blocks stale reprint confirmations and missing payment links", async () => {
  db.checkPayment.findFirst.mockResolvedValueOnce(printed).mockResolvedValueOnce({ ...printed, entry: null });
  expect((await submit("confirm-print", 2)).statusCode).toBe(409);
  expect((await submit("confirm-print", 0)).statusCode).toBe(409);
  expect(db.checkPayment.update).not.toHaveBeenCalled();
});

it("looks up one check outside the first page within the current business", async () => {
  db.checkPayment.findMany.mockResolvedValue([printed]);
  db.checkPrintSetting.findMany.mockResolvedValue([]);
  const result = await handler({
    requestContext: { authorizer: { jwt: { claims: { sub: "user" } } },
      http: { method: "GET", path: "/v1/businesses/" + businessId + "/checks" } },
    pathParameters: { businessId },
    queryStringParameters: { checkId },
  });
  expect(db.checkPayment.findMany.mock.calls[0][0].where).toEqual({ business_id: businessId, id: checkId });
  expect(JSON.parse(result.body).checks[0]).toMatchObject({ entry_active: true, entry_id: "e" });
});

it("keeps the first PDF and payment on reprint", async () => {
  db.checkPayment.findFirst.mockResolvedValue(printed);
  db.checkPayment.update.mockResolvedValue({ ...printed, print_count: 2 });
  expect((await submit("confirm-print")).statusCode).toBe(200);
  expect(db.checkPayment.update.mock.calls[0][0].data).not.toHaveProperty("archive");
  expect(db.entry.create).not.toHaveBeenCalled();
});

it("blocks archive reads without ledger access before looking up the check", async () => {
  db.businessRolePolicy.findFirst.mockResolvedValue({ policy_json: { ledger: "NONE" } });
  expect((await getCopy()).statusCode).toBe(403);
  expect(db.checkPayment.findFirst).not.toHaveBeenCalled();
});

it.each([null, draft, { ...draft, status: "VOIDED" }])("never returns an unissued check %j", async row => {
  db.checkPayment.findFirst.mockResolvedValue(row);
  expect((await getCopy()).statusCode).toBe(404);
});

it.each(["VOIDED", "CLEARED"])("returns the original bytes with current status %s", async status => {
  db.businessRolePolicy.findFirst.mockResolvedValue({ policy_json: { ledger: "VIEW" } });
  const pdf = Buffer.from("%PDF-original");
  db.checkPayment.findFirst.mockResolvedValue({ ...printed, status: status === "VOIDED" ? status : "PRINTED",
    entry: { bankMatches: [{}] }, archive: { pdf, saved_at: printed.confirmed_at } });
  const result = await getCopy();
  expect(db.checkPayment.findFirst.mock.calls[0][0].where).toEqual({ business_id: businessId, id: checkId });
  expect(result.headers).toMatchObject({ "cache-control": "private, no-store" });
  expect(JSON.parse(result.body)).toMatchObject({ status, pdf_base64: pdf.toString("base64") });
  expect(db.checkPayment.update).not.toHaveBeenCalled();
});

it("labels legacy copies and does not backfill from current data", async () => {
  db.checkPayment.findFirst.mockResolvedValue(printed);
  const copy = JSON.parse((await getCopy()).body);
  expect(copy.saved_at).toBeNull();
  expect(Buffer.from(copy.pdf_base64, "base64").toString("ascii").toLowerCase())
    .toContain(Buffer.from("RECONSTRUCTED / NOT AN ORIGINAL").toString("hex"));
  expect(db.checkPayment.update).not.toHaveBeenCalled();
});
