import { describe, expect, it, vi } from "vitest";
import type { Db } from "@/lib/attendance-employee-service";
import { listEmployeePunches, lookupUsers } from "./attendance-lookup-service";

describe("lookupUsers", () => {
  it("searches active users by name/email, limit 20, selects only id/name/email", async () => {
    const findMany = vi.fn().mockResolvedValue([
      { id: "u1", name: "Asha", email: "a@x.com", passwordHash: "secret" },
    ]);
    const db = { user: { findMany } } as unknown as Db;
    const out = await lookupUsers(db, "  as ");
    expect(out).toEqual([{ id: "u1", name: "Asha", email: "a@x.com" }]);
    const arg = findMany.mock.calls[0][0];
    expect(arg.take).toBe(20);
    expect(arg.where.status).toBe("ACTIVE");
    expect(arg.where.OR).toHaveLength(2);
    expect(arg.select).toEqual({ id: true, name: true, email: true });
  });
  it("omits the filter when query is empty", async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    await lookupUsers({ user: { findMany } } as unknown as Db, undefined);
    expect(findMany.mock.calls[0][0].where).toEqual({ status: "ACTIVE" });
  });
});

describe("listEmployeePunches", () => {
  it("rejects a bad date", async () => {
    const db = { attendancePunch: { findMany: vi.fn() } } as unknown as Db;
    await expect(listEmployeePunches(db, "e1", "2026-13-01")).rejects.toMatchObject({ code: "INVALID_DATE" });
    await expect(listEmployeePunches(db, "e1", null)).rejects.toMatchObject({ code: "INVALID_DATE" });
  });
  it("maps punches including voided ones", async () => {
    const at = new Date("2026-12-09T04:30:00.000Z");
    const findMany = vi.fn().mockResolvedValue([
      { id: "p1", type: "IN", at, source: "MANUAL", voidedAt: at, reason: "forgot" },
    ]);
    const out = await listEmployeePunches({ attendancePunch: { findMany } } as unknown as Db, "e1", "2026-12-09");
    expect(out).toEqual([
      { id: "p1", type: "IN", at: at.toISOString(), source: "MANUAL", voidedAt: at.toISOString(), reason: "forgot" },
    ]);
    expect(findMany.mock.calls[0][0].where.employeeId).toBe("e1");
  });
});
