/* eslint-disable @typescript-eslint/no-explicit-any -- hand-rolled Prisma mocks */
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/audit", () => ({ writeAuditLogTx: vi.fn(async () => ({})) }));
vi.mock("next/server", () => ({ NextResponse: { json: vi.fn() } }));

import {
  AttendanceRequestError,
  assertWithinWindow,
  createCorrection,
  decideCorrection,
  effectivePunchTime,
  istDateOf,
  toInstant,
  validateCorrectionProposal,
  voidPunch,
} from "@/lib/attendance-correction-service";
import { writeAuditLogTx } from "@/lib/audit";

const NOW = new Date("2026-12-09T08:00:00Z"); // 13:30 IST on 2026-12-09
const t = (hhmm: string, date = "2026-12-08") => toInstant(date, hhmm);

async function codeOf(fn: () => unknown | Promise<unknown>) {
  try {
    await fn();
  } catch (e) {
    return e instanceof AttendanceRequestError ? e.code : `OTHER:${String(e)}`;
  }
  return null;
}

describe("time helpers", () => {
  it("converts local HH:mm to IST instants", () => {
    expect(toInstant("2026-12-08", "09:30").toISOString()).toBe("2026-12-08T04:00:00.000Z");
    expect(istDateOf(new Date("2026-12-07T19:00:00Z"))).toBe("2026-12-08");
  });
});

describe("validateCorrectionProposal", () => {
  const base = { date: "2026-12-08", reason: "Forgot to punch in", now: NOW };
  it("requires reason >= 10 chars", async () => {
    expect(
      await codeOf(() => validateCorrectionProposal({ ...base, reason: "short", type: "MISSING_IN", proposedIn: t("10:00") })),
    ).toBe("REASON_TOO_SHORT");
  });
  it("requires times by type", async () => {
    expect(await codeOf(() => validateCorrectionProposal({ ...base, type: "MISSING_IN" }))).toBe("PROPOSED_IN_REQUIRED");
    expect(await codeOf(() => validateCorrectionProposal({ ...base, type: "MISSING_OUT" }))).toBe("PROPOSED_OUT_REQUIRED");
    expect(
      await codeOf(() => validateCorrectionProposal({ ...base, type: "FORGOT_TO_PUNCH", proposedIn: t("10:00") })),
    ).toBe("PROPOSED_OUT_REQUIRED");
  });
  it("rejects OUT not after IN", async () => {
    expect(
      await codeOf(() =>
        validateCorrectionProposal({ ...base, type: "FORGOT_TO_PUNCH", proposedIn: t("18:00"), proposedOut: t("10:00") }),
      ),
    ).toBe("OUT_BEFORE_IN");
  });
  it("rejects times off the date or in the future", async () => {
    expect(
      await codeOf(() => validateCorrectionProposal({ ...base, type: "MISSING_IN", proposedIn: t("10:00", "2026-12-07") })),
    ).toBe("TIME_NOT_ON_DATE");
    expect(
      await codeOf(() =>
        validateCorrectionProposal({ ...base, date: "2026-12-09", type: "MISSING_IN", proposedIn: t("23:00", "2026-12-09") }),
      ),
    ).toBe("TIME_IN_FUTURE");
  });
  it("accepts a valid request", () => {
    expect(() =>
      validateCorrectionProposal({ ...base, type: "FORGOT_TO_PUNCH", proposedIn: t("10:00"), proposedOut: t("18:30") }),
    ).not.toThrow();
  });
});

describe("assertWithinWindow", () => {
  it("enforces the window and future dates", async () => {
    expect(await codeOf(() => assertWithinWindow("2026-12-02", "2026-12-09", 7))).toBeNull();
    expect(await codeOf(() => assertWithinWindow("2026-12-01", "2026-12-09", 7))).toBe("OUTSIDE_WINDOW");
    expect(await codeOf(() => assertWithinWindow("2026-12-10", "2026-12-09", 7))).toBe("DATE_IN_FUTURE");
  });
});

describe("effectivePunchTime", () => {
  const auto = { type: "IN" as const, at: new Date("2026-12-08T04:30:00Z"), source: "AUTO" as const, voidedAt: null };
  const manual = { type: "IN" as const, at: new Date("2026-12-08T04:00:00Z"), source: "MANUAL" as const, voidedAt: null };
  it("manual replaces auto", () => {
    expect(effectivePunchTime([auto, manual], "IN")).toEqual(manual.at);
  });
  it("voided manual falls back to auto", () => {
    expect(effectivePunchTime([auto, { ...manual, voidedAt: new Date() }], "IN")).toEqual(auto.at);
  });
  it("returns null when none", () => {
    expect(effectivePunchTime([auto], "OUT")).toBeNull();
  });
});

