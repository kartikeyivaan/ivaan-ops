import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));

import {
  computeEmployeeMonth,
  computeMonthForAll,
  formatIstTime,
  loadFinalizedMonth,
  loadMonth,
  pickEffectivePunches,
  resultFromSnapshot,
  snapshotRowFromResult,
} from "@/lib/attendance-month-loader";

const d = (s: string) => new Date(`${s}T00:00:00.000Z`);
/** IST local time on a date -> UTC instant. */
const ist = (date: string, hhmm: string) => new Date(`${date}T${hhmm}:00+05:30`);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function fakeDb(data: Partial<Record<string, any>> = {}) {
  const emp = data.employee ?? {
    id: "e1", userId: "u1", mode: "SELF", name: "Asha", employeeCode: "E1", designation: null,
    reportsToId: null, joinDate: d("2026-01-01"), exitDate: null, isActive: true, selfPunchFrom: null,
    shiftStart: "10:00", shiftEnd: "18:30", weeklyOffDays: [0], shifts: [],
  };
  return {
    attendanceSettings: { findFirst: vi.fn().mockResolvedValue(data.settings ?? null) },
    attendanceMonth: { findUnique: vi.fn().mockResolvedValue(data.month ?? null) },
    attendanceEmployee: { findMany: vi.fn().mockResolvedValue(data.employees ?? [emp]) },
    attendanceHoliday: { findMany: vi.fn().mockResolvedValue(data.holidays ?? []) },
    attendancePunch: { findMany: vi.fn().mockResolvedValue(data.punches ?? []) },
    attendanceLeaveDay: { findMany: vi.fn().mockResolvedValue(data.leaveDays ?? []) },
    attendanceDayEntry: { findMany: vi.fn().mockResolvedValue(data.entries ?? []) },
    attendanceMonthSnapshot: { findMany: vi.fn().mockResolvedValue(data.snapshots ?? []) },
  };
}

const punch = (date: string, type: "IN" | "OUT", hhmm: string, source: "AUTO" | "MANUAL" = "AUTO", createdAt?: Date) => ({
  employeeId: "e1", date: d(date), type, at: ist(date, hhmm), source, createdAt: createdAt ?? ist(date, hhmm),
});

describe("pickEffectivePunches", () => {
  it("manual replaces auto of the same type only", () => {
    const e = pickEffectivePunches([
      punch("2026-03-02", "IN", "10:30"),
      punch("2026-03-02", "OUT", "18:30"),
      punch("2026-03-02", "IN", "10:00", "MANUAL"),
    ]);
    expect(e.inSource).toBe("MANUAL");
    expect(e.outSource).toBe("AUTO");
    expect(formatIstTime(e.in!, "2026-03-02")).toBe("10:00");
  });
  it("takes first auto IN and last auto OUT", () => {
    const e = pickEffectivePunches([
      punch("2026-03-02", "IN", "10:00"),
      punch("2026-03-02", "IN", "11:00"),
      punch("2026-03-02", "OUT", "17:00"),
      punch("2026-03-02", "OUT", "18:40"),
    ]);
    expect(formatIstTime(e.in!, "2026-03-02")).toBe("10:00");
    expect(formatIstTime(e.out!, "2026-03-02")).toBe("18:40");
  });
});

