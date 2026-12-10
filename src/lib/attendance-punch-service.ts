import { Prisma, type PrismaClient } from "@prisma/client";
import { checkGps, matchesAllowedIp } from "@/lib/attendance-geo";
import { QR_REPLAY_LOOKBACK_MS, getQrSecret, verifyQrToken } from "@/lib/attendance-qr";

export const MIN_PUNCH_GAP_MS = 60_000;
export const RATE_LIMIT_WINDOW_MS = 10 * 60_000;
const IST_OFFSET_MS = 5.5 * 60 * 60_000;

type Db = PrismaClient;

export type FailedCheck = "IP" | "GPS" | "QR" | "RULE";

export interface PunchInput {
  userId: string;
  ip: string | null;
  lat?: number | null;
  lng?: number | null;
  accuracyM?: number | null;
  qrToken?: string | null;
  now?: Date;
}

export type PunchResult =
  | {
      ok: true;
      punch: {
        id: string;
        type: "IN" | "OUT";
        at: Date;
        date: string;
        qrVerified: boolean;
        distanceM: number | null;
      };
    }
  | { ok: false; status: number; code: string; failedCheck: FailedCheck | null; message: string };

// ---------------------------------------------------------------------------
// Date helpers (Asia/Kolkata)
// ---------------------------------------------------------------------------

