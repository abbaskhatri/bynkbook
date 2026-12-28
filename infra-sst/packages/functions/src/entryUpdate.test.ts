import { expect, test, vi } from "vitest";
import { handler } from "./entryUpdate";
import { entryVersion } from "./lib/entryVersion";
import { createOperationId } from "./lib/createOperation";

const updateMany = vi.hoisted(() => vi.fn());
vi.mock("./lib/db", () => ({getPrisma: async () => ({
  userBusinessRole: {findFirst: async () => ({role:"OWNER"})},
  account: {findFirst: async () => ({id:"acc"})},
  entry: {findFirst: async () => ({date:new Date("2026-04-01"),updated_at:new Date("2026-04-04")}),updateMany},
})}));
vi.mock("./lib/authz", () => ({authorizeWrite: async () => ({allowed:true})}));

test("rejects a stale edit before applying changes", async () => {
  const res = await handler({
    requestContext:{authorizer:{jwt:{claims:{sub:"owner"}}},http:{method:"PUT"}},
    pathParameters:{businessId:"biz",accountId:"acc",entryId:"row"},
    body: JSON.stringify({payee:"Example",expected_updated_at:"2026-04-03T00:00:00.000Z"}),
  });
  expect(res.statusCode).toBe(409);
  expect(JSON.parse(res.body).code).toBe("ENTRY_CHANGED");
  expect(updateMany).not.toHaveBeenCalled();
});

test("entry version spans one database millisecond and always advances", () => {
  const date = new Date("2099-01-01");
  const {where,next} = entryVersion(date);
  expect(where.gte).toEqual(date);
  expect(+where.lt - +where.gte).toBe(1);
  expect(+next).toBeGreaterThan(+date);
});

test("identical operations reuse a key only within their scope", () => {
  const key = "4a86e483-12e7-4678-b120-2b8ef5b7a409";
  const id = createOperationId("entry","b","a","u",key);
  expect(id).toMatch(/^[0-9a-f-]{36}$/);
  expect(createOperationId("entry","b","a","u",key)).toBe(id);
  expect(createOperationId("entry","b","c","u",key)).not.toBe(id);
  expect(createOperationId("entry","b","a","v",key)).not.toBe(id);
  expect(createOperationId("transfer","b","a","u",key)).not.toBe(id);
  expect(createOperationId("entry","b","a","u","")).toBeNull();
});
