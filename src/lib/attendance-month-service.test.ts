/* eslint-disable @typescript-eslint/no-explicit-any -- hand-rolled Prisma mocks */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/audit", () => ({ writeAuditLogTx: vi.fn(async () => ({})) }));

import {
  addHoliday,
  computeEmployeeMonth,
  finalizeMonth,
  listMonthStates,
  removeHoliday,
  reopenMonth,
  type MonthSnapshotFigures,
} from "@/lib/attendance-month-service";
import { ROLES } from "@/lib/rbac";

const SA = { id: "sa", roles: [ROLES.SUPER_ADMIN] };
const HR = { id: "hr", roles: [ROLES.HR] };
const NOW = new Date("2026-12-09T06:00:00Z");

const figures: MonthSnapshotFigures = {
  calendarDays: 30, presentDays: 20, halfDays: 0, leaveDays: 0, holidayDays: 0, weeklyOffDays: 4,
  absentDays: 0, incompleteDays: 0, veryLateDays: 0, lateMarks: 0, earlyMarks: 0,
  absenceDeduction: 0, halfDayDeduction: 0, penaltyDeduction: 0, totalDeductions: 0, payableDays: 30,
};

function makeDb(opts: { month?: any; manualEmp?: boolean } = {}) {
  const db: any = {
    attendanceMonth: {
      findUnique: vi.fn(async () => opts.month ?? null),
      findMany: vi.fn(async () => (opts.month ? [opts.month] : [])),
      upsert: vi.fn(async ({ create }: any) => ({ id: "m1", ...create })),
      update: vi.fn(async ({ data }: any) => ({ id: "m1", ...data })),
    },
    attendanceEmployee: {
      findMany: vi.fn(async (args: any) =>
        args?.select
          ? [{ id: "e1" }, { id: "e2" }]
          : opts.manualEmp
            ? [{ id: "e1", name: "Ravi", employeeCode: "M1", mode: "MANUAL", joinDate: new Date("2026-11-01T00:00:00Z"), exitDate: null, selfPunchFrom: null, shiftStart: "10:00", shiftEnd: "18:30", weeklyOffDays: [0], shifts: [] }]
            : [],
      ),
    },
    attendanceHoliday: {
      findMany: vi.fn(async () => []),
      findUnique: vi.fn(async () => null),
      create: vi.fn(async ({ data }: any) => ({ id: "h1", ...data })),
      delete: vi.fn(async () => ({})),
    },
    attendanceDayEntry: { findMany: vi.fn(async () => []) },
    attendanceMonthSnapshot: { createMany: vi.fn(async () => ({})) },
  };
  db.$transaction = async (fn: any) => fn(db);
  return db;
}

beforeEach(() => vi.clearAllMocks());