// ---------------------------------------------------------- mocked database

function makeDb(opts: {
  correction?: Record<string, unknown> | null;
  claimCount?: number;
  punches?: unknown[];
  finalized?: boolean;
  employee?: Record<string, unknown> | null;
  punch?: Record<string, unknown> | null;
}) {
  const db: any = {
    attendanceCorrection: {
      findUnique: vi.fn(async () => opts.correction ?? null),
      updateMany: vi.fn(async () => ({ count: opts.claimCount ?? 1 })),
      findFirst: vi.fn(async () => null),
      create: vi.fn(async ({ data }: any) => ({ id: "c-new", ...data })),
    },
    attendancePunch: {
      findMany: vi.fn(async () => opts.punches ?? []),
      findUnique: vi.fn(async () => opts.punch ?? null),
      updateMany: vi.fn(async () => ({ count: 1 })),
      create: vi.fn(async ({ data }: any) => ({ id: `p-${data.type}`, ...data })),
    },
    attendanceMonth: {
      findMany: vi.fn(async () => (opts.finalized ? [{ month: "2026-12" }] : [])),
    },
    attendanceSettings: { findFirst: vi.fn(async () => null) },
    attendanceEmployee: {
      findUnique: vi.fn(async () => opts.employee ?? null),
    },
    user: { findMany: vi.fn(async () => [{ id: "sa-1" }]) },
    notification: {
      create: vi.fn(async () => ({})),
      createMany: vi.fn(async () => ({ count: 1 })),
    },
  };
  db.$transaction = vi.fn(async (fn: any) => fn(db));
  return db;
}

const employee = {
  id: "e1",
  name: "Asha",
  userId: "u-emp",
  reportsToId: "u-mgr",
  mode: "SELF",
  isActive: true,
  joinDate: new Date("2026-01-01T00:00:00Z"),
};
const pending = {
  id: "c1",
  employeeId: "e1",
  date: new Date("2026-12-08T00:00:00Z"),
  status: "PENDING",
  proposedIn: t("10:00"),
  proposedOut: t("18:30"),
  reason: "Forgot to punch both",
  employee,
};

describe("decideCorrection", () => {
  const args = { id: "c1", decision: "APPROVE" as const, now: NOW };

  it("approver (manager) approves and writes MANUAL punches with correctionId", async () => {
    const db = makeDb({ correction: pending });
    const res = await decideCorrection(db, { ...args, actorUserId: "u-mgr", actorRoles: ["Sales Executive"] });
    expect(res.status).toBe("APPROVED");
    const created = db.attendancePunch.create.mock.calls.map((c: any) => c[0].data);
    expect(created).toHaveLength(2);
    expect(created.every((d: any) => d.source === "MANUAL" && d.correctionId === "c1" && d.createdById === "u-mgr")).toBe(true);
    expect(writeAuditLogTx).toHaveBeenCalled();
    expect(db.notification.create).toHaveBeenCalled();
  });

  it("HR may decide when not the manager", async () => {
    const db = makeDb({ correction: pending });
    await expect(decideCorrection(db, { ...args, actorUserId: "u-hr", actorRoles: ["HR"] })).resolves.toBeTruthy();
  });

  it("applicant can never decide own request, even as Super Admin", async () => {
    const db = makeDb({ correction: pending });
    expect(await codeOf(() => decideCorrection(db, { ...args, actorUserId: "u-emp", actorRoles: ["Super Admin"] }))).toBe("FORBIDDEN");
  });

  it("unrelated user is forbidden", async () => {
    const db = makeDb({ correction: pending });
    expect(await codeOf(() => decideCorrection(db, { ...args, actorUserId: "u-x", actorRoles: ["Accounts"] }))).toBe("FORBIDDEN");
  });

  it("second decision returns ALREADY_DECIDED (status already set)", async () => {
    const db = makeDb({ correction: { ...pending, status: "APPROVED" } });
    expect(await codeOf(() => decideCorrection(db, { ...args, actorUserId: "u-hr", actorRoles: ["HR"] }))).toBe("ALREADY_DECIDED");
  });

  it("losing the atomic claim race returns ALREADY_DECIDED and writes nothing", async () => {
    const db = makeDb({ correction: pending, claimCount: 0 });
    expect(await codeOf(() => decideCorrection(db, { ...args, actorUserId: "u-mgr", actorRoles: [] }))).toBe("ALREADY_DECIDED");
    expect(db.attendancePunch.create).not.toHaveBeenCalled();
  });

  it("reject needs a comment and writes no punches", async () => {
    const db = makeDb({ correction: pending });
    expect(
      await codeOf(() => decideCorrection(db, { ...args, decision: "REJECT", actorUserId: "u-mgr", actorRoles: [] })),
    ).toBe("COMMENT_REQUIRED");
    await decideCorrection(db, { ...args, decision: "REJECT", comment: "Not valid", actorUserId: "u-mgr", actorRoles: [] });
    expect(db.attendancePunch.create).not.toHaveBeenCalled();
  });

  it("blocks approval in a finalized month", async () => {
    const db = makeDb({ correction: pending, finalized: true });
    expect(await codeOf(() => decideCorrection(db, { ...args, actorUserId: "u-mgr", actorRoles: [] }))).toBe("MONTH_FINALIZED");
  });

  it("blocks approval when OUT would not be after the existing effective IN", async () => {
    const db = makeDb({
      correction: { ...pending, proposedIn: null, proposedOut: t("09:00") },
      punches: [{ type: "IN", at: t("10:00"), source: "AUTO", voidedAt: null }],
    });
    expect(await codeOf(() => decideCorrection(db, { ...args, actorUserId: "u-mgr", actorRoles: [] }))).toBe("OUT_BEFORE_IN");
  });
});

