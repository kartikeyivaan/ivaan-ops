import { describe, expect, it, vi, beforeEach } from "vitest";
import type { PrismaClient } from "@prisma/client";
import {
  checkEmployeeEligibility,
  dateOnly,
  decideNextPunch,
  istDateString,
  recordPunch,
} from "./attendance-punch-service";
import { createQrToken } from "./attendance-qr";

const d = (s: string) => new Date(s);

describe("istDateString", () => {
  it("rolls over at IST midnight", () => {
    expect(istDateString(d("2026-12-09T18:29:00Z"))).toBe("2026-12-09");
    expect(istDateString(d("2026-12-09T18:30:00Z"))).toBe("2026-12-10");
  });
});

describe("decideNextPunch", () => {
  const now = d("2026-12-09T10:00:00Z");
  it("IN first", () => expect(decideNextPunch([], now)).toEqual({ ok: true, type: "IN" }));
  it("then OUT after 60s", () => {
    const inP = [{ type: "IN" as const, at: d("2026-12-09T04:30:00Z") }];
    expect(decideNextPunch(inP, now)).toEqual({ ok: true, type: "OUT" });
  });
  it("blocks OUT inside 60s", () => {
    const inP = [{ type: "IN" as const, at: new Date(now.getTime() - 30_000) }];
    expect(decideNextPunch(inP, now)).toMatchObject({ ok: false, code: "TOO_SOON" });
  });
  it("rejects extras", () => {
    const both = [
      { type: "IN" as const, at: d("2026-12-09T04:30:00Z") },
      { type: "OUT" as const, at: d("2026-12-09T09:00:00Z") },
    ];
    expect(decideNextPunch(both, now)).toMatchObject({ ok: false, message: "Already punched in / out for today" });
  });
});

describe("checkEmployeeEligibility", () => {
  const base = { mode: "SELF", isActive: true, joinDate: dateOnly("2026-01-01"), exitDate: null };
  it("accepts a normal employee", () => expect(checkEmployeeEligibility(base, "2026-12-09")).toBeNull());
  it("rejects manual, inactive, before join, after exit", () => {
    expect(checkEmployeeEligibility({ ...base, mode: "MANUAL" }, "2026-12-09")).toBeTruthy();
    expect(checkEmployeeEligibility({ ...base, isActive: false }, "2026-12-09")).toBeTruthy();
    expect(checkEmployeeEligibility(base, "2025-12-31")).toBeTruthy();
    expect(checkEmployeeEligibility({ ...base, exitDate: dateOnly("2026-12-01") }, "2026-12-09")).toBeTruthy();
    expect(checkEmployeeEligibility({ ...base, exitDate: dateOnly("2026-12-09") }, "2026-12-09")).toBeNull();
  });
});

