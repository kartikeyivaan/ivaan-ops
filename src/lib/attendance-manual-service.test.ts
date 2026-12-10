/* eslint-disable @typescript-eslint/no-explicit-any -- hand-rolled Prisma mocks */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/audit", () => ({ writeAuditLogTx: vi.fn(async () => ({})) }));

import {
  bulkFillEntries,
  getDailySheet,
  isManuallyTrackedOn,
  notEnteredWorkingDays,
  reasonRequired,
  resolveShiftOn,
  saveDailyEntries,
  toDayCell,
  validateEntryShape,
  type ManualEmployeeLite,
} from "@/lib/attendance-manual-service";
import { ROLES } from "@/lib/rbac";

const HR = { id: "hr", roles: [ROLES.HR] };
const E1 = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2026-12-09T06:00:00Z"); // IST 2026-12-09 (Wednesday)

const emp: ManualEmployeeLite = {
  id: E1,
  name: "Ravi",
  employeeCode: "M1",
  mode: "MANUAL",
  joinDate: new Date("2026-01-01T00:00:00Z"),
  exitDate: null,
  selfPunchFrom: null,
  shiftStart: "10:00",
  shiftEnd: "18:30",
  weeklyOffDays: [0],
  shifts: [],
};

function makeDb(opts: { holidays?: any[]; entries?: any[]; finalized?: string[]; employees?: any[] } = {}) {
  const created: any[] = [];
  const db: any = {
    attendanceSettings: { findFirst: vi.fn(async () => null) },
    attendanceEmployee: { findMany: vi.fn(async () => opts.employees ?? [emp]) },
    attendanceHoliday: { findMany: vi.fn(async () => opts.holidays ?? []) },
    attendanceDayEntry: {
      findMany: vi.fn(async () => opts.entries ?? []),
      update: vi.fn(async () => ({})),
      create: vi.fn(async ({ data }: any) => {
        created.push(data);
        return { id: `entry${created.length}`, ...data };
      }),
    },
    attendanceMonth: {
      findMany: vi.fn(async () => (opts.finalized ?? []).map((month) => ({ month, state: "FINALIZED" }))),
    },
    attendancePunch: { createMany: vi.fn(async () => ({})), updateMany: vi.fn(async () => ({})) },
    attendanceLeave: {
      create: vi.fn(async () => ({ id: "leave1" })),
      findFirst: vi.fn(async () => ({ id: "oldLeave" })),
      update: vi.fn(async () => ({})),
    },
    attendanceLeaveDay: {
      create: vi.fn(async () => ({})),
      findFirst: vi.fn(async () => null),
      updateMany: vi.fn(async () => ({})),
    },
  };
  db.$transaction = async (fn: any) => fn(db);
  return db;
}

beforeEach(() => vi.clearAllMocks());