/** "YYYY-MM-DD" in Asia/Kolkata. */
export function istDateString(at: Date): string {
  return new Date(at.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/** Value for a @db.Date column. */
export function dateOnly(date: string): Date {
  return new Date(`${date}T00:00:00.000Z`);
}

export function monthOfDate(date: string): string {
  return date.slice(0, 7);
}

// ---------------------------------------------------------------------------
// Pure decision logic
// ---------------------------------------------------------------------------

export interface DayPunch {
  type: "IN" | "OUT";
  at: Date;
}

export type NextPunchDecision =
  | { ok: true; type: "IN" | "OUT" }
  | { ok: false; code: "ALREADY_PUNCHED" | "TOO_SOON" | "OUT_WITHOUT_IN"; message: string };

/** IN first, then OUT; one of each per IST day; 60 s minimum gap. `punches` must exclude voided rows. */
export function decideNextPunch(punches: DayPunch[], now: Date): NextPunchDecision {
  const hasIn = punches.some((p) => p.type === "IN");
  const hasOut = punches.some((p) => p.type === "OUT");
  if (hasIn && hasOut) {
    return { ok: false, code: "ALREADY_PUNCHED", message: "Already punched in / out for today" };
  }
  if (hasOut && !hasIn) {
    // Only reachable with a manual OUT-only log; fixing it is a correction.
    return { ok: false, code: "OUT_WITHOUT_IN", message: "Today has an OUT without an IN. Raise a correction request." };
  }
  if (!hasIn) return { ok: true, type: "IN" };
  const lastIn = punches.filter((p) => p.type === "IN").reduce((a, b) => (a.at > b.at ? a : b));
  if (now.getTime() - lastIn.at.getTime() < MIN_PUNCH_GAP_MS) {
    return { ok: false, code: "TOO_SOON", message: "Please wait a minute before punching OUT" };
  }
  return { ok: true, type: "OUT" };
}

export interface EligibilityEmployee {
  mode: string;
  isActive: boolean;
  joinDate: Date;
  exitDate: Date | null;
  selfPunchFrom?: Date | null;
}

/** Returns a rejection message, or null when the employee may punch on `date`. */
export function checkEmployeeEligibility(emp: EligibilityEmployee, date: string): string | null {
  if (emp.mode !== "SELF") return "Your attendance is entered by HR. Self punch is not enabled for you";
  if (!emp.isActive) return "Attendance is not active for your account";
  const d = dateOnly(date).getTime();
  if (d < emp.joinDate.getTime()) return "Your joining date is after today";
  if (emp.exitDate && d > emp.exitDate.getTime()) return "Your exit date has passed";
  if (emp.selfPunchFrom && d < emp.selfPunchFrom.getTime()) return "Self punch starts after today";
  return null;
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

/** Single settings row; created with PRD 6.3 defaults (schema defaults) on first read. */
export async function getOrCreateAttendanceSettings(db: Db) {
  const existing = await db.attendanceSettings.findFirst({ orderBy: { createdAt: "asc" } });
  if (existing) return existing;
  return db.attendanceSettings.create({ data: {} });
}

export async function getActiveLocation(db: Db, preferredId?: string | null) {
  if (preferredId) {
    const loc = await db.attendanceLocation.findFirst({ where: { id: preferredId, isActive: true } });
    if (loc) return loc;
  }
  return db.attendanceLocation.findFirst({ where: { isActive: true }, orderBy: { createdAt: "asc" } });
}

// ---------------------------------------------------------------------------
// Punch
// ---------------------------------------------------------------------------

function reject(
  status: number,
  code: string,
  failedCheck: FailedCheck | null,
  message: string,
): PunchResult {
  return { ok: false, status, code, failedCheck, message };
}

/** Load today's non-voided punches for an employee. */
export async function getDayPunches(db: Db, employeeId: string, date: string) {
  return db.attendancePunch.findMany({
    where: { employeeId, date: dateOnly(date), voidedAt: null },
    orderBy: { at: "asc" },
    select: { id: true, type: true, at: true, source: true, qrVerified: true },
  });
}

export async function isMonthFinalized(db: Db, date: string): Promise<boolean> {
  const month = await db.attendanceMonth.findUnique({ where: { month: monthOfDate(date) } });
  return month?.state === "FINALIZED";
}

export async function recordPunch(db: Db, input: PunchInput): Promise<PunchResult> {
  const now = input.now ?? new Date();
  const date = istDateString(now);

  const employee = await db.attendanceEmployee.findUnique({ where: { userId: input.userId } });
  if (!employee) {
    return reject(403, "NOT_IN_SCOPE", null, "Attendance is not enabled for your account");
  }

  const settings = await getOrCreateAttendanceSettings(db);

  const logAttempt = async (
    failedCheck: FailedCheck,
    reason: string,
    locationId: string | null,
    distanceM: number | null,
  ) => {
    await db.attendanceAttempt.create({
      data: {
        employeeId: employee.id,
        locationId,
        at: now,
        ip: input.ip,
        latitude: input.lat ?? null,
        longitude: input.lng ?? null,
        accuracyM: input.accuracyM ?? null,
        distanceM,
        failedCheck,
        reason,
      },
    });
  };

  const eligibility = checkEmployeeEligibility(employee, date);
  if (eligibility) {
    await logAttempt("RULE", eligibility, employee.locationId, null);
    return reject(403, "NOT_ELIGIBLE", "RULE", eligibility);
  }

  // Rate limit: attempts (rejected) + auto punches in the window. Not itself logged.
  const since = new Date(now.getTime() - RATE_LIMIT_WINDOW_MS);
  const [failedCount, okCount] = await Promise.all([
    db.attendanceAttempt.count({ where: { employeeId: employee.id, at: { gte: since } } }),
    db.attendancePunch.count({ where: { employeeId: employee.id, source: "AUTO", createdAt: { gte: since } } }),
  ]);
  if (failedCount + okCount >= settings.punchesPerWindow) {
    return reject(429, "RATE_LIMITED", null, "Too many punch attempts. Try again in a few minutes");
  }

  const location = await getActiveLocation(db, employee.locationId);
  if (!location || location.allowedIps.length === 0) {
    return reject(409, "NOT_CONFIGURED", null, "Attendance is not set up yet. Contact your administrator");
  }

  if (await isMonthFinalized(db, date)) {
    await logAttempt("RULE", "Month is finalized", location.id, null);
    return reject(409, "MONTH_CLOSED", "RULE", "This month is finalized. Raise a correction through HR");
  }

  const dayPunches = await getDayPunches(db, employee.id, date);
  const decision = decideNextPunch(dayPunches, now);
  if (!decision.ok) {
    await logAttempt("RULE", decision.message, location.id, null);
    return reject(409, decision.code, "RULE", decision.message);
  }

  // Checks 1 and 2: IP and GPS. Both must pass, or either one for an excepted employee.
  const either = employee.allowEitherCheck === true;
  const onNetwork = matchesAllowedIp(input.ip, location.allowedIps);
  if (!onNetwork && !either) {
    await logAttempt("IP", "Not on office network", location.id, null);
    return reject(403, "IP_NOT_ALLOWED", "IP", "Not on office network");
  }

  // GPS distance is computed server-side and stored even when the network alone passes.
  const gps = checkGps({
    lat: input.lat,
    lng: input.lng,
    accuracyM: input.accuracyM,
    office: {
      latitude: location.latitude,
      longitude: location.longitude,
      radiusM: location.radiusM,
      maxAccuracyM: location.maxAccuracyM,
    },
  });
  if (!gps.ok && !(either && onNetwork)) {
    const reason = either ? `Not on office network, and ${gps.reason}` : gps.reason;
    await logAttempt("GPS", reason, location.id, gps.distanceM);
    return reject(403, "GPS_FAILED", "GPS", reason);
  }

  // Check 3: QR, only when required. When off, no token is read or checked.
  let qrVerified = false;
  if (settings.qrRequired) {
    if (!getQrSecret()) {
      return reject(500, "QR_NOT_CONFIGURED", null, "QR is required but not configured. Contact your administrator");
    }
    const qr = verifyQrToken({
      token: input.qrToken,
      locationId: location.id,
      secretVersion: location.qrSecretVersion,
      now,
    });
    if (!qr.ok) {
      await logAttempt("QR", qr.reason, location.id, gps.distanceM);
      return reject(403, "QR_INVALID", "QR", qr.reason);
    }
    const replay = await db.attendancePunch.findFirst({
      where: {
        employeeId: employee.id,
        qrVerified: true,
        voidedAt: null,
        at: { gte: new Date(now.getTime() - QR_REPLAY_LOOKBACK_MS) },
      },
      select: { id: true },
    });
    if (replay) {
      await logAttempt("QR", "QR already used", location.id, gps.distanceM);
      return reject(403, "QR_REPLAY", "QR", "QR already used. Scan the current code");
    }
    qrVerified = true;
  }

  // Create inside a serializable transaction, re-checking the day so double taps cannot double punch.
  try {
    const created = await db.$transaction(
      async (tx) => {
        const again = await tx.attendancePunch.findMany({
          where: { employeeId: employee.id, date: dateOnly(date), voidedAt: null },
          select: { type: true, at: true },
        });
        const recheck = decideNextPunch(again, now);
        if (!recheck.ok) return recheck;
        const punch = await tx.attendancePunch.create({
          data: {
            employeeId: employee.id,
            date: dateOnly(date),
            type: recheck.type,
            at: now,
            source: "AUTO",
            locationId: location.id,
            latitude: input.lat ?? null,
            longitude: input.lng ?? null,
            accuracyM: input.accuracyM ?? null,
            distanceM: gps.distanceM,
            ip: input.ip,
            qrVerified,
            createdById: input.userId,
          },
        });
        return { ok: true as const, punch };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
    if (!created.ok) {
      await logAttempt("RULE", created.message, location.id, null);
      return reject(409, created.code, "RULE", created.message);
    }
    return {
      ok: true,
      punch: {
        id: created.punch.id,
        type: created.punch.type,
        at: created.punch.at,
        date,
        qrVerified,
        distanceM: gps.distanceM,
      },
    };
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") {
      return reject(409, "CONFLICT", null, "Another punch was being recorded. Please try again");
    }
    throw error;
  }
}