describe("recordPunch (mocked prisma)", () => {
  const secret = "test-secret-at-least-16-chars";
  const location = {
    id: "loc1", latitude: 28.6139, longitude: 77.209, radiusM: 100, maxAccuracyM: 100,
    allowedIps: ["203.0.113.0/24"], qrSecretVersion: 1, isActive: true,
  };
  const employee = {
    id: "emp1", userId: "u1", mode: "SELF", isActive: true, locationId: null,
    joinDate: dateOnly("2026-01-01"), exitDate: null, selfPunchFrom: null,
  };
  const now = d("2026-12-09T04:30:00Z");
  let state: { settings: Record<string, unknown>; punches: Array<{ type: string; at: Date }>; month: unknown; attempts: unknown[]; failedCount: number };
  let db: PrismaClient;

  beforeEach(() => {
    process.env.ATTENDANCE_QR_SECRET = secret;
    state = { settings: { qrRequired: false, punchesPerWindow: 10 }, punches: [], month: null, attempts: [], failedCount: 0 };
    const punchApi = {
      findMany: vi.fn(async () => state.punches),
      findFirst: vi.fn(async () => null),
      count: vi.fn(async () => 0),
      create: vi.fn(async ({ data }: { data: { type: string; at: Date } }) => {
        state.punches.push({ type: data.type, at: data.at });
        return { id: "p1", ...data };
      }),
    };
    const tx = { attendancePunch: punchApi };
    db = {
      attendanceEmployee: { findUnique: vi.fn(async () => employee) },
      attendanceSettings: { findFirst: vi.fn(async () => state.settings), create: vi.fn() },
      attendanceLocation: { findFirst: vi.fn(async () => location) },
      attendanceMonth: { findUnique: vi.fn(async () => state.month) },
      attendanceAttempt: {
        count: vi.fn(async () => state.failedCount),
        create: vi.fn(async ({ data }: { data: unknown }) => { state.attempts.push(data); return data; }),
      },
      attendancePunch: punchApi,
      $transaction: vi.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
    } as unknown as PrismaClient;
  });

  const good = { userId: "u1", ip: "203.0.113.9", lat: 28.6139, lng: 77.209, accuracyM: 10, now };

  it("records IN without QR when qrRequired is off", async () => {
    const r = await recordPunch(db, good);
    expect(r).toMatchObject({ ok: true, punch: { type: "IN", qrVerified: false, date: "2026-12-09" } });
  });

  it("accepts any IP when GPS passes and records the IP on the punch", async () => {
    const r = await recordPunch(db, { ...good, ip: "8.8.8.8" });
    expect(r).toMatchObject({ ok: true });
    expect(vi.mocked(db.attendancePunch.create).mock.calls[0][0]).toMatchObject({ data: { ip: "8.8.8.8" } });
  });

  it("works with no allowed IPs configured", async () => {
    vi.mocked(db.attendanceLocation.findFirst).mockResolvedValue({ ...location, allowedIps: [] } as never);
    expect(await recordPunch(db, good)).toMatchObject({ ok: true });
  });

  it("rejects GPS outside radius and logs the IP on the attempt", async () => {
    const r = await recordPunch(db, { ...good, lat: 28.7 });
    expect(r).toMatchObject({ ok: false, failedCheck: "GPS", message: "Outside office area" });
    expect(state.attempts).toHaveLength(1);
    expect(state.attempts[0]).toMatchObject({ ip: "203.0.113.9" });
  });

  it("requires GPS even for an employee who had the old Wi-Fi-or-GPS exception", async () => {
    vi.mocked(db.attendanceEmployee.findUnique).mockResolvedValue({ ...employee, allowEitherCheck: true } as never);
    const noGps = { ...good, lat: null, lng: null, accuracyM: null };
    expect(await recordPunch(db, noGps)).toMatchObject({ ok: false, failedCheck: "GPS" });
  });

  it("requires a valid QR when qrRequired", async () => {
    state.settings = { qrRequired: true, punchesPerWindow: 10 };
    expect(await recordPunch(db, good)).toMatchObject({ ok: false, failedCheck: "QR" });
    const { token } = createQrToken({ locationId: "loc1", now, secret });
    expect(await recordPunch(db, { ...good, qrToken: token })).toMatchObject({ ok: true, punch: { qrVerified: true } });
  });

  it("rejects a second OUT and a finalized month", async () => {
    state.punches = [
      { type: "IN", at: d("2026-12-09T03:00:00Z") },
      { type: "OUT", at: d("2026-12-09T04:00:00Z") },
    ];
    expect(await recordPunch(db, good)).toMatchObject({ ok: false, message: "Already punched in / out for today" });
    state.punches = [];
    state.month = { state: "FINALIZED" };
    expect(await recordPunch(db, good)).toMatchObject({ ok: false, code: "MONTH_CLOSED" });
  });

  it("rate limits after the configured attempts", async () => {
    state.failedCount = 10;
    expect(await recordPunch(db, good)).toMatchObject({ ok: false, status: 429, code: "RATE_LIMITED" });
  });
});