describe("pure helpers", () => {
  it("resolves the shift in effect on a date", () => {
    const e = {
      ...emp,
      shifts: [
        { effectiveFrom: "2026-01-01", shiftStart: "10:00", shiftEnd: "18:30", weeklyOffDays: [0] },
        { effectiveFrom: "2026-06-01", shiftStart: "09:00", shiftEnd: "17:30", weeklyOffDays: [0, 6] },
      ],
    };
    expect(resolveShiftOn(e, "2026-05-31").shiftStart).toBe("10:00");
    expect(resolveShiftOn(e, "2026-06-01").weeklyOffDays).toEqual([0, 6]);
  });

  it("tracks manual employees within join/exit and pre-link dates for switched employees", () => {
    expect(isManuallyTrackedOn(emp, "2025-12-31")).toBe(false);
    expect(isManuallyTrackedOn({ ...emp, exitDate: "2026-03-10" }, "2026-03-11")).toBe(false);
    const switched = { ...emp, mode: "SELF" as const, selfPunchFrom: "2026-06-10" };
    expect(isManuallyTrackedOn(switched, "2026-06-09")).toBe(true);
    expect(isManuallyTrackedOn(switched, "2026-06-10")).toBe(false);
  });

  it("classifies weekly off, holiday, entered and not entered", () => {
    const holidays = new Map([["2026-12-08", "Fest"]]);
    expect(toDayCell(emp, "2026-12-06", holidays, undefined)).toMatchObject({ state: "WEEKLY_OFF", editable: false });
    expect(toDayCell(emp, "2026-12-08", holidays, undefined)).toMatchObject({ state: "HOLIDAY", editable: false });
    expect(toDayCell(emp, "2026-12-07", holidays, undefined)).toMatchObject({ state: "NOT_ENTERED", editable: true });
    const cell = toDayCell(emp, "2026-12-07", holidays, {
      id: "x", employeeId: E1, date: "2026-12-07", status: "PRESENT", dayPart: "FULL_DAY",
      inAt: new Date("2026-12-07T04:30:00Z"), outAt: new Date("2026-12-07T13:00:00Z"), reason: null, enteredById: "hr",
    });
    expect(cell.state).toBe("ENTERED");
    expect(cell.entry).toMatchObject({ inTime: "10:00", outTime: "18:30" });
  });

  it("requires a reason for edits and old dates", () => {
    expect(reasonRequired("2026-12-09", "2026-12-09", 7, false)).toBe(false);
    expect(reasonRequired("2026-12-02", "2026-12-09", 7, false)).toBe(false);
    expect(reasonRequired("2026-12-01", "2026-12-09", 7, false)).toBe(true);
    expect(reasonRequired("2026-12-09", "2026-12-09", 7, true)).toBe(true);
  });

  it("validates present times", () => {
    expect(() => validateEntryShape({ status: "PRESENT", inTime: "10:00" })).toThrow();
    expect(() => validateEntryShape({ status: "PRESENT", inTime: "10:00", outTime: "09:00" })).toThrow();
    expect(() => validateEntryShape({ status: "PRESENT", inTime: "10:00", outTime: "18:00" })).not.toThrow();
    expect(() => validateEntryShape({ status: "ABSENT" })).not.toThrow();
  });
});

describe("getDailySheet", () => {
  it("lists active manual employees with their state", async () => {
    const sheet = await getDailySheet(makeDb(), "2026-12-09");
    expect(sheet.rows).toHaveLength(1);
    expect(sheet.rows[0]).toMatchObject({ employeeId: E1, state: "NOT_ENTERED", editable: true });
  });
  it("marks everything read-only in a finalized month", async () => {
    const sheet = await getDailySheet(makeDb({ finalized: ["2026-12"] }), "2026-12-09");
    expect(sheet.monthFinalized).toBe(true);
    expect(sheet.rows[0].editable).toBe(false);
  });
});

