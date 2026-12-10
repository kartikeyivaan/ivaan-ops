/* eslint-disable @typescript-eslint/no-explicit-any -- hand-rolled Prisma mocks */
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/audit", () => ({ writeAuditLogTx: vi.fn(async () => ({})) }));
vi.mock("next/server", () => ({ NextResponse: { json: vi.fn() } }));

import { AttendanceRequestError } from "@/lib/attendance-correction-service";
import {
  cancelLeave,
  countedLeaveDates,
  createLeave,
  decideLeave,
  validateLeaveRequest,
  voidLeaveDaysOnHoliday,
} from "@/lib/attendance-leave-service";

const NOW = new Date("2026-12-09T08:00:00Z");

async function codeOf(fn: () => unknown | Promise<unknown>) {
  try {
    await fn();
  } catch (e) {
    return e instanceof AttendanceRequestError ? e.code : `OTHER:${String(e)}`;
  }
  return null;
}

const sundayOff = [{ start: "10:00", end: "18:30", weeklyOffDays: [0] }];

describe("countedLeaveDates", () => {
  it("skips weekly offs and holidays", () => {
    // 2026-12-07 Mon .. 2026-12-14 Mon; 13th is Sunday; 10th is a holiday
    const d = countedLeaveDates({ from: "2026-12-07", to: "2026-12-14", shiftHistory: sundayOff, holidays: new Set(["2026-12-10"]) });
    expect(d).toEqual(["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-11", "2026-12-12", "2026-12-14"]);
  });
  it("uses the employee's own weekly off", () => {
    const d = countedLeaveDates({ from: "2026-12-12", to: "2026-12-13", shiftHistory: [{ start: "10:00", end: "18:30", weeklyOffDays: [6] }], holidays: new Set() });
    expect(d).toEqual(["2026-12-13"]);
  });
});

describe("validateLeaveRequest", () => {
  const base = { from: "2026-12-10", to: "2026-12-10", dayPart: "FULL_DAY" as const, reason: "Family function", today: "2026-12-09", backdateWindowDays: 7 };
  it("half day only for a single date", async () => {
    expect(await codeOf(() => validateLeaveRequest({ ...base, to: "2026-12-11", dayPart: "FIRST_HALF" }))).toBe("HALF_DAY_SINGLE_DATE");
    expect(await codeOf(() => validateLeaveRequest({ ...base, dayPart: "SECOND_HALF" }))).toBeNull();
  });
  it("reason, range and back-dating", async () => {
    expect(await codeOf(() => validateLeaveRequest({ ...base, reason: "short" }))).toBe("REASON_TOO_SHORT");
    expect(await codeOf(() => validateLeaveRequest({ ...base, to: "2026-12-09" }))).toBe("INVALID_RANGE");
    expect(await codeOf(() => validateLeaveRequest({ ...base, from: "2026-12-01", to: "2026-12-01" }))).toBe("OUTSIDE_WINDOW");
    expect(await codeOf(() => validateLeaveRequest({ ...base, from: "2026-12-02", to: "2026-12-02" }))).toBeNull();
  });
});

const employee = {
  id: "e1", name: "Asha", userId: "u-emp", reportsToId: "u-mgr", mode: "SELF", isActive: true,
  shiftStart: "10:00", shiftEnd: "18:30", weeklyOffDays: [0],
};