describe("createCorrection", () => {
  const input = {
    actorUserId: "u-emp",
    date: "2026-12-08",
    type: "MISSING_IN" as const,
    proposedIn: t("10:00"),
    reason: "Forgot to punch in today",
    now: NOW,
  };
  it("creates and notifies the manager", async () => {
    const db = makeDb({ employee });
    await createCorrection(db, input);
    expect(db.notification.createMany.mock.calls[0][0].data[0].userId).toBe("u-mgr");
  });
  it("falls back to Super Admin/HR when there is no manager", async () => {
    const db = makeDb({ employee: { ...employee, reportsToId: null } });
    await createCorrection(db, input);
    expect(db.notification.createMany.mock.calls[0][0].data[0].userId).toBe("sa-1");
  });
  it("rejects non-employees, old dates and finalized months", async () => {
    expect(await codeOf(() => createCorrection(makeDb({ employee: null }), input))).toBe("NOT_ATTENDANCE_EMPLOYEE");
    expect(await codeOf(() => createCorrection(makeDb({ employee }), { ...input, date: "2026-11-20", proposedIn: t("10:00", "2026-11-20") }))).toBe("OUTSIDE_WINDOW");
    expect(await codeOf(() => createCorrection(makeDb({ employee, finalized: true }), input))).toBe("MONTH_FINALIZED");
  });
});

describe("voidPunch", () => {
  const manual = { id: "p1", source: "MANUAL", voidedAt: null, type: "IN", date: new Date("2026-12-08T00:00:00Z"), employee: { id: "e1", name: "Asha", userId: "u-emp" } };
  it("voids a manual punch with reason and audits", async () => {
    const db = makeDb({ punch: manual });
    await voidPunch(db, { actorUserId: "u-hr", actorRoles: ["HR"], punchId: "p1", reason: "Entered by mistake", now: NOW });
    expect(db.attendancePunch.updateMany.mock.calls[0][0].data.voidReason).toBe("Entered by mistake");
    expect(writeAuditLogTx).toHaveBeenCalled();
  });
  it("refuses auto punches, short reasons and non-HR", async () => {
    expect(await codeOf(() => voidPunch(makeDb({ punch: { ...manual, source: "AUTO" } }), { actorUserId: "u", actorRoles: ["HR"], punchId: "p1", reason: "Entered by mistake" }))).toBe("CANNOT_VOID_AUTO");
    expect(await codeOf(() => voidPunch(makeDb({ punch: manual }), { actorUserId: "u", actorRoles: ["HR"], punchId: "p1", reason: "no" }))).toBe("REASON_TOO_SHORT");
    expect(await codeOf(() => voidPunch(makeDb({ punch: manual }), { actorUserId: "u", actorRoles: ["Accounts"], punchId: "p1", reason: "Entered by mistake" }))).toBe("FORBIDDEN");
  });
});