describe("computeEmployeeMonth", () => {
  it("uses defaults without a settings row and computes a mixed month", async () => {
    // March 2026: Mar 1 is a Sunday.
    const db = fakeDb({
      punches: [
        punch("2026-03-02", "IN", "10:00"), punch("2026-03-02", "OUT", "18:30"), // present
        punch("2026-03-03", "IN", "10:08"), punch("2026-03-03", "OUT", "18:40"), // late 8
        punch("2026-03-04", "IN", "10:00"), // incomplete
      ],
      holidays: [{ date: d("2026-03-05") }],
      leaveDays: [{ employeeId: "e1", date: d("2026-03-06"), dayPart: "FULL_DAY" }],
    });
    const r = await computeEmployeeMonth("e1", "2026-03", { tx: db });
    const byDate = Object.fromEntries(r.days.map((x) => [x.date, x]));
    expect(byDate["2026-03-01"].status).toBe("WEEKLY_OFF");
    expect(byDate["2026-03-02"].status).toBe("PRESENT");
    expect(byDate["2026-03-03"].status).toBe("PRESENT");
    expect(byDate["2026-03-03"].late).toBe(true);
    expect(byDate["2026-03-04"].status).toBe("INCOMPLETE");
    expect(byDate["2026-03-05"].status).toBe("HOLIDAY");
    expect(byDate["2026-03-06"].status).toBe("LEAVE");
    expect(r.rules.unapprovedAbsenceCost).toBe(1.25);
    expect(r.dayMeta["2026-03-03"].in).toBe("10:08");
    expect(r.dayMeta["2026-03-03"].source).toBe("AUTO");
  });

  it("closing turns the incomplete day into an absence", async () => {
    const db = fakeDb({ punches: [punch("2026-03-04", "IN", "10:00")] });
    const open = await computeEmployeeMonth("e1", "2026-03", { tx: db });
    const closed = await computeEmployeeMonth("e1", "2026-03", { tx: db, closing: true });
    expect(open.counts.incomplete).toBe(1);
    expect(closed.counts.incomplete).toBe(0);
    expect(closed.deductions.some((x) => x.kind === "INCOMPLETE" && x.date === "2026-03-04")).toBe(true);
  });

  it("an approved manual OUT replaces the auto OUT and tags the day M", async () => {
    const db = fakeDb({
      punches: [
        punch("2026-03-02", "IN", "10:00"), punch("2026-03-02", "OUT", "14:00"),
        punch("2026-03-02", "OUT", "18:30", "MANUAL"),
      ],
    });
    const r = await computeEmployeeMonth("e1", "2026-03", { tx: db });
    const day = r.days.find((x) => x.date === "2026-03-02")!;
    expect(day.status).toBe("PRESENT");
    expect(r.dayMeta["2026-03-02"].manual).toBe(true);
    expect(r.dayMeta["2026-03-02"].out).toBe("18:30");
  });

  it("reads settings overrides", async () => {
    const db = fakeDb({
      settings: { lateGraceMinutes: 30, earlyGraceMinutes: 0, veryLateLimitMinutes: 90, marksPerPenalty: 2, penaltyDays: "1.000", absenceCostDays: "2.000" },
      punches: [punch("2026-03-03", "IN", "10:20"), punch("2026-03-03", "OUT", "18:30")],
    });
    const r = await computeEmployeeMonth("e1", "2026-03", { tx: db });
    expect(r.rules.marksPerPenalty).toBe(2);
    expect(r.rules.unapprovedAbsenceCost).toBe(2);
    expect(r.days.find((x) => x.date === "2026-03-03")!.late).toBe(false);
  });

  it("builds Manual employee days from day entries", async () => {
    const manualEmp = {
      id: "e1", userId: null, mode: "MANUAL", name: "Ravi", employeeCode: null, designation: null,
      reportsToId: null, joinDate: d("2026-01-01"), exitDate: null, isActive: true, selfPunchFrom: null,
      shiftStart: "10:00", shiftEnd: "18:30", weeklyOffDays: [0], shifts: [],
    };
    const db = fakeDb({
      employee: manualEmp,
      entries: [
        { employeeId: "e1", date: d("2026-03-02"), status: "ABSENT", dayPart: "FULL_DAY", inAt: null, outAt: null, createdAt: new Date() },
        { employeeId: "e1", date: d("2026-03-03"), status: "LEAVE", dayPart: "FULL_DAY", inAt: null, outAt: null, createdAt: new Date() },
      ],
      punches: [punch("2026-03-04", "IN", "10:00", "MANUAL"), punch("2026-03-04", "OUT", "18:30", "MANUAL")],
    });
    const r = await computeEmployeeMonth("e1", "2026-03", { tx: db });
    const by = Object.fromEntries(r.days.map((x) => [x.date, x.status]));
    expect(by["2026-03-02"]).toBe("ABSENT");
    expect(by["2026-03-03"]).toBe("LEAVE");
    expect(by["2026-03-04"]).toBe("PRESENT");
    expect(by["2026-03-09"]).toBe("NOT_ENTERED");
    expect(r.dayMeta["2026-03-02"].manual).toBe(true);
  });

  it("open month: days after asOf are Upcoming (no deduction), today with no punch is pending", async () => {
    // March 2026, today = Wed 11th. Mar 2 present; Mar 3-6 and Mar 9-10 have no punches.
    const db = fakeDb({ punches: [punch("2026-03-02", "IN", "10:00"), punch("2026-03-02", "OUT", "18:30")] });
    const r = await computeEmployeeMonth("e1", "2026-03", { tx: db, asOf: "2026-03-11" });
    const by = Object.fromEntries(r.days.map((x) => [x.date, x.status]));
    expect(by["2026-03-02"]).toBe("PRESENT");
    expect(by["2026-03-03"]).toBe("ABSENT");
    expect(by["2026-03-10"]).toBe("ABSENT");
    expect(by["2026-03-11"]).toBe("UPCOMING");
    expect(by["2026-03-12"]).toBe("UPCOMING");
    expect(by["2026-03-31"]).toBe("UPCOMING");
    // Mar 3, 4, 5, 6, 7 (Sat), 9, 10 are past working days with no data (Sundays: 1, 8).
    expect(r.counts.absent).toBe(7);
    expect(r.totalDeductions).toBe(8.75);
    expect(r.payableDays).toBe(31 - 8.75);
    expect(r.asOf).toBe("2026-03-11");
  });

  it("defaults asOf to the current IST date from the business-date helper", async () => {
    vi.useFakeTimers();
    try {
      // 2026-03-10 20:00 UTC is 2026-03-11 01:30 IST.
      vi.setSystemTime(new Date("2026-03-10T20:00:00Z"));
      const r = await computeEmployeeMonth("e1", "2026-03", { tx: fakeDb() });
      expect(r.asOf).toBe("2026-03-11");
      expect(r.days.find((x) => x.date === "2026-03-10")!.status).toBe("ABSENT");
      expect(r.days.find((x) => x.date === "2026-03-11")!.status).toBe("UPCOMING");
    } finally {
      vi.useRealTimers();
    }
  });

  it("a past open month is fully judged; a future month is entirely upcoming", async () => {
    const db = fakeDb();
    const past = await computeEmployeeMonth("e1", "2026-03", { tx: db, asOf: "2026-04-15" });
    expect(past.counts.upcoming).toBe(0);
    expect(past.counts.absent).toBe(26);
    const future = await computeEmployeeMonth("e1", "2026-03", { tx: db, asOf: "2026-02-20" });
    expect(future.counts.absent).toBe(0);
    expect(future.totalDeductions).toBe(0);
    expect(future.payableDays).toBe(31);
  });

  it("closing (finalize) ignores asOf: every day is judged", async () => {
    const r = await computeEmployeeMonth("e1", "2026-03", { tx: fakeDb(), closing: true, asOf: "2026-03-05" });
    expect(r.asOf).toBeNull();
    expect(r.counts.upcoming).toBe(0);
    expect(r.counts.absent).toBe(26);
  });

  it("computeMonthForAll and loadMonth (open) pass asOf through", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-03-11T06:00:00Z"));
      const all = await computeMonthForAll("2026-03", {}, { tx: fakeDb(), asOf: "2026-03-05" });
      expect(all[0].result.asOf).toBe("2026-03-05");
      const live = await loadMonth("2026-03", {}, { tx: fakeDb() });
      expect(live.entries[0].result.asOf).toBe("2026-03-11");
      expect(live.entries[0].result.counts.upcoming).toBeGreaterThan(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("finalized snapshots are unaffected by asOf and tolerate older snapshots without upcoming", async () => {
    const computed = await computeEmployeeMonth("e1", "2026-03", { tx: fakeDb(), closing: true });
    const row = snapshotRowFromResult(computed);
    const oldDetail = { ...row.detail, counts: { ...computed.counts } as Record<string, number> };
    delete oldDetail.counts.upcoming;
    const back = resultFromSnapshot({ ...row, detail: oldDetail, month: "2026-03", employeeId: "e1" });
    expect(back.asOf).toBeNull();
    expect(back.counts.upcoming).toBe(0);
    expect(back.payableDays).toBe(computed.payableDays);
  });

  it("throws NOT_FOUND for an unknown employee", async () => {
    const db = fakeDb({ employees: [] });
    await expect(computeEmployeeMonth("nope", "2026-03", { tx: db })).rejects.toThrow("NOT_FOUND");
  });

  it("uses shift history effective dates", async () => {
    const emp = {
      id: "e1", userId: "u1", mode: "SELF", name: "A", employeeCode: null, designation: null, reportsToId: null,
      joinDate: d("2026-01-01"), exitDate: null, isActive: true, selfPunchFrom: null,
      shiftStart: "09:00", shiftEnd: "17:30", weeklyOffDays: [0],
      shifts: [
        { effectiveFrom: d("2026-01-01"), shiftStart: "10:00", shiftEnd: "18:30", weeklyOffDays: [0] },
        { effectiveFrom: d("2026-03-10"), shiftStart: "09:00", shiftEnd: "17:30", weeklyOffDays: [0] },
      ],
    };
    const db = fakeDb({
      employee: emp,
      punches: [punch("2026-03-09", "IN", "10:00"), punch("2026-03-09", "OUT", "18:30"), punch("2026-03-11", "IN", "09:00"), punch("2026-03-11", "OUT", "17:30")],
    });
    const r = await computeEmployeeMonth("e1", "2026-03", { tx: db });
    expect(r.days.find((x) => x.date === "2026-03-09")!.status).toBe("PRESENT");
    expect(r.days.find((x) => x.date === "2026-03-11")!.status).toBe("PRESENT");
    expect(r.dayMeta["2026-03-11"].shiftStart).toBe("09:00");
  });
});

describe("computeMonthForAll", () => {
  it("returns one entry per employee", async () => {
    const db = fakeDb();
    const all = await computeMonthForAll("2026-03", {}, { tx: db });
    expect(all).toHaveLength(1);
    expect(all[0].employee.name).toBe("Asha");
    expect(all[0].result.employeeId).toBe("e1");
  });
  it("passes scope filters to the employee query", async () => {
    const db = fakeDb();
    await computeMonthForAll("2026-03", { scopeUserId: "mgr" }, { tx: db });
    const where = JSON.stringify(db.attendanceEmployee.findMany.mock.calls[0][0].where);
    expect(where).toContain("mgr");
  });
});

describe("snapshots", () => {
  it("snapshotRowFromResult maps columns and round-trips", async () => {
    const db = fakeDb({
      punches: [
        punch("2026-03-02", "IN", "10:20"), punch("2026-03-02", "OUT", "18:25"), // late + early (full-day minimum met? no: half day)
        punch("2026-03-03", "IN", "11:30"), punch("2026-03-03", "OUT", "18:30"), // very late
      ],
    });
    const r = await computeEmployeeMonth("e1", "2026-03", { tx: db, closing: true });
    const row = snapshotRowFromResult(r);
    expect(row.lateMarks).toBe(1);
    expect(row.earlyMarks).toBe(1);
    expect(row.veryLateDays).toBe(1);
    expect(row.halfDays).toBe(2);
    expect(row.halfDayDeduction).toBe(1.25);
    expect(row.totalDeductions).toBe(r.totalDeductions);
    expect(row.payableDays).toBe(r.payableDays);
    const back = resultFromSnapshot({ ...row, month: "2026-03", employeeId: "e1" });
    expect(back.days).toHaveLength(31);
    expect(back.payableDays).toBe(r.payableDays);
    expect(back.dayMeta["2026-03-02"].in).toBe("10:20");
  });

  it("loadFinalizedMonth returns null for an open month and stored rows when finalized", async () => {
    const open = fakeDb();
    expect(await loadFinalizedMonth("2026-03", {}, { tx: open })).toBeNull();

    const live = fakeDb({ punches: [punch("2026-03-02", "IN", "10:00"), punch("2026-03-02", "OUT", "18:30")] });
    const computed = await computeEmployeeMonth("e1", "2026-03", { tx: live, closing: true });
    const snap = { ...snapshotRowFromResult(computed), month: "2026-03", employeeId: "e1", version: 1 };
    const fin = fakeDb({ month: { state: "FINALIZED", version: 1, finalizedAt: new Date() }, snapshots: [snap] });
    const entries = await loadFinalizedMonth("2026-03", {}, { tx: fin });
    expect(entries).toHaveLength(1);
    expect(entries![0].result.payableDays).toBe(computed.payableDays);
    // finalized months never hit punches
    expect(fin.attendancePunch.findMany).not.toHaveBeenCalled();
  });

  it("loadMonth picks snapshot or live by state", async () => {
    const db = fakeDb();
    const live = await loadMonth("2026-03", {}, { tx: db });
    expect(live.source).toBe("LIVE");
    expect(live.state.state).toBe("OPEN");
    const fin = fakeDb({ month: { state: "FINALIZED", version: 2, finalizedAt: null }, snapshots: [] });
    const s = await loadMonth("2026-03", {}, { tx: fin });
    expect(s.source).toBe("SNAPSHOT");
    expect(s.entries).toEqual([]);
  });
});