function makeDb(o: { leave?: any; employee?: any; holidays?: string[]; approvedDays?: string[]; pending?: any[]; punches?: string[]; claim?: number }) {
  const db: any = {
    attendanceEmployee: { findUnique: vi.fn(async () => o.employee ?? employee) },
    attendanceSettings: { findFirst: vi.fn(async () => null) },
    attendanceEmployeeShift: { findMany: vi.fn(async () => []) },
    attendanceHoliday: { findMany: vi.fn(async () => (o.holidays ?? []).map((d) => ({ date: new Date(`${d}T00:00:00Z`) }))) },
    attendanceMonth: { findMany: vi.fn(async () => []) },
    attendanceLeaveDay: {
      findMany: vi.fn(async (a: any) => (a.where?.leaveId ? (o.approvedDays ?? []) : (o.approvedDays ?? [])).map((d) => ({ date: new Date(`${d}T00:00:00Z`) }))),
      createMany: vi.fn(async () => ({ count: 1 })),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    attendanceLeave: {
      findUnique: vi.fn(async () => o.leave ?? null),
      findMany: vi.fn(async () => o.pending ?? []),
      updateMany: vi.fn(async () => ({ count: o.claim ?? 1 })),
      create: vi.fn(async ({ data }: any) => ({ id: "l-new", ...data })),
    },
    attendancePunch: { findMany: vi.fn(async () => (o.punches ?? []).map((d) => ({ date: new Date(`${d}T00:00:00Z`) }))) },
    user: { findMany: vi.fn(async () => [{ id: "sa-1" }]) },
    notification: { create: vi.fn(async () => ({})), createMany: vi.fn(async () => ({ count: 1 })) },
  };
  db.$transaction = vi.fn(async (fn: any) => fn(db));
  return db;
}

const req = { actorUserId: "u-emp", fromDate: "2026-12-10", toDate: "2026-12-14", dayPart: "FULL_DAY" as const, category: "PERSONAL" as const, reason: "Family function", now: NOW };

describe("createLeave", () => {
  it("creates, counts working days only and notifies the manager", async () => {
    const db = makeDb({ holidays: ["2026-12-11"] });
    const res = await createLeave(db, req);
    expect(res.countedDates).toEqual(["2026-12-10", "2026-12-12", "2026-12-14"]);
    expect(db.notification.createMany.mock.calls[0][0].data[0].userId).toBe("u-mgr");
  });
  it("blocks overlap with approved or pending leave", async () => {
    expect(await codeOf(() => createLeave(makeDb({ approvedDays: ["2026-12-10"] }), req))).toBe("LEAVE_OVERLAP");
    const pending = [{ fromDate: new Date("2026-12-12T00:00:00Z"), toDate: new Date("2026-12-12T00:00:00Z") }];
    expect(await codeOf(() => createLeave(makeDb({ pending }), req))).toBe("LEAVE_OVERLAP");
  });
  it("blocks full-day leave on a day with presence, allows half-day", async () => {
    expect(await codeOf(() => createLeave(makeDb({ punches: ["2026-12-10"] }), req))).toBe("PRESENCE_ON_LEAVE_DAY");
    expect(
      await codeOf(() => createLeave(makeDb({ punches: ["2026-12-10"] }), { ...req, toDate: "2026-12-10", dayPart: "FIRST_HALF" })),
    ).toBeNull();
  });
  it("errors when the range has no working days", async () => {
    expect(await codeOf(() => createLeave(makeDb({}), { ...req, fromDate: "2026-12-13", toDate: "2026-12-13" }))).toBe("NO_WORKING_DAYS");
  });
});

const pendingLeave = {
  id: "l1", employeeId: "e1", status: "PENDING", dayPart: "FULL_DAY",
  fromDate: new Date("2026-12-10T00:00:00Z"), toDate: new Date("2026-12-11T00:00:00Z"), employee,
};

describe("decideLeave", () => {
  const args = { id: "l1", decision: "APPROVE" as const, now: NOW };
  it("approval writes one leave day per counted date", async () => {
    const db = makeDb({ leave: pendingLeave });
    const res = await decideLeave(db, { ...args, actorUserId: "u-mgr", actorRoles: [] });
    expect(res.dates).toEqual(["2026-12-10", "2026-12-11"]);
    expect(db.attendanceLeaveDay.createMany.mock.calls[0][0].data).toHaveLength(2);
  });
  it("skips a holiday declared after the request", async () => {
    const db = makeDb({ leave: pendingLeave, holidays: ["2026-12-11"] });
    const res = await decideLeave(db, { ...args, actorUserId: "u-hr", actorRoles: ["HR"] });
    expect(res.dates).toEqual(["2026-12-10"]);
  });
  it("either-or: second decision gets ALREADY_DECIDED", async () => {
    expect(await codeOf(() => decideLeave(makeDb({ leave: { ...pendingLeave, status: "REJECTED" } }), { ...args, actorUserId: "u-hr", actorRoles: ["HR"] }))).toBe("ALREADY_DECIDED");
    expect(await codeOf(() => decideLeave(makeDb({ leave: pendingLeave, claim: 0 }), { ...args, actorUserId: "u-hr", actorRoles: ["HR"] }))).toBe("ALREADY_DECIDED");
  });
  it("applicant cannot decide own; reject needs comment", async () => {
    expect(await codeOf(() => decideLeave(makeDb({ leave: pendingLeave }), { ...args, actorUserId: "u-emp", actorRoles: ["Super Admin"] }))).toBe("FORBIDDEN");
    expect(await codeOf(() => decideLeave(makeDb({ leave: pendingLeave }), { ...args, decision: "REJECT", actorUserId: "u-mgr", actorRoles: [] }))).toBe("COMMENT_REQUIRED");
  });
});

describe("cancelLeave", () => {
  const approved = { ...pendingLeave, status: "APPROVED", fromDate: new Date("2026-12-15T00:00:00Z") };
  const started = { ...approved, fromDate: new Date("2026-12-09T00:00:00Z") };
  it("employee withdraws a pending request without a reason", async () => {
    const res = await cancelLeave(makeDb({ leave: pendingLeave }), { actorUserId: "u-emp", actorRoles: [], id: "l1", now: NOW });
    expect(res.status).toBe("WITHDRAWN");
  });
  it("employee cancels approved leave before it starts, with reason; voids days", async () => {
    const db = makeDb({ leave: approved });
    const res = await cancelLeave(db, { actorUserId: "u-emp", actorRoles: [], id: "l1", reason: "Plans changed", now: NOW });
    expect(res.status).toBe("CANCELLED");
    expect(db.attendanceLeaveDay.updateMany.mock.calls[0][0].data).toEqual({ isActive: false });
  });
  it("employee cannot cancel after start; HR can with a reason", async () => {
    expect(await codeOf(() => cancelLeave(makeDb({ leave: started }), { actorUserId: "u-emp", actorRoles: [], id: "l1", reason: "Plans changed", now: NOW }))).toBe("ALREADY_STARTED");
    expect(await codeOf(() => cancelLeave(makeDb({ leave: started }), { actorUserId: "u-hr", actorRoles: ["HR"], id: "l1", now: NOW }))).toBe("REASON_TOO_SHORT");
    const res = await cancelLeave(makeDb({ leave: started }), { actorUserId: "u-hr", actorRoles: ["HR"], id: "l1", reason: "Needed at office", now: NOW });
    expect(res.status).toBe("CANCELLED");
  });
  it("others are forbidden", async () => {
    expect(await codeOf(() => cancelLeave(makeDb({ leave: approved }), { actorUserId: "u-mgr", actorRoles: [], id: "l1", reason: "Plans changed", now: NOW }))).toBe("FORBIDDEN");
  });
});

describe("voidLeaveDaysOnHoliday", () => {
  it("deactivates active leave days on the date", async () => {
    const tx: any = {
      attendanceLeaveDay: {
        findMany: vi.fn(async () => [{ id: "d1", leaveId: "l1", employeeId: "e1" }, { id: "d2", leaveId: "l2", employeeId: "e2" }]),
        updateMany: vi.fn(async () => ({ count: 2 })),
      },
    };
    const res = await voidLeaveDaysOnHoliday("2026-12-25", tx);
    expect(res).toEqual({ count: 2, leaveIds: ["l1", "l2"] });
    expect(tx.attendanceLeaveDay.updateMany.mock.calls[0][0].data).toEqual({ isActive: false });
  });
});