describe("saveDailyEntries", () => {
  it("PRESENT writes the entry and IN/OUT manual punches", async () => {
    const db = makeDb();
    await saveDailyEntries(
      db,
      { date: "2026-12-09", entries: [{ employeeId: E1, status: "PRESENT", inTime: "10:05", outTime: "18:40" }] },
      HR,
      NOW,
    );
    expect(db.attendanceDayEntry.create.mock.calls[0][0].data.inAt.toISOString()).toBe("2026-12-09T04:35:00.000Z");
    const punches = db.attendancePunch.createMany.mock.calls[0][0].data;
    expect(punches.map((p: any) => [p.type, p.source])).toEqual([["IN", "MANUAL"], ["OUT", "MANUAL"]]);
  });

  it("LEAVE writes an approved leave and leave day in the same transaction", async () => {
    const db = makeDb();
    await saveDailyEntries(
      db,
      { date: "2026-12-09", entries: [{ employeeId: E1, status: "LEAVE", dayPart: "FIRST_HALF" }] },
      HR,
      NOW,
    );
    const leave = db.attendanceLeave.create.mock.calls[0][0].data;
    expect(leave).toMatchObject({ status: "APPROVED", approverId: "hr", dayPart: "FIRST_HALF" });
    expect(db.attendanceLeaveDay.create).toHaveBeenCalledOnce();
    expect(db.attendancePunch.createMany).not.toHaveBeenCalled();
  });

  it("requires a reason for entries older than the correction window", async () => {
    const db = makeDb();
    await expect(
      saveDailyEntries(db, { date: "2026-12-01", entries: [{ employeeId: E1, status: "ABSENT" }] }, HR, NOW),
    ).rejects.toMatchObject({ code: "REASON_REQUIRED" });
    await expect(
      saveDailyEntries(db, { date: "2026-12-01", entries: [{ employeeId: E1, status: "ABSENT", reason: "late entry" }] }, HR, NOW),
    ).resolves.toBeTruthy();
  });

  it("edit needs a reason and voids the old entry, punches and leave", async () => {
    const existing = {
      id: "old", employeeId: E1, date: new Date("2026-12-09T00:00:00Z"), status: "LEAVE", dayPart: "FULL_DAY",
      inAt: null, outAt: null, reason: null, enteredById: "hr",
    };
    const db = makeDb({ entries: [existing] });
    const item = { employeeId: E1, status: "ABSENT" as const };
    await expect(saveDailyEntries(db, { date: "2026-12-09", entries: [item] }, HR, NOW)).rejects.toMatchObject({
      code: "REASON_REQUIRED",
    });
    await saveDailyEntries(db, { date: "2026-12-09", entries: [{ ...item, reason: "wrong mark" }] }, HR, NOW);
    expect(db.attendanceDayEntry.update.mock.calls[0][0].data.voidedAt).toEqual(NOW);
    expect(db.attendancePunch.updateMany).toHaveBeenCalledOnce();
    expect(db.attendanceLeave.update.mock.calls[0][0].data.status).toBe("CANCELLED");
    expect(db.attendanceLeaveDay.updateMany.mock.calls[0][0].data.isActive).toBe(false);
  });

  it("blocks weekly off, holiday and finalized months", async () => {
    const entry = (employeeId = E1) => ({ employeeId, status: "ABSENT" as const });
    await expect(
      saveDailyEntries(makeDb(), { date: "2026-12-06", entries: [entry()] }, HR, NOW),
    ).rejects.toMatchObject({ code: "NOT_EDITABLE" });
    await expect(
      saveDailyEntries(
        makeDb({ holidays: [{ date: new Date("2026-12-07T00:00:00Z"), name: "H" }] }),
        { date: "2026-12-07", entries: [entry()] }, HR, NOW,
      ),
    ).rejects.toMatchObject({ code: "NOT_EDITABLE" });
    await expect(
      saveDailyEntries(makeDb({ finalized: ["2026-12"] }), { date: "2026-12-09", entries: [entry()] }, HR, NOW),
    ).rejects.toMatchObject({ code: "MONTH_FINALIZED" });
  });

  it("rejects non-HR actors", async () => {
    await expect(
      saveDailyEntries(makeDb(), { date: "2026-12-09", entries: [{ employeeId: E1, status: "ABSENT" }] }, { id: "x", roles: [ROLES.ACCOUNTS] }, NOW),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

describe("bulkFillEntries", () => {
  it("fills working days and skips weekly off and existing entries", async () => {
    const existing = {
      id: "old", employeeId: E1, date: new Date("2026-12-08T00:00:00Z"), status: "ABSENT", dayPart: "FULL_DAY",
      inAt: null, outAt: null, reason: null, enteredById: "hr",
    };
    const db = makeDb({ entries: [existing] });
    const res = await bulkFillEntries(
      db,
      { employeeIds: [E1], dates: ["2026-12-06", "2026-12-07", "2026-12-08"], status: "PRESENT", inTime: "10:00", outTime: "18:30" },
      HR,
      NOW,
    );
    expect(res.saved).toBe(1);
    expect(res.skipped.map((s) => s.code).sort()).toEqual(["ALREADY_ENTERED", "NOT_EDITABLE"]);
  });
});

describe("notEnteredWorkingDays", () => {
  it("lists blank working days only (not weekly offs, holidays or entered days)", async () => {
    const db = makeDb({
      holidays: [{ date: new Date("2026-02-02T00:00:00Z"), name: "H" }],
      entries: [{ id: "x", employeeId: E1, date: new Date("2026-02-03T00:00:00Z"), status: "ABSENT", dayPart: "FULL_DAY", inAt: null, outAt: null, reason: null, enteredById: "hr" }],
    });
    const list = await notEnteredWorkingDays(db, "2026-02");
    // Feb 2026: 28 days, 4 Sundays (1,8,15,22), 1 holiday, 1 entered
    expect(list).toHaveLength(28 - 4 - 1 - 1);
    expect(list.some((d) => d.date === "2026-02-02" || d.date === "2026-02-03" || d.date === "2026-02-08")).toBe(false);
  });
});
