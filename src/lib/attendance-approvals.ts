/**
 * Pending attendance requests (corrections + leave) in the shape of the Approvals
 * inbox rows. Merged into listPendingApprovals; each item links to /attendance/team
 * and is decided through /api/attendance/{corrections,leaves}/[id]/decision.
 */
import type { PrismaClient } from "@prisma/client";

import { dateToString, listCorrections } from "@/lib/attendance-correction-service";
import { listLeaves } from "@/lib/attendance-leave-service";

export const ATTENDANCE_APPROVALS_HREF = "/attendance/team";

export type PendingAttendanceApprovalItem = {
  id: string;
  type: "ATTENDANCE_CORRECTION" | "ATTENDANCE_LEAVE";
  moduleId: string;
  documentNo: string;
  subjectName: string;
  reason: string;
  requestedByName: string | null;
  requestedAt: string;
  href: string;
  canReject: true;
};

export async function listPendingAttendanceApprovals(
  db: PrismaClient,
  userId: string,
  roles: string[],
): Promise<PendingAttendanceApprovalItem[]> {
  const base = { actorUserId: userId, actorRoles: roles, status: "PENDING" as const, pendingForMe: true };
  const [corrections, leaves] = await Promise.all([listCorrections(db, base), listLeaves(db, base)]);
  // pendingForMe is scoped to direct reports for managers and all for HR/Super Admin.
  const items: PendingAttendanceApprovalItem[] = [
    ...corrections.map((c) => ({
      id: c.id,
      type: "ATTENDANCE_CORRECTION" as const,
      moduleId: "attendance",
      documentNo: `Correction ${dateToString(c.date)}`,
      subjectName: c.employee.name,
      reason: c.reason,
      requestedByName: c.employee.name,
      requestedAt: c.createdAt.toISOString(),
      href: ATTENDANCE_APPROVALS_HREF,
      canReject: true as const,
    })),
    ...leaves.map((l) => ({
      id: l.id,
      type: "ATTENDANCE_LEAVE" as const,
      moduleId: "attendance",
      documentNo: `Leave ${dateToString(l.fromDate)}${l.toDate.getTime() !== l.fromDate.getTime() ? ` to ${dateToString(l.toDate)}` : ""}`,
      subjectName: l.employee.name,
      reason: l.reason,
      requestedByName: l.employee.name,
      requestedAt: l.createdAt.toISOString(),
      href: ATTENDANCE_APPROVALS_HREF,
      canReject: true as const,
    })),
  ];
  return items.sort((a, b) => b.requestedAt.localeCompare(a.requestedAt));
}

/** True when the user is the reporting manager of at least one attendance employee. */
export async function isAttendanceReportingManager(db: PrismaClient, userId: string): Promise<boolean> {
  const count = await db.attendanceEmployee.count({ where: { reportsToId: userId } });
  return count > 0;
}
