import {
  AttendanceServiceError,
  isValidDateString,
  toDbDate,
  type Db,
} from "@/lib/attendance-employee-service";

export const USER_LOOKUP_LIMIT = 20;

export interface UserLookupItem {
  id: string;
  name: string;
  email: string;
}

/** Minimal active-user search for HR pickers. Returns only id, name and email. */
export async function lookupUsers(db: Db, q: string | null | undefined): Promise<UserLookupItem[]> {
  const term = (q ?? "").trim().slice(0, 100);
  const rows = await db.user.findMany({
    where: {
      status: "ACTIVE",
      ...(term
        ? {
            OR: [
              { name: { contains: term, mode: "insensitive" } },
              { email: { contains: term, mode: "insensitive" } },
            ],
          }
        : {}),
    },
    select: { id: true, name: true, email: true },
    orderBy: { name: "asc" },
    take: USER_LOOKUP_LIMIT,
  });
  return rows.map((r) => ({ id: r.id, name: r.name, email: r.email }));
}

export interface EmployeePunchItem {
  id: string;
  type: string;
  at: string;
  source: string;
  voidedAt: string | null;
  reason: string | null;
}

/** All punches (including voided) of an employee on one IST calendar date. */
export async function listEmployeePunches(
  db: Db,
  employeeId: string,
  date: string | null | undefined,
): Promise<EmployeePunchItem[]> {
  if (!date || !isValidDateString(date)) {
    throw new AttendanceServiceError("INVALID_DATE", "Use YYYY-MM-DD.");
  }
  const rows = await db.attendancePunch.findMany({
    where: { employeeId, date: toDbDate(date) },
    select: { id: true, type: true, at: true, source: true, voidedAt: true, reason: true },
    orderBy: { at: "asc" },
  });
  return rows.map((r) => ({
    id: r.id,
    type: r.type,
    at: r.at.toISOString(),
    source: r.source,
    voidedAt: r.voidedAt ? r.voidedAt.toISOString() : null,
    reason: r.reason,
  }));
}