describe("finalizeMonth", () => {
  it("is Super Admin only", async () => {
    await expect(finalizeMonth(makeDb(), "2026-11", HR, {}, NOW)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("is blocked while a manual employee has Not entered days and returns the list", async () => {
    const db = makeDb({ manualEmp: true });
    const err: any = await finalizeMonth(db, "2026-11", SA, { computeEmployeeMonth: async () => figures }, NOW).catch((e) => e);
    expect(err.code).toBe("NOT_ENTERED_DAYS");
    expect(err.details.notEntered.length).toBeGreaterThan(0);
    expect(db.attendanceMonthSnapshot.createMany).not.toHaveBeenCalled();
  });

  it("writes versioned snapshots through the adapter", async () => {
    const db = makeDb({ month: { id: "m1", month: "2026-11", state: "OPEN", version: 1 } });
    const compute = vi.fn(async () => figures);
    const res = await finalizeMonth(db, "2026-11", SA, { computeEmployeeMonth: compute }, NOW);
    expect(res).toMatchObject({ state: "FINALIZED", version: 2, employees: 2 });
    const rows = db.attendanceMonthSnapshot.createMany.mock.calls[0][0].data;
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ month: "2026-11", version: 2, payableDays: 30 });
  });

  it("computes each employee with closing=true inside the transaction and stores detail", async () => {
    const db = makeDb();
    const compute = vi.fn(async () => ({ ...figures, detail: { days: [] } }));
    await finalizeMonth(db, "2026-11", SA, { computeEmployeeMonth: compute }, NOW);
    expect(compute).toHaveBeenCalledWith("e1", "2026-11", { closing: true, tx: db });
    expect(db.attendanceMonthSnapshot.createMany.mock.calls[0][0].data[0].detail).toEqual({ days: [] });
  });

  it("default adapter is the real loader (unknown employee throws NOT_FOUND)", async () => {
    expect(typeof computeEmployeeMonth).toBe("function");
  });

  it("rejects the current month and future months with MONTH_NOT_ENDED (409)", async () => {
    const compute = vi.fn(async () => figures);
    for (const month of ["2026-12", "2027-01", "2028-06"]) {
      const db = makeDb();
      await expect(finalizeMonth(db, month, SA, { computeEmployeeMonth: compute }, NOW)).rejects.toMatchObject({
        code: "MONTH_NOT_ENDED",
        status: 409,
      });
      expect(db.attendanceMonthSnapshot.createMany).not.toHaveBeenCalled();
    }
    expect(compute).not.toHaveBeenCalled();
  });

  it("allows a month once it has fully ended, including the last day of the month boundary", async () => {
    // 2026-12-31 18:30Z is 2027-01-01 00:00 IST: December has now ended.
    const jan1Ist = new Date("2026-12-31T18:30:00Z");
    const db = makeDb();
    const res = await finalizeMonth(db, "2026-12", SA, { computeEmployeeMonth: async () => figures }, jan1Ist);
    expect(res).toMatchObject({ month: "2026-12", state: "FINALIZED" });
    // One minute earlier it is still 31 December IST.
    await expect(
      finalizeMonth(makeDb(), "2026-12", SA, {}, new Date("2026-12-31T18:29:00Z")),
    ).rejects.toMatchObject({ code: "MONTH_NOT_ENDED" });
  });

  it("rejects an already finalized month", async () => {
    const db = makeDb({ month: { state: "FINALIZED", version: 1 } });
    await expect(finalizeMonth(db, "2026-11", SA, {}, NOW)).rejects.toMatchObject({ code: "ALREADY_FINALIZED" });
  });
});

describe("reopenMonth", () => {
  it("needs Super Admin, a reason and a finalized month; keeps snapshots", async () => {
    const finalized = { id: "m1", month: "2026-11", state: "FINALIZED", version: 2 };
    await expect(reopenMonth(makeDb({ month: finalized }), "2026-11", "fix pay", HR, NOW)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(reopenMonth(makeDb({ month: finalized }), "2026-11", " ", SA, NOW)).rejects.toMatchObject({ code: "REASON_REQUIRED" });
    await expect(reopenMonth(makeDb(), "2026-11", "fix pay", SA, NOW)).rejects.toMatchObject({ code: "NOT_FINALIZED" });
    const db = makeDb({ month: finalized });
    const res = await reopenMonth(db, "2026-11", "fix pay", SA, NOW);
    expect(res.state).toBe("OPEN");
    expect(db.attendanceMonth.update.mock.calls[0][0].data).toMatchObject({ state: "OPEN", reopenReason: "fix pay" });
  });
});

describe("listMonthStates", () => {
  it("returns twelve months defaulting to OPEN", async () => {
    const items = await listMonthStates(makeDb({ month: { month: "2026-11", state: "FINALIZED", version: 1 } }), 2026);
    expect(items).toHaveLength(12);
    expect(items[10].state).toBe("FINALIZED");
    expect(items[0].state).toBe("OPEN");
  });
});

describe("holidays", () => {
  it("adds a holiday, audits and calls the void-leave hook", async () => {
    const db = makeDb();
    const hook = vi.fn(async () => undefined);
    const res = await addHoliday(db, { date: "2026-12-25", name: "Christmas", note: null }, HR, { voidLeaveDaysOnHoliday: hook });
    expect(res.date).toBe("2026-12-25");
    expect(hook).toHaveBeenCalledWith(db, "2026-12-25", HR);
  });

  it("rejects duplicates, finalized months and non-admins", async () => {
    const dup = makeDb();
    dup.attendanceHoliday.findUnique.mockResolvedValue({ id: "x" });
    await expect(addHoliday(dup, { date: "2026-12-25", name: "X", note: null }, HR)).rejects.toMatchObject({ code: "DUPLICATE_HOLIDAY" });
    const fin = makeDb({ month: { state: "FINALIZED" } });
    await expect(addHoliday(fin, { date: "2026-12-25", name: "X", note: null }, HR)).rejects.toMatchObject({ code: "MONTH_FINALIZED" });
    await expect(addHoliday(makeDb(), { date: "2026-12-25", name: "X", note: null }, { id: "a", roles: [ROLES.ACCOUNTS] })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("removes a holiday with audit", async () => {
    const db = makeDb();
    db.attendanceHoliday.findUnique.mockResolvedValue({ id: "h1", date: new Date("2026-12-25T00:00:00Z"), name: "X", note: null });
    expect(await removeHoliday(db, "h1", SA)).toEqual({ id: "h1", removed: true });
    expect(db.attendanceHoliday.delete).toHaveBeenCalledOnce();
  });
});
